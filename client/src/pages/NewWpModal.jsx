import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, qs } from '../api.js';
import { useApp } from '../context.jsx';
import { Modal, Field, MarkdownEditor, UserSelect, ErrorBox } from '../components/ui.jsx';
import Icon from '../components/Icon.jsx';
import ModuleInput from './ModuleInput.jsx';
import { fmtSize } from '../lib/format.js';
import { ProjectMultiSelect, SprintPicker } from './SprintPlanning.jsx';

// Loads members / versions / categories for a project (used by forms)
export function useProjectInfo(projectId) {
  const [info, setInfo] = useState(null);
  useEffect(() => {
    if (!projectId) { setInfo(null); return; }
    let alive = true;
    api.get(`/projects/${projectId}`).then(p => { if (alive) setInfo(p); }).catch(() => alive && setInfo(null));
    return () => { alive = false; };
  }, [projectId]);
  return info;
}

export function WpSearchSelect({ projectId, value, onChange, excludeId, placeholder = 'Search by subject or key' }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState([]);
  const [label, setLabel] = useState('');
  useEffect(() => {
    if (value && !label) api.get(`/work-packages/${value}`).then(w => setLabel(`${w.key} ${w.subject}`)).catch(() => {});
  }, [value, label]);
  useEffect(() => {
    if (q.length < 1) { setRows([]); return; }
    const t = setTimeout(() => api.get('/work-packages' + qs({ project_id: projectId, q, status: 'all', limit: 8, sort: 'updated_at:desc' }))
      .then(r => setRows(r.rows.filter(x => x.id !== excludeId))).catch(() => {}), 200);
    return () => clearTimeout(t);
  }, [q, projectId, excludeId]);
  if (value) {
    return (
      <div className="row">
        <span className="ellipsis grow small">{label || `#${value}`}</span>
        <button type="button" className="btn sm ghost" onClick={() => { onChange(null); setLabel(''); }}>Clear</button>
      </div>
    );
  }
  return (
    <div style={{ position: 'relative' }}>
      <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} />
      {rows.length > 0 && (
        <div className="popover left" style={{ width: '100%' }}>
          {rows.map(r => (
            <button type="button" key={r.id} className="menu-item" onClick={() => { onChange(r.id); setLabel(`${r.key} ${r.subject}`); setQ(''); setRows([]); }}>
              <span className="key" style={{ '--pc': r.project_color }}>{r.key}</span><span className="ellipsis">{r.subject}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export const MAX_FILES = 5;
export const FILE_ACCEPT = '.jpg,.jpeg,.png,.gif,.webp,.heic,.heif,.bmp,.pdf,.zip,image/*,application/pdf,application/zip';
const FILE_OK = /\.(jpe?g|png|gif|webp|heic|heif|bmp|pdf|zip)$/i;

// Pick up to `max` photos / PDF / ZIP files (drag and drop or click)
export function FilePicker({ files, onChange, max = MAX_FILES, onError }) {
  const { meta } = useApp();
  const MAX_MB = meta?.maxUploadMb || 25;
  const [over, setOver] = useState(false);
  const add = (list) => {
    const next = [...files];
    for (const f of list) {
      if (!FILE_OK.test(f.name)) { onError?.(`${f.name}: only photos, PDF and ZIP files can be attached.`); continue; }
      if (f.size > MAX_MB * 1024 * 1024) { onError?.(`${f.name} is larger than ${MAX_MB} MB.`); continue; }
      if (next.length >= max) { onError?.(`You can attach at most ${max} files.`); break; }
      next.push(f);
    }
    onChange(next);
  };
  const full = files.length >= max;
  return (
    <div className="stack tight">
      {!full && (
        <label className={`dropzone${over ? ' over' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); add([...e.dataTransfer.files]); }}>
          <Icon name="paperclip" size={18} />
          <span><b>Choose files</b> or drop them here<br /><span className="xs muted">Photos, PDF or ZIP, up to {max} files, {MAX_MB} MB each</span></span>
          <input type="file" multiple accept={FILE_ACCEPT} hidden onChange={(e) => { add([...e.target.files]); e.target.value = ''; }} />
        </label>
      )}
      {files.length > 0 && (
        <ul className="file-list">
          {files.map((f, i) => (
            <li key={`${f.name}${i}`}>
              <Icon name={/\.(pdf|zip)$/i.test(f.name) ? 'paperclip' : 'eye'} size={14} />
              <span className="ellipsis grow">{f.name}</span><span className="xs muted">{fmtSize(f.size)}</span>
              <button type="button" className="icon-btn" aria-label={`Remove ${f.name}`} onClick={() => onChange(files.filter((_, j) => j !== i))}><Icon name="x" size={14} /></button>
            </li>
          ))}
          <li className="xs muted">{files.length} of {max} files</li>
        </ul>
      )}
    </div>
  );
}

// Add web links (URL plus optional title)
export function LinkEditor({ links, onChange }) {
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const add = () => {
    const u = url.trim();
    if (!u) return;
    onChange([...links, { url: /^https?:\/\//i.test(u) ? u : `https://${u}`, title: title.trim() || null }]);
    setUrl(''); setTitle('');
  };
  return (
    <div className="stack tight">
      <div className="row">
        <input type="text" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://… (design, document, test build)"
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} style={{ flex: 2 }} aria-label="Link address" />
        <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title (optional)"
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} style={{ flex: 1 }} aria-label="Link title" />
        <button type="button" className="btn" onClick={add} disabled={!url.trim()}><Icon name="plus" />Add link</button>
      </div>
      {links.length > 0 && (
        <ul className="file-list">
          {links.map((l, i) => (
            <li key={i}>
              <Icon name="link" size={14} />
              <span className="ellipsis grow">{l.title ? <><b>{l.title}</b> <span className="muted">{l.url}</span></> : l.url}</span>
              <button type="button" className="icon-btn" aria-label="Remove link" onClick={() => onChange(links.filter((_, j) => j !== i))}><Icon name="x" size={14} /></button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function NewWpModal({ projectId: fixedProject, defaults = {}, onClose, onCreated, title = 'New task', createUrl = '/work-packages', single = false, intro = null }) {
  const { meta, projects, user, toast } = useApp();
  const nav = useNavigate();
  const writable = projects.filter(p => !p.archived);
  // Several projects can be picked (normal "New task" only): one task is created in each, with the same details.
  const multiAllowed = !fixedProject && createUrl === '/work-packages';
  const [projectIds, setProjectIds] = useState(() => { const first = fixedProject || defaults.project_id || writable[0]?.id; return first ? [Number(first)] : []; });
  const projectId = projectIds[0] || '';
  const setProjectId = (id) => setProjectIds(id ? [Number(id)] : []);
  const many = projectIds.length > 1;
  const info = useProjectInfo(projectId);
  // new tasks start in the New stage
  const defStatus = meta.statuses.find(s => s.board_column === 'new' && !s.is_closed)?.id || meta.statuses.find(s => s.is_default)?.id || meta.statuses[0]?.id;
  const defPrio = meta.priorities.find(p => p.is_default)?.id || meta.priorities[0]?.id;
  const taskType = meta.types.find(t => t.name === 'Task')?.id || meta.types[0]?.id;
  const [f, setF] = useState({
    type_id: taskType, subject: '', description: '', status_id: defStatus, priority_id: defPrio,
    assignee_id: user.id, responsible_id: null, designer_id: null, developer_id: null, tester_id: null, parent_id: null, version_id: '', start_date: '', due_date: '', estimated_hours: '2', log_hours: '',
    ...defaults,
  });
  // Sprint: every running sprint (the current one first, chosen by default), or "Add in Backlog" (no sprint: the task
  // waits under "Not in a sprint" on the Task Board). A sprint tied to another project's version cannot take it.
  const [sprintList, setSprintList] = useState(null);
  const [sprintTouched, setSprintTouched] = useState(defaults.sprint_id !== undefined);
  const projKey = projectIds.join(',');
  useEffect(() => {
    let alive = true;
    api.get('/sprints').then(r => {
      if (!alive) return;
      const running = (r.sprints || []).filter(x => x.state === 'current' && x.can_add && (!x.version_id || (x.project_ids || []).some(id => projectIds.includes(id))));
      setSprintList({ sprints: running, current_id: r.current_id });
      setF(s => {
        if (sprintTouched && (s.sprint_id == null || running.some(x => x.id === s.sprint_id))) return s;
        const def = running.find(x => x.id === r.current_id) || running[0];
        return { ...s, sprint_id: def ? def.id : null };
      });
    }).catch(() => alive && setSprintList({ sprints: [], current_id: null }));
    return () => { alive = false; };
  }, [projKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const [files, setFiles] = useState([]);
  const [links, setLinks] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const set = (k, v) => setF(s => ({ ...s, [k]: v }));
  const perms = new Set(info?.permissions || []);
  const canUpload = perms.has('files.upload');
  const isMilestone = meta.types.find(t => t.id === Number(f.type_id))?.is_milestone;

  const submit = async (another) => {
    setError(null);
    if (!f.subject.trim()) { setError(new Error('Task headline is required.')); return; }
    const logHours = 0; // hours come from the work timer only
    const { log_hours: _ignored, ...rest } = f;
    if (!projectIds.length) { setError(new Error('Choose at least one project.')); return; }
    const base = { ...rest, version_id: f.version_id || null, sprint_id: f.sprint_id || null, assignee_id: f.assignee_id || user.id, estimated_hours: f.estimated_hours || null, links };
    if (isMilestone) base.start_date = base.due_date;
    setBusy(true);
    const created = []; const failed = [];
    for (const [i, pid] of projectIds.entries()) {
      // version and parent belong to one project: only for the first one
      const body = { ...base, project_id: pid, ...(i > 0 ? { version_id: null, parent_id: null } : {}) };
      let wp;
      try { wp = await api.post(createUrl, body); }
      catch (e) { const pn = writable.find(p => p.id === pid)?.name || 'a project'; failed.push(`${pn}: ${e.message}`); continue; }
      created.push(wp);
      if (logHours > 0 && i === 0) { // hours are logged once, on the first task
        try { await api.post('/time-entries', { wp_id: wp.id, hours: logHours }); } catch (e) { failed.push(`Hours not logged: ${e.message}`); }
      }
      for (const file of files) {
        try { await api.upload(file, 'wp', wp.id); } catch (e) { failed.push(`${wp.key} – ${file.name}: ${e.message}`); }
      }
    }
    setBusy(false);
    if (!created.length) { setError(new Error(failed.join(' '))); return; }
    toast(created.length === 1 ? `${created[0].key} created${files.length ? ' with files' : ''}` : `${created.length} tasks created: ${created.map(w => w.key).join(', ')}`);
    if (failed.length) toast(failed.join(' '), 'error');
    created.forEach(wp => onCreated?.(wp));
    if (another) { setF(s => ({ ...s, subject: '', description: '', log_hours: '' })); setFiles([]); setLinks([]); }
    else { onClose(); if (!onCreated) nav(created.length === 1 ? `/wp/${created[0].id}` : '/work-packages'); }
  };

  return (
    <Modal title={title} wide onClose={onClose} onSubmit={() => submit(false)} footer={<>
      <span className="xs muted" style={{ marginRight: 'auto' }}>Ctrl + Enter saves</span>
      <button type="button" className="btn" onClick={onClose}>Cancel</button>
      {!single && <button type="button" className="btn" disabled={busy} onClick={() => submit(true)}>Create and add another</button>}
      <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : many ? `Create ${projectIds.length} tasks` : 'Create task'}</button>
    </>}>
      {intro}
      <ErrorBox error={error} />
      <div className="grid-2">
        <Field label={multiAllowed ? 'Project(s)' : 'Project'} hint={many ? `One task is created in each of the ${projectIds.length} projects.` : multiAllowed ? 'Pick more than one to create the same task in each.' : undefined}>
          {multiAllowed
            ? <ProjectMultiSelect value={projectIds} allLabel="Choose project(s)" label="Projects" onChange={(ids) => { setProjectIds(ids.filter(id => writable.some(p => p.id === id))); set('version_id', ''); set('parent_id', null); }} />
            : (
              <select value={projectId} disabled={!!fixedProject} onChange={(e) => { setProjectId(Number(e.target.value)); set('version_id', ''); set('parent_id', null); }}>
                {writable.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            )}
        </Field>
        <Field label="Sprint" hint={f.sprint_id ? 'Tasks are assigned to you.' : 'Backlog: the task waits under "Not in a sprint" on the Task Board.'}>
          {sprintList
            ? <SprintPicker sprints={sprintList.sprints} value={f.sprint_id || null} currentId={sprintList.current_id} noneLabel="Add in Backlog" noneLast withProject
                onChange={(id) => { setSprintTouched(true); set('sprint_id', id || null); }} />
            : <select disabled><option>Loading sprints…</option></select>}
        </Field>
      </div>
      <div className="form-grid three">
        <Field label="Type">
          <select value={f.type_id} onChange={(e) => set('type_id', Number(e.target.value))}>
            {meta.types.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </Field>
        <Field label="Priority">
          <select value={f.priority_id} onChange={(e) => set('priority_id', Number(e.target.value))}>
            {[...meta.priorities].reverse().map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>
        {isMilestone
          ? <Field label="Date"><input type="date" value={f.due_date || ''} onChange={(e) => set('due_date', e.target.value)} /></Field>
          : <Field label="Estimated hours">
              <input type="number" min="0" step="0.5" value={f.estimated_hours} placeholder="2" onChange={(e) => set('estimated_hours', e.target.value)} />
            </Field>}
      </div>
      <Field label="Task headline">
        <input type="text" value={f.subject} onChange={(e) => set('subject', e.target.value)} placeholder="Short summary, e.g. Add OTP login to the customer app" required
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit(false); }} />
      </Field>
      <Field label="Module" hint="Which part of the application. Pick one already used in this project or type a new one.">
        <ModuleInput projectId={projectId} value={f.module || ''} onChange={(v) => set('module', v)} />
      </Field>
      <Field label="Problem">
        <MarkdownEditor value={f.description} onChange={(v) => set('description', v)} rows={5} placeholder="What is wrong or what is needed: details, steps to reproduce, acceptance criteria…" onSubmitShortcut={() => submit(false)} plain />
      </Field>
      {canUpload && (
        <Field label={`Attach photos, PDF or ZIP (max ${MAX_FILES})`}>
          <FilePicker files={files} onChange={setFiles} onError={(m) => toast(m, 'error')} />
        </Field>
      )}
      <Field label="Links">
        <LinkEditor links={links} onChange={setLinks} />
      </Field>
    </Modal>
  );
}
