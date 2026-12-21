// Sign-off: department-wise UAT sign-off, project by project (tabs). Each row: module, subject (what was found),
// review date, reviewed by and HOD, each with a status: tick (ok) or question mark (pending). Filters: date range,
// reviewer, status. The Excel sign-off sheets can be uploaded (one sheet per department; re-uploading replaces it).
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, qs } from '../api.js';
import { useApp, useLoad } from '../context.jsx';
import Icon from '../components/Icon.jsx';
import { Loading, ErrorBox, Empty, Modal, Field, useAsync, confirmDialog } from '../components/ui.jsx';
import { fmtDate } from '../lib/format.js';
import { useTaskPanel } from '../components/TaskPanel.jsx';
import { sprintCode } from './SprintPlanning.jsx';

const isOk = (remark) => /^\s*ok\b/i.test(String(remark || ''));
// The sheet's UAT Status column wins (Closed = ok, Open = pending); without it, a remark starting with "ok" counts as ok.
const statusOf = (stat, remark) => {
  const t = String(stat || '').trim().toLowerCase();
  if (/^(closed|done|pass|passed|ok)/.test(t)) return 'ok';
  if (t) return 'pending';
  return isOk(remark) ? 'ok' : 'pending';
};
const iso = (v) => {
  if (!v) return null;
  if (v instanceof Date && !Number.isNaN(v)) return new Date(v.getTime() - v.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const m = String(v).match(/(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
};

// One sheet → rows. The header row has "Module Name"; rows stop at "DEPARTMENT FINAL SIGN-OFF"; the HOD and final
// comments come from the rows below it.
function parseSheet(name, data) {
  const head = data.findIndex(r => r.some(c => /module\s*name/i.test(String(c || ''))));
  if (head < 0) return null;
  const h = data[head].map(c => String(c || '').toLowerCase());
  const col = (re) => h.findIndex(c => re.test(c));
  const cMod = col(/module/); const cStat = col(/uat\s*status|^status/); const cIss = col(/issue|remark|change/); const cChk = col(/functionality|checkpoint/); const cBy = col(/reviewed\s*by/); const cDate = col(/review\s*date/);
  const rows = []; let hod = null; let final = null;
  for (let i = head + 1; i < data.length; i++) {
    const r = data[i]; const first = String(r[0] || '').trim();
    if (/final sign-?off/i.test(first)) {
      for (let j = i + 1; j < data.length; j++) {
        const label = String(data[j][0] || '');
        const value = data[j].slice(1).find(c => c != null && String(c).trim()) ?? null;
        if (/hod|approver/i.test(label)) hod = value ? String(value).trim() : null;
        if (/final comments/i.test(label)) final = value ? String(value).trim() : null;
      }
      break;
    }
    const module = String(r[cMod] || '').trim(); const remark = [r[cIss], r[cChk]].map(x => String(x || '').trim()).filter(Boolean).join(' · ');
    if (!module && !remark) continue;
    rows.push({ module: module || '—', subject: remark || null, reviewed_by: r[cBy] ? String(r[cBy]).trim() : null, review_date: iso(r[cDate]), reviewer_status: statusOf(r[cStat], r[cIss]) });
  }
  // final comments: one row per point (a line, or a "•" bullet), so each point can have its own task
  if (final) {
    const points = String(final).split(/\r?\n/).map(x => x.replace(/^[\s•\u2022\-*]+/, '').trim()).filter(Boolean);
    for (const pt of points) rows.push({ module: 'Final comments', subject: pt, reviewed_by: rows.find(x => x.reviewed_by)?.reviewed_by || hod, review_date: rows.find(x => x.review_date)?.review_date || null, reviewer_status: 'pending' });
  }
  const clean = name.replace(/\(.*?\)/g, '').trim();
  const [prefix, ...rest] = clean.split('-');
  return { sheet: name.trim(), prefix: prefix.trim(), department: rest.join('-').trim() || clean, hod, rows: rows.map(x => ({ ...x, hod, hod_status: 'pending' })) };
}

function UploadModal({ onClose, onDone }) {
  const { projects } = useApp();
  const [sheets, setSheets] = useState(null);
  const [err, setErr] = useState(null);
  const [busy, run] = useAsync();
  const read = async (file) => {
    setErr(null);
    try {
      const { default: readXlsxFile } = await import('read-excel-file/browser');
      const all = await readXlsxFile(file);
      const out = [];
      for (const { sheet: n, data } of all) {
        const parsed = parseSheet(n, data);
        if (!parsed) continue;
        const match = projects.find(p => p.name.toLowerCase().includes(parsed.prefix.toLowerCase()) || p.identifier.toLowerCase() === parsed.prefix.toLowerCase());
        out.push({ ...parsed, project_id: match?.id || '', include: true });
      }
      if (!out.length) throw new Error('No sign-off sheets found (each sheet needs a "Module Name" column).');
      setSheets(out);
    } catch (e) { setErr(e); }
  };
  const set = (i, k, v) => setSheets(s => s.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const go = async () => {
    const chosen = sheets.filter(s => s.include);
    if (chosen.some(s => !s.project_id)) { setErr(new Error('Choose a project for every ticked sheet.')); return; }
    const r = await run(() => api.post('/signoff/import', { sheets: chosen }), null);
    if (r) onDone(r.added);
  };
  return (
    <Modal title="Upload sign-off sheet" wide onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button>{sheets && <button type="button" className="btn primary" disabled={busy} onClick={go}>{busy ? 'Importing…' : `Import ${sheets.filter(s => s.include).reduce((n, s) => n + s.rows.length, 0)} rows`}</button>}</>}>
      <ErrorBox error={err} />
      {!sheets ? (
        <Field label="Excel file (.xlsx)" hint="One sheet per department, named like “Deshwal-Sales”. The part before the dash picks the project. Uploading a department again replaces its rows.">
          <input type="file" accept=".xlsx" onChange={(e) => e.target.files[0] && read(e.target.files[0])} />
        </Field>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th /><th>Sheet</th><th>Department</th><th>Project</th><th className="num">Rows</th><th className="num">OK</th><th>HOD</th></tr></thead>
            <tbody>
              {sheets.map((s, i) => (
                <tr key={s.sheet}>
                  <td><input type="checkbox" checked={s.include} onChange={(e) => set(i, 'include', e.target.checked)} aria-label={`Import ${s.sheet}`} /></td>
                  <td className="small">{s.sheet}</td>
                  <td><input type="text" value={s.department} onChange={(e) => set(i, 'department', e.target.value)} style={{ minWidth: 120 }} /></td>
                  <td><select value={s.project_id} onChange={(e) => set(i, 'project_id', Number(e.target.value) || '')}><option value="">Choose…</option>{projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></td>
                  <td className="num">{s.rows.length}</td>
                  <td className="num">{s.rows.filter(r => r.reviewer_status === 'ok').length}</td>
                  <td className="small">{s.hod || <span className="muted">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

// Choose a section's HOD from the people in the app, or add a new person (name + email; the rest is set up later
// in Administration → Users).
function HodModal({ projectId, department, onClose, onSaved }) {
  const { activeUsers, can, isAdmin, reloadMeta } = useApp();
  const canAddUser = isAdmin || can('admin.users');
  const [v, setV] = useState({ person: '', name: '', email: '' });
  const [busy, run] = useAsync();
  const set = (k) => (e) => setV(x => ({ ...x, [k]: e.target.value }));
  const isNew = v.person === 'new';
  const save = async () => {
    const ok = await run(async () => {
      let name;
      if (isNew) {
        name = v.name.trim();
        await api.post('/admin/users', { name, email: v.email.trim(), role_ids: [] });
      } else name = activeUsers.find(u => String(u.id) === v.person)?.name;
      if (!name) throw new Error('Choose a person.');
      await api.patch('/signoff/sections', { project_id: projectId, department, hod: name });
      return true;
    }, isNew ? 'User added and set as HOD' : 'HOD set');
    if (ok) { if (isNew) reloadMeta?.(); onSaved(); }
  };
  return (
    <Modal title={`HOD of ${department}`} onClose={onClose} onSubmit={save}
      footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy}>{isNew ? 'Add user and set HOD' : 'Set HOD'}</button></>}>
      <Field label="Person">
        <select value={v.person} onChange={set('person')} required autoFocus>
          <option value="">Choose a person…</option>
          {activeUsers.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
          {canAddUser && <option value="new">New User…</option>}
        </select>
      </Field>
      {isNew && (
        <div className="form-grid">
          <Field label="Name"><input type="text" value={v.name} onChange={set('name')} required placeholder="e.g. Surinder" /></Field>
          <Field label="Email"><input type="email" value={v.email} onChange={set('email')} required placeholder="name@company.com" /></Field>
        </div>
      )}
      {isNew && <p className="xs muted" style={{ margin: 0 }}>The user is created without a password or role, so they can't sign in yet. Set up the rest in Administration → Users.</p>}
    </Modal>
  );
}

// Add a section to a tab; "New tab" picks a project that has no sign-off yet.
function SectionModal({ tabs, currentTab, onClose, onSaved }) {
  const { projects } = useApp();
  const free = projects.filter(p => !tabs.some(t => t.id === p.id) && !p.archived);
  const [v, setV] = useState({ tab: currentTab ? String(currentTab) : (tabs[0] ? String(tabs[0].id) : 'new'), project_id: '', department: '', hod: '' });
  const [busy, run] = useAsync();
  const set = (k) => (e) => setV(x => ({ ...x, [k]: e.target.value }));
  const isNew = v.tab === 'new';
  const save = async () => {
    const pid = Number(isNew ? v.project_id : v.tab);
    const r = await run(() => api.post('/signoff/sections', { project_id: pid, department: v.department, hod: v.hod }), 'Section added');
    if (r) onSaved(pid);
  };
  return (
    <Modal title="Add section" onClose={onClose} onSubmit={save}
      footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy}>Add section</button></>}>
      <div className="form-grid">
        <Field label="Tab">
          <select value={v.tab} onChange={set('tab')} required>
            {tabs.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            <option value="new">New Tab…</option>
          </select>
        </Field>
        {isNew ? (
          <Field label="Project for the new tab" hint={free.length ? null : 'Every project already has a tab.'}>
            <select value={v.project_id} onChange={set('project_id')} required>
              <option value="">Choose a project…</option>
              {free.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
        ) : <span />}
        <Field label="Section name"><input type="text" value={v.department} onChange={set('department')} required placeholder="e.g. Procurement" autoFocus /></Field>
        <Field label="HOD (optional)"><PeoplePicker label="HOD" value={v.hod} onChange={(x) => setV(s => ({ ...s, hod: x }))} /></Field>
      </div>
    </Modal>
  );
}

// Reviewer names are stored as one comma-separated string ("Rinku, Arpit").
export const splitNames = (s) => [...new Set(String(s || '').split(',').map(x => x.trim()).filter(Boolean))];

// Pick people from the app's users: several (reviewers) or one (HOD). Names already saved that aren't users are
// kept. People who can manage users can add a New User (name + email) without leaving the form.
function PeoplePicker({ value, onChange, multiple = false, placeholder, label }) {
  const { activeUsers, can, isAdmin, reloadMeta } = useApp();
  const canAddUser = isAdmin || can('admin.users');
  const names = multiple ? splitNames(value) : (String(value || '').trim() ? [String(value).trim()] : []);
  const [adding, setAdding] = useState(null); // { name, email } while creating a user
  const [busy, run] = useAsync();
  const emit = (list) => onChange(multiple ? list.join(', ') : (list[list.length - 1] || ''));
  const pick = (e) => {
    const id = e.target.value; e.target.value = '';
    if (id === 'new') { setAdding({ name: '', email: '' }); return; }
    const u = activeUsers.find(x => String(x.id) === id);
    if (u && !names.includes(u.name)) emit(multiple ? [...names, u.name] : [u.name]);
  };
  const create = async () => {
    const name = adding.name.trim(), email = adding.email.trim();
    if (!name || !email) return;
    const ok = await run(() => api.post('/admin/users', { name, email, role_ids: [] }), `${name} added`);
    if (ok) { reloadMeta?.(); emit(multiple ? [...names, name] : [name]); setAdding(null); }
  };
  const free = activeUsers.filter(u => !names.includes(u.name));
  return (
    <div className="so-picker">
      {names.length > 0 && (
        <div className="so-chips">
          {names.map(n => (
            <span key={n} className="so-chip">{n}
              <button type="button" onClick={() => emit(names.filter(x => x !== n))} aria-label={`Remove ${n}`} title="Remove"><Icon name="x" size={12} /></button>
            </span>
          ))}
        </div>
      )}
      {(
        <select value="" onChange={pick} aria-label={label}>
          <option value="">{placeholder || (multiple ? (names.length ? 'Add another…' : 'Choose people…') : (names.length ? 'Change…' : 'Choose a person…'))}</option>
          {free.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
          {canAddUser && <option value="new">New User…</option>}
        </select>
      )}
      {adding && (
        <div className="so-newuser">
          <input type="text" value={adding.name} onChange={(e) => setAdding(a => ({ ...a, name: e.target.value }))} placeholder="Name" aria-label="New user name" autoFocus />
          <input type="email" value={adding.email} onChange={(e) => setAdding(a => ({ ...a, email: e.target.value }))} placeholder="name@company.com" aria-label="New user email" />
          <button type="button" className="btn sm primary" disabled={busy || !adding.name.trim() || !adding.email.trim()} onClick={create}>Add</button>
          <button type="button" className="btn sm ghost" onClick={() => setAdding(null)}>Cancel</button>
        </div>
      )}
    </div>
  );
}

// Edit one row (or add one to a section): module, subject, review date, who reviewed it and the HOD, each with its status.
function EditModal({ item, departments, onClose, onSaved }) {
  const isNew = !item.id;
  const [v, setV] = useState({ department: item.department || '', module: item.module || '', subject: item.subject || '', review_date: item.review_date || '',
    reviewed_by: item.reviewed_by || '', reviewer_status: item.reviewer_status || 'pending', hod: item.hod || '', hod_status: item.hod_status || 'pending',
    task_keys: (item.tasks || []).map(t => t.key).join(', ') });
  const [busy, run] = useAsync();
  const set = (k) => (e) => setV(x => ({ ...x, [k]: e.target.value }));
  const save = async () => {
    const body = { ...v, review_date: v.review_date || null };
    if (!body.reviewed_by.trim()) body.reviewer_status = 'pending';
    if (!body.hod.trim()) body.hod_status = 'pending';
    const r = await run(() => (isNew ? api.post('/signoff', { ...body, project_id: item.project_id }) : api.patch(`/signoff/${item.id}`, body)), isNew ? 'Added' : 'Saved');
    if (r) onSaved();
  };
  const status = (k, who) => (
    <select value={v[k]} onChange={set(k)} disabled={!v[who].trim()} title={v[who].trim() ? '' : 'Enter a name first'}>
      <option value="pending">Pending</option><option value="ok">OK</option>
    </select>
  );
  return (
    <Modal title={isNew ? `Add to ${item.department}` : `Edit ${item.module}`} wide onClose={onClose} onSubmit={save}
      footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy}>{isNew ? 'Add' : 'Save'}</button></>}>
      <div className="form-grid">
        <Field label="Module"><input type="text" value={v.module} onChange={set('module')} required autoFocus /></Field>
        <Field label="Section (department)"><input type="text" list="so-depts" value={v.department} onChange={set('department')} required />
          <datalist id="so-depts">{departments.map(d => <option key={d} value={d} />)}</datalist></Field>
      </div>
      <Field label="Subject"><textarea rows={4} value={v.subject} onChange={set('subject')} placeholder="What was found, or what needs to change" /></Field>
      <div className="form-grid">
        <Field label="Linked tasks" hint="Task IDs, e.g. DSWL-66, DSWL-70"><input type="text" value={v.task_keys} onChange={set('task_keys')} placeholder="DSWL-66, DSWL-70" /></Field>
        <Field label="Review date"><input type="date" value={v.review_date || ''} onChange={set('review_date')} /></Field>
        <Field label="Reviewed by" hint="One or more people"><PeoplePicker multiple label="Reviewed by" value={v.reviewed_by} onChange={(x) => setV(s => ({ ...s, reviewed_by: x }))} /></Field>
        <Field label="Reviewer status">{status('reviewer_status', 'reviewed_by')}</Field>
        <Field label="HOD"><PeoplePicker label="HOD" value={v.hod} onChange={(x) => setV(s => ({ ...s, hod: x }))} /></Field>
        <Field label="HOD status">{status('hod_status', 'hod')}</Field>
      </div>
    </Modal>
  );
}

// A row's linked tasks: rejected ones are hidden when the row has any other task, shown only when they're all it has.
const isRejected = (t) => /^reject/i.test(t.status_name || '');
const shownTasks = (tasks) => (tasks.some(t => !isRejected(t)) ? tasks.filter(t => !isRejected(t)) : tasks);

// The sprints a row's tasks sit in, most recent first (by start date, then newest sprint).
function taskSprints(tasks) {
  const m = new Map();
  for (const t of tasks) {
    if (!t.sprint_id) continue;
    const s = m.get(t.sprint_id) || { id: t.sprint_id, name: t.sprint_name, start: t.sprint_start || '', end: t.sprint_end || '', ended: t.sprint_ended, tasks: [] };
    s.tasks.push(t); m.set(t.sprint_id, s);
  }
  return [...m.values()].sort((a, b) => (b.start || '').localeCompare(a.start || '') || b.id - a.id);
}

// Every sprint a row's tasks have been in, with the tasks in each.
function SprintsModal({ item, onClose, openTask }) {
  const sp = taskSprints(item.tasks);
  return (
    <Modal title={`Sprints · ${item.module}`} onClose={onClose} footer={<button type="button" className="btn" onClick={onClose}>Close</button>}>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Sprint</th><th>Dates</th><th>Tasks</th></tr></thead>
          <tbody>
            {sp.map((s, i) => (
              <tr key={s.id}>
                <td className="small"><Link className="so-sprint" to={`/sprint-planning?sprint=${s.id}`} onClick={onClose}>{sprintCode(s.id)}</Link> {s.name}{i === 0 && <span className="xs muted"> · current</span>}</td>
                <td className="small nowrap">{s.start ? `${fmtDate(s.start)} – ${fmtDate(s.end, { year: true })}` : '—'}</td>
                <td className="small so-links">{s.tasks.map(t => (
                  <button key={t.id} type="button" className={`so-task${t.is_closed ? ' closed' : ''}`} onClick={() => { onClose(); openTask(t.id); }} title={`${t.subject} · ${t.status_name}`}>{t.key}</button>
                ))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}

function Mark({ name, status, onToggle, label }) {
  const ok = status === 'ok';
  if (!String(name || '').trim()) return <span className="so-person"><span className="so-name muted">—</span></span>; // nobody to mark OK yet
  return (
    <span className="so-person">
      <span className="so-names">{splitNames(name).map(n => <span key={n} className="so-chip static">{n}</span>)}</span>
      <button type="button" className={`so-mark ${ok ? 'ok' : 'pending'}`} disabled={!onToggle} onClick={onToggle}
        title={`${label}: ${ok ? 'OK (click to mark pending)' : 'Pending (click to mark OK)'}`} aria-label={`${label} ${ok ? 'OK' : 'pending'}`}>
        {ok ? <Icon name="check" size={13} /> : '?'}
      </button>
    </span>
  );
}

export default function SignOff() {
  const [sp, setSp] = useSearchParams();
  const f = { from: sp.get('from') || '', to: sp.get('to') || '', reviewer: sp.get('reviewer') || '', status: sp.get('status') || '' };
  const setParam = (k, v) => { const n = new URLSearchParams(sp); if (v) n.set(k, v); else n.delete(k); setSp(n, { replace: true }); };
  const { data, error, loading, reload } = useLoad(() => api.get('/signoff' + qs({ from: f.from || undefined, to: f.to || undefined, reviewer: f.reviewer || undefined, status: f.status || undefined })), [f.from, f.to, f.reviewer, f.status]);
  const [uploading, setUploading] = useState(false);
  const [addingSection, setAddingSection] = useState(false);
  const [hodFor, setHodFor] = useState(null); // a section without an HOD
  const [sprintsFor, setSprintsFor] = useState(null); // a row whose sprints are listed in a window
  const [, run] = useAsync();
  const tab = Number(sp.get('project')) || data?.tabs[0]?.id || null;
  const rows = useMemo(() => (data?.rows || []).filter(r => r.project_id === tab), [data, tab]);
  const deptInfo = (data?.departments || []).filter(d => d.project_id === tab);
  const depts = [...new Set([...deptInfo.map(d => d.department), ...rows.map(r => r.department)])];
  const hodOf = (d) => deptInfo.find(x => x.department === d)?.hod || rows.find(r => r.department === d && r.hod)?.hod || null;
  const tabInfo = data?.tabs?.find(t => t.id === tab);
  const [editing, setEditing] = useState(null);
  const taskPanel = useTaskPanel(() => reload()); // a linked task, open in the side panel
  const openTask = taskPanel.open;
  const toggle = async (r, k) => { if (await run(() => api.patch(`/signoff/${r.id}`, { [k]: r[k] === 'ok' ? 'pending' : 'ok' }), null)) reload(); };
  const remove = async (r) => { if (await confirmDialog({ message: `Remove “${r.module}” from the sign-off?`, confirmLabel: 'Remove', danger: true }) && await run(() => api.del(`/signoff/${r.id}`), 'Removed')) reload(); };
  const filtered = f.from || f.to || f.reviewer || f.status;
  return (
    <div className="content wide">
      <div className="page-head row wrap" style={{ marginBottom: 12 }}>
        <div>
          <div className="small"><Link to="/project-board">Project Details</Link> /</div>
          <h1 style={{ margin: 0 }}>Sign-off</h1>
          <p className="small muted" style={{ margin: '4px 0 0' }}>Department-wise UAT sign-off by project: what each department checked, who reviewed it, and the HOD's approval.</p>
        </div>
        <span className="spacer" />
        {data?.tabs?.length > 0 && <a className="btn" href={'/api/signoff/export.xlsx' + qs({ from: f.from || undefined, to: f.to || undefined, reviewer: f.reviewer || undefined, status: f.status || undefined })}
          title="Excel: Project, Module, Subject, Review By (HOD), Review Date, Status. Uses the filters; every project."><Icon name="download" />Export Sheet</a>}
        {data?.can_import && <button type="button" className="btn" onClick={() => setUploading(true)} title="Upload the department-wise sign-off Excel sheet"><Icon name="upload" />Upload Sheet</button>}
        {data?.can_import && <button type="button" className="btn primary" onClick={() => setAddingSection(true)}><Icon name="plus" />Add Section</button>}
      </div>
      <div className="filterbar" role="group" aria-label="Filters">
        <label className="row" style={{ gap: 6 }}><span className="small muted">From</span><input type="date" value={f.from} onChange={(e) => setParam('from', e.target.value)} /></label>
        <label className="row" style={{ gap: 6 }}><span className="small muted">To</span><input type="date" value={f.to} min={f.from || undefined} onChange={(e) => setParam('to', e.target.value)} /></label>
        <select value={f.reviewer} onChange={(e) => setParam('reviewer', e.target.value)} aria-label="Reviewer">
          <option value="">All reviewers</option>{(data?.reviewers || []).map(n => <option key={n} value={n}>{n}</option>)}
        </select>
        <select value={f.status} onChange={(e) => setParam('status', e.target.value)} aria-label="Status">
          <option value="">Any status</option>
          <option value="ok">Reviewer: OK</option><option value="pending">Reviewer: pending</option>
          <option value="hod_ok">HOD: approved</option><option value="hod_pending">HOD: pending</option>
          <option value="done">Fully signed off</option>
        </select>
        {filtered && <button type="button" className="btn sm ghost" onClick={() => setSp(tab ? { project: String(tab) } : {}, { replace: true })}>Reset</button>}
      </div>
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : !data.tabs.length ? (
        <Empty title="No sign-offs yet">{data.can_import ? 'Upload the department-wise sign-off sheet to start.' : 'Nothing has been uploaded for the projects you can see.'}</Empty>
      ) : (
        <>
          <div className="tabs" role="tablist" style={{ marginBottom: 12 }}>
            {data.tabs.map(t => (
              <button key={t.id} type="button" role="tab" aria-selected={t.id === tab} className={t.id === tab ? 'active' : ''} onClick={() => setParam('project', String(t.id))}>
                <span className="proj-dot" style={{ background: t.color }} />{t.name} <span className="xs muted">{t.reviewer_ok}/{t.total} ok</span>
              </button>
            ))}
          </div>
          <section className="panel">
            {!depts.length ? <Empty small title="Nothing here">No sections for this project.</Empty> : (
              <div className="table-wrap">
                <table className="table so-table">
                  <thead><tr><th>Project</th><th>Module</th><th>Subject</th><th>Task</th><th>Sprint</th><th>Review date</th><th>Reviewed by</th><th>HOD</th><th aria-label="Actions" /></tr></thead>
                  <tbody>
                    {depts.map(d => [
                      <tr key={`h-${d}`} className="so-group"><td colSpan={9}><div className="so-group-bar">
                        <span>{d}</span>
                        {rows.some(r => r.department === d)
                          ? <span className="xs muted">{rows.filter(r => r.department === d && r.reviewer_status === 'ok').length}/{rows.filter(r => r.department === d).length} ok</span>
                          : <span className="xs muted">0/0 No Task Added</span>}
                        <span className="spacer" />
                        <span className="so-group-hod">HOD: <b>{hodOf(d) || '—'}</b>
                          {!hodOf(d) && tabInfo?.can_edit && <button type="button" className="icon-btn sm so-hod-add" onClick={() => setHodFor(d)} title="Choose the HOD" aria-label={`Choose the HOD of ${d}`}><Icon name="plus" size={14} /></button>}
                        </span>
                        {tabInfo?.can_edit && <button type="button" className="btn xs ghost" onClick={() => setEditing({ project_id: tab, department: d })}><Icon name="plus" size={13} />Add</button>}
                      </div></td></tr>,
                      ...rows.filter(r => r.department === d).map(r => (
                        <tr key={r.id}>
                          <td className="small">{r.project_name}<div className="xs muted">{r.department}</div></td>
                          <td className="small"><b>{r.module}</b></td>
                          <td className="small so-subject">{r.subject || <span className="muted">—</span>}</td>
                          <td className="small so-links">{r.tasks.length ? shownTasks(r.tasks).map(t => (
                            <button key={t.id} type="button" className={`so-task${t.is_closed ? ' closed' : ''}`} onClick={() => openTask(t.id)} title={`${t.subject} · ${t.status_name}`}>{t.key}</button>
                          )) : <span className="muted">—</span>}</td>
                          <td className="small so-links">{(() => {
                            const sp = taskSprints(r.tasks);
                            if (!sp.length) return <span className="muted">—</span>;
                            const cur = sp[0];
                            return <div className="so-sprints">
                              <Link className="so-sprint" to={`/sprint-planning?sprint=${cur.id}`} title={`${cur.name} (most recent)`}>{sprintCode(cur.id)}</Link>
                              {sp.length > 1 && <button type="button" className="link-btn xs" onClick={() => setSprintsFor(r)}>Old Sprint{sp.length > 2 ? `s (${sp.length - 1})` : ''}</button>}
                            </div>;
                          })()}</td>
                          <td className="small nowrap">{r.review_date ? fmtDate(r.review_date, { year: true }) : <span className="muted">—</span>}</td>
                          <td><Mark name={r.reviewed_by} status={r.reviewer_status} label="Reviewer" onToggle={r.can_edit ? () => toggle(r, 'reviewer_status') : null} /></td>
                          <td><Mark name={r.hod} status={r.hod_status} label="HOD" onToggle={r.can_edit ? () => toggle(r, 'hod_status') : null} /></td>
                          <td className="nowrap">{r.can_edit && <>
                            <button type="button" className="icon-btn sm" aria-label={`Edit ${r.module}`} title="Edit" onClick={() => setEditing(r)}><Icon name="edit" size={14} /></button>
                            <button type="button" className="icon-btn sm" aria-label={`Remove ${r.module}`} title="Remove" onClick={() => remove(r)}><Icon name="trash" size={14} /></button>
                          </>}</td>
                        </tr>
                      )),
                    ])}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          <p className="xs muted"><Icon name="check" size={12} /> = OK, ? = pending. Click a mark to change it (people who can edit the project).</p>
        </>
      )}
      {taskPanel.panel}
      {editing && <EditModal item={editing} departments={depts} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
      {sprintsFor && <SprintsModal item={sprintsFor} openTask={(id) => openTask(id)} onClose={() => setSprintsFor(null)} />}
      {hodFor && <HodModal projectId={tab} department={hodFor} onClose={() => setHodFor(null)} onSaved={() => { setHodFor(null); reload(); }} />}
      {addingSection && <SectionModal tabs={data?.tabs || []} currentTab={tab} onClose={() => setAddingSection(false)}
        onSaved={(pid) => { setAddingSection(false); setParam('project', String(pid)); reload(); }} />}
      {uploading && <UploadModal onClose={() => setUploading(false)} onDone={(n) => { setUploading(false); reload(); run(async () => {}, `${n} sign-off rows imported`); }} />}
    </div>
  );
}
