import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api.js';
import { useApp, useLoad } from '../context.jsx';
import Icon from '../components/Icon.jsx';
import {
  Loading, ErrorBox, StatusPill, TypeLabel, Due, Person, Key, Progress, Avatar, Markdown, MarkdownEditor,
  UserSelect, useAsync, confirmDialog, MoreMenu, Modal, Field,
} from '../components/ui.jsx';
import { sprintOption } from './SprintPlanning.jsx';
import NewWpModal, { useProjectInfo, WpSearchSelect, LinkEditor, FILE_ACCEPT } from './NewWpModal.jsx';
import { LogTimeModal } from './Time.jsx';
import { fmtDate, fmtDateTime, fmtHours, fmtSize, timeAgo } from '../lib/format.js';
import { SourceTag, FullEmailButton } from './tickets/common.jsx';
import ModuleInput from './ModuleInput.jsx';
import { liveSeconds, liveRun } from '../lib/live.js';

// Problem / Solution: Markdown text with its own Edit button
function TextSection({ title, value, canEdit, busy, onSave, empty, className = '' }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value || '');
  useEffect(() => { if (!editing) setText(value || ''); }, [value, editing]);
  const save = async () => { if (await onSave(text)) setEditing(false); };
  return (
    <section className={`wp-psol-part step${value ? ' done' : ''} ${className}`}>
      <div className="section-title">{title}
        {canEdit && !editing && <span className="actions"><button className="btn sm ghost" onClick={() => setEditing(true)}><Icon name="edit" />Edit</button></span>}
      </div>
      {editing ? (
        <div className="stack tight">
          <MarkdownEditor value={text} onChange={setText} rows={8} autoFocus onSubmitShortcut={save} plain />
          <div className="row">
            <button className="btn primary sm" disabled={busy} onClick={save}>Save {title.toLowerCase()}</button>
            <button className="btn sm" onClick={() => { setText(value || ''); setEditing(false); }}>Cancel</button>
          </div>
        </div>
      ) : value ? <Markdown text={value} /> : <p className="muted small">{empty}</p>}
    </section>
  );
}

// Who asked for this work (free text, e.g. a client contact)
// Requestor: picked from the people in the app. The task keeps the name (as before), so older names that are not a
// user (e.g. from an Excel upload) still show and can be kept.
function RequestedBy({ value, disabled, onSave }) {
  const { activeUsers } = useApp();
  const v = (value || '').trim();
  const known = activeUsers.some(u => u.name.toLowerCase() === v.toLowerCase());
  return (
    <select value={known ? activeUsers.find(u => u.name.toLowerCase() === v.toLowerCase()).name : v} disabled={disabled} aria-label="Requestor"
      onChange={(e) => { if (e.target.value !== v) onSave(e.target.value); }}>
      <option value="">Nobody named</option>
      {v && !known && <option value={v}>{v} (not a user)</option>}
      {activeUsers.map(u => <option key={u.id} value={u.name}>{u.name}</option>)}
    </select>
  );
}

const FIELD_LABELS = {
  type_id: 'Type', subject: 'Subject', location: 'Location', module: 'Module', description: 'Problem', solution: 'Solution', status_id: 'Status', priority_id: 'Priority', criticality_id: 'Criticality', requested_by: 'Requested by',
  assignee_id: 'Assignee', responsible_id: 'Accountable', parent_id: 'Parent', version_id: 'Version', sprint_id: 'Sprint', category_id: 'Category',
  start_date: 'Start date', due_date: 'Due date', estimated_hours: 'Estimated hours', done_ratio: '% done', project_id: 'Project',
  relation_added: 'Relation', attachment: 'File', link_added: 'Link',
  designer_id: 'Designer', developer_id: 'Developer', tester_id: 'Tester',
};

// The five board stages. Design, Develop and Testing each have their own person and time activity.
// Work timer for the signed-in person on this task, at the top of the status card. One button at a time:
// Start → Pause → Resume (→ Pause …); Stop records the start / stop time and the hours, and logs them as time spent.
// Closing the task stops it too.
const hms = (secs) => { const s = Math.max(0, Math.floor(secs)); return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
const stamp = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');
// Spent split by day: each day's hours per person (current assignee and anyone before), newest day first, with
// the stretch running now added to today. The latest 3 days, "View all" for the rest.
function DailyHours({ wp, t }) {
  const [all, setAll] = useState(false);
  const rows = (wp.spent_daily || []).map(x => ({ ...x }));
  const live = liveRun(t) / 3600;
  if (live > 0 && t?.user_id) {
    const today = rows.find(x => x.day === wp.today && x.user_id === t.user_id);
    if (today) today.hours += live; else rows.unshift({ day: wp.today, user_id: t.user_id, user_name: t.user_name, hours: live });
  }
  const days = [];
  for (const r of rows) { let d = days.find(x => x.day === r.day); if (!d) days.push(d = { day: r.day, people: [], total: 0 }); d.people.push(r); d.total += r.hours; }
  days.sort((a, b) => (a.day < b.day ? 1 : -1));
  if (!days.length) return null;
  const shown = all ? days : days.slice(0, 3);
  const r2 = (h) => Math.round(h * 100) / 100;
  return (
    <div className="wp-daily">
      <div className="xs soft">Daily hours</div>
      {shown.map(d => (
        <div key={d.day} className="wp-daily-day">
          <div className="wp-daily-head"><span>{d.day === wp.today ? 'Today' : fmtDate(d.day)}</span><b>{fmtHours(r2(d.total))}</b></div>
          {d.people.map(p => (
            <div key={p.user_id} className="wp-spent-past-row"><Avatar id={p.user_id} name={p.user_name} size={18} /><span className="grow ellipsis">{p.user_name}</span><span>{fmtHours(r2(p.hours))}</span></div>
          ))}
        </div>
      ))}
      {days.length > 3 && <button type="button" className="link-btn xs" onClick={() => setAll(v => !v)}>{all ? 'Show less' : `View all (${days.length} days)`}</button>}
    </div>
  );
}

// The task's work timer, shown the same to everyone who opens the task (running / paused / last finished / not
// started). Only its owner controls it: the assignee, or anyone on an unassigned task (starting assigns it to them).
function WorkTimer({ wp, onChanged, canUse = true }) {
  const { toast, user } = useApp();
  const [t, setT] = useState(wp.timer);
  const [busy, setBusy] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => { setT(wp.timer); }, [wp.timer]);
  const running = t?.state === 'running';
  const paused = t?.state === 'paused';
  useEffect(() => { if (!running) return undefined; const h = setInterval(() => tick(x => x + 1), 1000); return () => clearInterval(h); }, [running]);
  const act = async (action) => {
    setBusy(true);
    try {
      const r = await api.post(`/work-packages/${wp.id}/timer`, { action });
      setT(r.timer);
      if (r.assigned_to_me) { toast(`${wp.key} is now assigned to you`); onChanged?.(); }
      if (action === 'stop') toast(`Timer stopped: ${r.timer?.seconds ? (r.timer.seconds / 3600).toFixed(2) : '0'} h recorded`);
      if (action === 'stop' || action === 'pause') onChanged?.(); // the stretch just worked is now in Spent
    } catch (e) { toast(e.message, 'error'); }
    setBusy(false);
  };
  const active = running || paused;
  // only the current assignee has the buttons (on an unassigned task anyone may start, and becomes the assignee)
  const canStart = !wp.assignee_id || wp.assignee_id === user.id;
  const own = canStart;
  const owner = t?.user_name && t.user_id !== user.id ? `${t.user_name} · ` : ''; // whose timer, when it is not yours
  const main = running ? ['pause', 'Pause', 'pause'] : paused ? ['resume', 'Resume', 'play'] : ['start', 'Start', 'play'];
  const est = Number(wp.estimated_hours) || 0;
  // Spent = the current assignee's hours (+ the stretch running now); people who worked on it before are listed below
  const by = wp.spent_by || [];
  const mineH = wp.assignee_id ? (by.find(x => x.user_id === wp.assignee_id)?.hours || 0) : (Number(wp.spent_hours) || 0);
  const past = wp.assignee_id ? by.filter(x => x.user_id !== wp.assignee_id && x.hours > 0) : [];
  const spent = mineH + liveRun(t) / 3600;
  const total = (Number(wp.spent_hours) || 0) + liveRun(t) / 3600;
  const pct = est ? Math.min(100, (spent / est) * 100) : 0;
  return (
    <section className={`wp-sec s-timer${running ? ' running' : paused ? ' paused' : ''}`}>
      <div className="wp-band">Timer</div>
      <div className="wp-sec-body">
        <div className="wp-timer">
          <div className="wp-timer-info">
            {active ? <>
              <span className="wp-timer-clock" aria-live="off">{hms(liveSeconds(t))}</span>
              <span className="xs soft">{owner}{paused && t.auto_paused_at ? `Paused automatically at the cut-off (${stamp(t.auto_paused_at)})` : `Started ${stamp(t.started_at)}`}</span>
            </> : t?.state === 'stopped' ? <>
              <span className="wp-timer-clock done">{hms(t.seconds)}</span>
              <span className="xs soft" title="The last timer on this task">{owner}Last: {stamp(t.started_at)} → {stamp(t.stopped_at)}</span>
            </> : <>
              <span className="wp-timer-clock idle">00:00:00</span>
              <span className="xs soft">{canStart ? (wp.assignee_id ? 'Start the timer when you begin work' : 'Starting the timer assigns this task to you') : `Only ${wp.assignee_name || 'the assignee'} can start the timer`}</span>
            </>}
          </div>
          {canUse && own && <div className="wp-timer-btns">
            {!(wp.is_closed && !active) && (
              <button type="button" className={`btn sm ${main[0] === 'pause' ? '' : 'primary'}`} disabled={busy} onClick={() => act(main[0])}><Icon name={main[2]} size={14} />{main[1]}</button>
            )}
            {active && <button type="button" className="btn sm icon danger-ghost" disabled={busy} onClick={() => act('stop')} title="Stop and record the hours" aria-label="Stop timer"><Icon name="stop" size={14} /></button>}
          </div>}
        </div>
        <div className="wp-spent">
          <span className="k">Spent{wp.assignee_id && past.length > 0 && <span className="xs soft"> · {wp.assignee_name}</span>}</span>
          <span><b>{fmtHours(Math.round(spent * 100) / 100)}</b> <span className="xs soft">{est ? `of ${fmtHours(est)} estimated` : 'no estimate'}</span></span>
        </div>
        <div className="wp-spent-bar"><span className={est && spent > est ? 'over' : ''} style={{ width: `${pct}%` }} /></div>
        {past.length > 0 && (
          <div className="wp-spent-past">
            <div className="xs soft">Earlier on this task</div>
            {past.map(x => (
              <div key={x.user_id} className="wp-spent-past-row"><Avatar id={x.user_id} name={x.user_name} size={18} /><span className="grow ellipsis">{x.user_name}</span><b>{fmtHours(x.hours)}</b></div>
            ))}
            <div className="wp-spent-past-row total"><span className="grow">Total on this task</span><b>{fmtHours(Math.round(total * 100) / 100)}</b></div>
          </div>
        )}
        <DailyHours wp={wp} t={t} />
        <div className="xs muted wp-lock"><Icon name="lock" size={12} /> Filled by the timer only · running timers pause at 10 PM (2 AM if resumed after 10 PM)</div>
      </div>
    </section>
  );
}

const sprintLabel = (sp) => `SPR-${sp.id}${sp.name ? ` ${sp.name}` : ''}`;

// Image files open in a preview window; others download or open in a new tab.
const isImage = (a) => /^image\/(png|jpe?g|gif|webp|bmp)$/i.test(a.content_type || '') || /\.(png|jpe?g|gif|webp|bmp)$/i.test(a.filename || '');

export const LOCATIONS = { local: 'On Local', staging: 'On Staging', production: 'On Production', external: 'On External' };
export const STAGES = [
  { key: 'new', name: 'New', color: '#8FD9C4' },
  { key: 'design', name: 'Picked', color: '#B79BDB', field: 'designer', role: 'Designer', activity: 'Design' },
  { key: 'develop', name: 'In-Progress', color: '#5BC8DE', field: 'developer', role: 'Developer', activity: 'Development' },
  { key: 'testing', name: 'Testing', color: '#F39219', field: 'tester', role: 'Tester', activity: 'Testing' },
  { key: 'closed', name: 'Closed', color: '#7D8796' },
  { key: 'rejected', name: 'Rejected', color: '#C25B6B' },
];
const utc = (s) => new Date(`${s.replace(' ', 'T')}Z`).getTime();
function fmtSpan(ms) {
  const h = Math.round(ms / 36e5);
  if (h < 1) return 'under 1 h';
  if (h < 24) return `${h} h`;
  const d = Math.floor(h / 24), r = h % 24;
  return r ? `${d} d ${r} h` : `${d} d`;
}

function StageTracker({ wp }) {
  const now = Date.now();
  const per = {};
  for (const s of wp.stages) {
    const p = (per[s.stage] ||= { ms: 0, visits: 0 });
    p.ms += (s.left_at ? utc(s.left_at) : now) - utc(s.entered_at);
    p.visits += 1;
  }
  const current = wp.board_column || 'develop';
  // tasks raised as tickets get a Ticket step first
  // the last step is Closed, or Rejected for a rejected task
  const base = STAGES.filter(st => st.key !== (current === 'rejected' ? 'closed' : 'rejected'));
  const steps = current === 'tickets' || wp.stages.some(x => x.stage === 'tickets') ? [{ key: 'tickets', name: 'Ticket', color: '#E5484D' }, ...base] : base;
  const curIdx = steps.findIndex(x => x.key === current);
  const moves = wp.stages.slice(1).reverse();
  return (
    <>
      <div className="stage-track" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
        {steps.map((st, i) => {
          const p = per[st.key];
          const hours = st.activity ? wp.stage_hours?.[st.activity] : null;
          return (
            <div key={st.key} className={`stage-step${st.key === current ? ' current' : ''}${!p && i > curIdx ? ' future' : ''}`} style={{ '--c': st.color }}>
              <div className="name">{st.name}{st.key === current && <span className="now">Now</span>}</div>
              {st.field && <div className="person">{wp[`${st.field}_id`] ? <Person id={wp[`${st.field}_id`]} name={wp[`${st.field}_name`]} /> : <span className="muted">No {st.role.toLowerCase()}</span>}</div>}
              <div className="figs">
                {p && st.key !== 'closed' && <div>{st.key === current ? 'For' : 'Took'} {fmtSpan(p.ms)}</div>}
                {hours > 0 && <div>{fmtHours(hours)} logged</div>}
                {p?.visits > 1 && <div>Came back {p.visits - 1}×</div>}
                {!p && st.key !== 'closed' && <div>Not yet</div>}
              </div>
            </div>
          );
        })}
      </div>
      {moves.length > 0 && (
        <ul className="stage-history">
          {moves.slice(0, 6).map((m, i) => (
            <li key={i} title={fmtDateTime(m.entered_at)}>
              Moved to <b>{steps.find(x => x.key === m.stage)?.name || m.stage}</b> by {m.user_name || 'someone'}, {timeAgo(m.entered_at)}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
const REL_LABEL = {
  out: { relates: 'Related to', blocks: 'Blocks', precedes: 'Precedes', duplicates: 'Duplicates' },
  in: { relates: 'Related to', blocks: 'Blocked by', precedes: 'Follows', duplicates: 'Duplicated by' },
};

function useLabeler(info, sprints) {
  const { meta, userById, projects } = useApp();
  return (field, v) => {
    if (field === 'sprint_id' && v == null) return 'Unpicked';
    if (v === null || v === undefined || v === '') return '(empty)';
    switch (field) {
      case 'type_id': return meta.types.find(t => t.id === v)?.name ?? v;
      case 'status_id': return meta.statuses.find(t => t.id === v)?.name ?? v;
      case 'location': return LOCATIONS[v] || 'Not set';
      case 'priority_id': return meta.priorities.find(t => t.id === v)?.name ?? v;
      case 'criticality_id': return v == null ? 'Not set' : (meta.criticalities || []).find(t => t.id === v)?.name ?? v;
      case 'assignee_id': case 'responsible_id': case 'designer_id': case 'developer_id': case 'tester_id': return userById(v)?.name ?? `user ${v}`;
      case 'version_id': return info?.versions.find(x => x.id === v)?.name ?? `version ${v}`;
      case 'sprint_id': { const x = sprints?.find(y => y.id === v); return x ? `SPR-${x.id} ${x.name}` : `SPR-${v} (deleted)`; }
      case 'category_id': return info?.categories.find(x => x.id === v)?.name ?? `category ${v}`;
      case 'parent_id': return `#${v}`;
      case 'project_id': return projects.find(p => p.id === v)?.name ?? `project ${v}`;
      case 'start_date': case 'due_date': return fmtDate(v, { year: true });
      case 'done_ratio': return `${v}%`;
      case 'estimated_hours': return fmtHours(v);
      default: return String(v);
    }
  };
}

function Journal({ j, label, canEditOwn, onSaved }) {
  const { user } = useApp();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(j.notes || '');
  const [busy, run] = useAsync();
  let changes = {};
  try { changes = JSON.parse(j.changes || '{}') || {}; } catch { changes = {}; }
  const created = changes.created;
  const save = async () => { if (await run(() => api.patch(`/journals/${j.id}`, { notes: text }))) { setEditing(false); onSaved(); } };
  return (
    <div className="journal" id={`j${j.id}`}>
      <Avatar id={j.user_id} name={j.user_name || (j.user_id ? 'Someone' : 'System')} size="sm" />
      <div className="body">
        <div className="meta"><b>{j.user_name || (j.user_id ? 'Someone' : 'System')}</b> {created ? 'created this task' : j.kind === 'note' ? 'added a solution note' : j.notes && !Object.keys(changes).length ? 'commented' : 'made changes'} <span title={fmtDateTime(j.created_at)}>{timeAgo(j.created_at)}</span>
          {canEditOwn && j.user_id === user.id && j.notes && !editing && <button className="btn sm ghost" style={{ height: 22, marginLeft: 6 }} onClick={() => setEditing(true)}>Edit</button>}
        </div>
        {!created && Object.keys(changes).length > 0 && (
          <ul className="changes">
            {Object.entries(changes).map(([k, [from, to]]) => (
              <li key={k}>
                {k === 'description' ? <><b>Description</b> updated</>
                  : k === 'relation_added' ? <>Added relation <b>{to}</b></>
                  : k === 'attachment' ? <>Attached <b>{to}</b></>
                  : k === 'link_added' ? <>Added link <b>{to}</b></>
                  : <><b>{FIELD_LABELS[k] || k}</b> {from == null ? 'set to' : <>changed from {label(k, from)} to</>} <b>{label(k, to)}</b></>}
              </li>
            ))}
          </ul>
        )}
        {j.notes && (editing ? (
          <div className="stack tight" style={{ marginTop: 6 }}>
            <MarkdownEditor value={text} onChange={setText} rows={3} plain />
            <div className="row"><button className="btn sm primary" disabled={busy} onClick={save}>Save</button><button className="btn sm" onClick={() => setEditing(false)}>Cancel</button></div>
          </div>
        ) : <div className="comment"><Markdown text={j.notes} /></div>)}
      </div>
    </div>
  );
}

function AddRelation({ wp, onDone, onClose }) {
  const [type, setType] = useState('relates');
  const [to, setTo] = useState(null);
  const [busy, run] = useAsync();
  const save = async () => { if (await run(() => api.post(`/work-packages/${wp.id}/relations`, { to_id: to, type }), 'Relation added')) { onDone(); onClose(); } };
  return (
    <Modal title="Add relation" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!to || busy} onClick={save}>Add relation</button></>}>
      <Field label="This task">
        <select value={type} onChange={(e) => setType(e.target.value)}>
          <option value="relates">is related to</option><option value="blocks">blocks</option><option value="blocked_by">is blocked by</option>
          <option value="precedes">precedes (must finish before)</option><option value="follows">follows (starts after)</option><option value="duplicates">duplicates</option>
        </select>
      </Field>
      <Field label="Other task"><WpSearchSelect value={to} onChange={setTo} excludeId={wp.id} /></Field>
    </Modal>
  );
}

function MoveModal({ wp, onClose, onDone }) {
  const { projects } = useApp();
  const [pid, setPid] = useState('');
  const [busy, run] = useAsync();
  const save = async () => { const r = await run(() => api.patch(`/work-packages/${wp.id}`, { project_id: Number(pid) }), 'Moved'); if (r) { onDone(r); onClose(); } };
  return (
    <Modal title={`Move ${wp.key} to another project`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!pid || busy} onClick={save}>Move</button></>}>
      <p className="soft small" style={{ margin: 0 }}>The task gets a new ID in the target project. Version and category are cleared.</p>
      <Field label="Target project">
        <select value={pid} onChange={(e) => setPid(e.target.value)}>
          <option value="">Choose a project</option>
          {projects.filter(p => p.id !== wp.project_id).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </Field>
    </Modal>
  );
}

export default function WpDetail({ wpId, embedded = false, onClose, onChanged }) {
  const params = useParams();
  const id = wpId ?? params.id;
  const nav = useNavigate();
  const { meta, user, toast, isAdmin } = useApp();
  const { data: wp, error, loading, reload, setData } = useLoad(() => api.get(`/work-packages/${id}`), [id]);
  const info = useProjectInfo(wp?.project_id);
  // every sprint that has not ended (a sprint without this project gets it added when the task moves in), recent first
  const { data: sprintData } = useLoad(() => (wp?.project_id ? api.get('/sprints') : null), [wp?.project_id]);
  const sprints = (sprintData?.sprints || []).filter(x => x.state !== 'ended' || x.id === wp?.sprint_id).sort((a, b) => b.start_date.localeCompare(a.start_date));
  const label = useLabeler(info, sprints);
  const [subject, setSubject] = useState('');
  const [comment, setComment] = useState('');
  const [note, setNote] = useState('');
  const [solTab, setSolTab] = useState('notes');
  const [allActivity, setAllActivity] = useState(false);
  const [modal, setModal] = useState(null);
  const [tab, setTab] = useState('comments');
  const [preview, setPreview] = useState(null); // an image attachment shown large
  const { data: cal } = useLoad(() => api.get('/work-calendar'), []);
  const [busy, run] = useAsync();
  useEffect(() => { if (wp) setSubject(wp.subject); }, [wp]);
  useEffect(() => { if (wp && !embedded) document.title = `${wp.key} ${wp.subject}`; }, [wp, embedded]);
  const firstLoad = useRef(true);
  useEffect(() => { if (!wp) return; if (firstLoad.current) { firstLoad.current = false; return; } if (embedded) onChanged?.(); }, [wp]); // eslint-disable-line react-hooks/exhaustive-deps

  if (loading && !wp) return <div className="content"><Loading /></div>;
  if (error) return <div className="content"><ErrorBox error={error} /></div>;
  if (!wp) return null;

  const can = wp.can;
  const members = (info?.members || []).filter(m => m.status === 'active').map(m => ({ id: m.user_id, name: m.name }));
  const update = async (changes, msg) => {
    const r = await run(() => api.patch(`/work-packages/${wp.id}`, changes), msg);
    if (r) reload();
    return r;
  };
  const saveSubject = () => { if (subject.trim() && subject !== wp.subject) update({ subject }); else setSubject(wp.subject); };
  const postNote = async () => {
    if (!note.trim()) return;
    if (await run(() => api.post(`/work-packages/${wp.id}/comments`, { notes: note, kind: 'note' }))) { setNote(''); reload(); }
  };
  const postComment = async () => {
    if (!comment.trim()) return;
    if (await run(() => api.post(`/work-packages/${wp.id}/comments`, { notes: comment }))) { setComment(''); reload(); }
  };
  const del = async () => {
    if (!await confirmDialog({ title: `Delete ${wp.key}?`, message: `“${wp.subject}” and its comments and time links will be removed. Child items stay but lose their parent.`, confirmLabel: 'Delete', danger: true })) return;
    if (await run(() => api.del(`/work-packages/${wp.id}`), 'Task deleted')) nav(`/projects/${wp.project_identifier}/work-packages`);
  };
  const toggleWatch = async () => {
    if (wp.watching) await run(() => api.del(`/work-packages/${wp.id}/watchers/${user.id}`));
    else await run(() => api.post(`/work-packages/${wp.id}/watchers`, {}));
    reload();
  };
  const upload = async (files) => {
    for (const f of files) await run(() => api.upload(f, 'wp', wp.id), `Uploaded ${f.name}`);
    reload();
  };
  const sel = (field, list, opts = {}) => (
    <select value={wp[field] ?? ''} disabled={!can.edit || busy || (opts.assign && !can.assign)} aria-label={FIELD_LABELS[field]}
      onChange={(e) => update({ [field]: e.target.value === '' ? null : Number(e.target.value) })}>
      {opts.empty && <option value="">{opts.empty}</option>}
      {list.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
    </select>
  );
  const isMilestone = !!wp.is_milestone;
  const dueOn = meta?.due_dates !== false; // due dates can be switched off
  const prioDays = dueOn ? cal?.priority_days?.[wp.priority_id] || null : null;
  const curTab = tab;
  const comments = wp.journals;
  // comments (notes on their own) above the tabs; the change history in the side panel
  const isTalk = (j) => { let c = {}; try { c = JSON.parse(j.changes || '{}') || {}; } catch { /* ignore */ } return !!j.notes && !Object.keys(c).length; };
  const talk = comments.filter(j => isTalk(j) && j.kind !== 'note');
  const solNotes = comments.filter(j => j.kind === 'note' && j.notes);

  return (
    <div className={`content${embedded ? ' wp-embedded' : ''}`} style={{ '--pc': wp.project_color }}>
      {/* One row: where the task lives (project / Tasks / parents / key), then its type and sprint */}
      <div className="row wrap wp-headrow">
        <div className="breadcrumbs wp-crumbs">
          <Link to={`/projects/${wp.project_identifier}`}><span className="key" style={{ '--pc': wp.project_color }}>{wp.project_name}</span></Link>
          <span>/</span><Link to={`/projects/${wp.project_identifier}/work-packages`}>Tasks</Link>
          {wp.ancestors.map(a => <span key={a.id} className="row" style={{ gap: 6 }}><span>/</span><Link to={`/wp/${a.id}`} title={a.subject}>{a.key}</Link></span>)}
          <span>/</span>
        </div>
        <Key k={wp.key} color={wp.project_color} />
        {can.edit ? (
          <select value={wp.type_id} onChange={(e) => update({ type_id: Number(e.target.value) })} aria-label="Type"
            style={{ width: 'auto', height: 26, fontSize: 12, fontWeight: 650, color: wp.type_color, borderColor: 'transparent', paddingLeft: 6 }}>
            {meta.types.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        ) : <TypeLabel name={wp.type_name} color={wp.type_color} />}
        {(() => {
          // anyone who can see the task can change its sprint; an ended sprint is locked (administrators only)
          const locked = !isAdmin && wp.sprint_state === 'ended';
          const tip = locked ? `${wp.sprint_name} has ended; only an administrator can change the sprint` : 'Sprint (Task Board)';
          return (
            <select className={`wp-head-select wp-sprint-select${wp.sprint_id ? ` ${wp.sprint_state}` : ''}`} value={wp.sprint_id || ''} disabled={locked || !sprintData}
              aria-label="Sprint" title={tip} onChange={(e) => update({ sprint_id: e.target.value ? Number(e.target.value) : null })}>
              <option value="">Sprint: Unpicked</option>
              {wp.sprint_id && !sprints.some(x => x.id === wp.sprint_id) && <option value={wp.sprint_id}>SPR-{wp.sprint_id} · {wp.sprint_name}</option>}
              {sprints.map(x => <option key={x.id} value={x.id} disabled={!isAdmin && x.state === 'ended' && x.id !== wp.sprint_id}>{sprintOption(x)}</option>)}
            </select>
          );
        })()}
        <span className="spacer" />
        <button className="btn sm" onClick={toggleWatch} title={wp.watching ? 'You follow this task and get notified about changes. Click to unfollow.' : 'Follow this task to get notified about changes'}><Icon name="eye" />{wp.watching ? 'Unfollow' : 'Follow'}</button>
        <MoreMenu>
          {embedded && <Link className="menu-item" to={`/wp/${wp.id}`}><Icon name="link" size={16} />Open full page</Link>}
          <button className="menu-item" onClick={() => { navigator.clipboard?.writeText(embedded ? `${window.location.origin}/wp/${wp.id}` : window.location.href); toast('Link copied'); }}><Icon name="link" size={16} />Copy link</button>
          {can.create && <button className="menu-item" onClick={() => setModal('copy')}><Icon name="copy" size={16} />Duplicate</button>}
          {can.edit && <button className="menu-item" onClick={() => setModal('move')}><Icon name="folder" size={16} />Move to project</button>}
          {can.delete && <><div className="menu-sep" /><button className="menu-item danger" onClick={del}><Icon name="trash" size={16} />Delete</button></>}
        </MoreMenu>
        {embedded && <button type="button" className="icon-btn" onClick={onClose} aria-label="Close" title="Close (Esc)"><Icon name="x" size={18} /></button>}
      </div>
      <div className="wp-layout">
        <div style={{ minWidth: 0 }}>
          {can.edit ? (
            <textarea className="wp-title" rows={1} value={subject} onChange={(e) => setSubject(e.target.value.replace(/\n/g, ' '))} onBlur={saveSubject}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } if (e.key === 'Escape') { setSubject(wp.subject); e.currentTarget.blur(); } }} aria-label="Subject" />
          ) : <h1 style={{ fontSize: 22 }}>{wp.subject}</h1>}
          <div className="small muted" style={{ marginTop: 6 }}>
            Created by {wp.author_name || 'someone'} {timeAgo(wp.created_at)}, updated {timeAgo(wp.updated_at)}
            {' · '}<SourceTag source={wp.source} />
            {wp.closed_on && <> · Closed {fmtDate(wp.closed_on)}</>}
            {wp.ticket && <> · From ticket {can.open_ticket ? <Link to={`/ticket-board?ticket=${wp.ticket.ticket_no}`}>#{wp.ticket.ticket_no}</Link> : `#${wp.ticket.ticket_no}`}</>}
          </div>
          {wp.ticket?.email && <div><FullEmailButton email={wp.ticket.email} /></div>}

          <div className="wp-psol">
            <div className={`wp-module step${wp.module ? ' done' : ''}`}>
              <span className="section-title" style={{ margin: 0 }}>Module</span>
              <div className="grow"><ModuleInput projectId={wp.project_id} value={wp.module || ''} disabled={!can.edit || busy} onSave={(v) => update({ module: v })} /></div>
            </div>
            <TextSection title="Problem" value={wp.description} canEdit={can.edit} busy={busy} onSave={(v) => update({ description: v })}
              empty={can.edit ? 'No problem described yet. Add details, steps to reproduce or acceptance criteria.' : 'Not described.'} />
            <section className={`wp-psol-part plain step wp-sol${solNotes.length || wp.attachments.length ? ' done' : ''}`}>
              <div className="section-title">Solution</div>
              <div className="wp-sol-tabs" role="tablist" aria-label="Solution">
                <button type="button" role="tab" aria-selected={solTab === 'notes'} className={solTab === 'notes' ? 'active' : ''} onClick={() => setSolTab('notes')}>Notes <span className="muted">({solNotes.length})</span></button>
                <button type="button" role="tab" aria-selected={solTab === 'files'} className={solTab === 'files' ? 'active' : ''} onClick={() => setSolTab('files')}>Attachments <span className="muted">({wp.attachments.length} of {wp.max_files})</span></button>
              </div>
              {solTab === 'notes' && <div className="wp-sol-body">
                {solNotes.map(j => <Journal key={j.id} j={j} label={label} canEditOwn onSaved={reload} />)}
                {!solNotes.length && <p className="small muted" style={{ margin: '2px 0 8px' }}>No notes yet. Write how the task was solved: what was changed or checked.</p>}
                {can.comment && <>
                  <MarkdownEditor value={note} onChange={setNote} rows={3} placeholder="Add a solution note. Type @ to notify anyone." onSubmitShortcut={postNote} plain />
                  <div className="row" style={{ marginTop: 6 }}><button className="btn primary sm" disabled={busy || !note.trim()} onClick={postNote}>Add note</button><span className="xs muted">Ctrl + Enter to save. People you @mention are notified.</span></div>
                </>}
              </div>}
              {solTab === 'files' && <div className="wp-sol-body">
                {can.upload && wp.attachments.length < wp.max_files && (
                  <label className="btn sm ghost" style={{ cursor: 'pointer', alignSelf: 'flex-start', marginBottom: 8 }}><Icon name="paperclip" />Attach proof
                    <input type="file" multiple hidden accept={FILE_ACCEPT} onChange={(e) => { upload([...e.target.files].slice(0, wp.max_files - wp.attachments.length)); e.target.value = ''; }} />
                  </label>
                )}
              {!wp.attachments.length && <p className="small muted">{can.upload ? `Attach up to ${wp.max_files} photos, PDF or ZIP files that show the solution.` : 'No proof attached yet.'}</p>}
              {wp.attachments.length > 0 && (
                <div className="panel">
                  {wp.attachments.map(a => (
                    <div key={a.id} className="child-row">
                      {isImage(a) ? (
                        <button type="button" className="wp-thumb" onClick={() => setPreview(a)} title={`Preview ${a.filename}`} aria-label={`Preview ${a.filename}`}>
                          <img src={`/api/attachments/${a.id}/download?inline=1`} alt="" loading="lazy" />
                        </button>
                      ) : <Icon name="paperclip" size={15} />}
                      {isImage(a)
                        ? <button type="button" className="link-btn ellipsis grow" style={{ textAlign: 'left' }} onClick={() => setPreview(a)}>{a.filename}</button>
                        : <a href={`/api/attachments/${a.id}/download?inline=1`} target="_blank" rel="noreferrer" className="ellipsis grow">{a.filename}</a>}
                      <span className="xs muted">{fmtSize(a.size)}, {a.uploaded_by_name}, {timeAgo(a.created_at)}</span>
                      <a className="icon-btn" href={`/api/attachments/${a.id}/download`} aria-label="Download"><Icon name="download" /></a>
                      {(a.uploaded_by === user.id || can.edit) && <button className="icon-btn" aria-label="Delete file" onClick={async () => {
                        if (await confirmDialog({ message: `Delete ${a.filename}?`, confirmLabel: 'Delete', danger: true })) { await run(() => api.del(`/attachments/${a.id}`)); reload(); }
                      }}><Icon name="trash" /></button>}
                    </div>
                  ))}
                </div>
              )}
              </div>}
            </section>
          </div>

          <div className="wp-tabs" role="tablist" aria-label="Comments and child tasks">
            <button type="button" role="tab" aria-selected={curTab === 'comments'} className={curTab === 'comments' ? 'active' : ''} onClick={() => setTab('comments')}>Comments <span className="muted">({talk.length})</span></button>
            <button type="button" role="tab" aria-selected={curTab === 'children'} className={curTab === 'children' ? 'active' : ''} onClick={() => setTab('children')}>Child tasks <span className="muted">({wp.children.length})</span></button>
          </div>
          <div className="wp-tab-body">
            {curTab === 'comments' && (
              <div className="wp-comments">
                {talk.map(j => <Journal key={j.id} j={j} label={label} canEditOwn onSaved={reload} />)}
                {!talk.length && <p className="small muted" style={{ margin: '4px 0 8px' }}>No comments yet.</p>}
                {can.comment && (
                  <div className="wp-comment-box">
                    <MarkdownEditor value={comment} onChange={setComment} rows={3} placeholder="Write a comment. Type @ to notify someone." onSubmitShortcut={postComment} mentionUsers={members.length ? members : undefined} plain />
                    <div className="row" style={{ marginTop: 6 }}><button className="btn primary sm" disabled={busy || !comment.trim()} onClick={postComment}>Comment</button><span className="xs muted">Ctrl + Enter to send.</span></div>
                  </div>
                )}
              </div>
            )}
            {curTab === 'children' && <>
              <div className="section-title">Child tasks <span className="muted">({wp.children.length})</span>
                {can.create && <span className="actions"><button className="btn sm ghost" onClick={() => setModal('child')}><Icon name="plus" />Add child</button></span>}
              </div>
              {wp.children.length > 0 ? (
                <div className="panel">
                  {wp.children.map(c => (
                    <div key={c.id} className="child-row">
                      <Key k={c.key} color={c.project_color} /><TypeLabel name={c.type_name} color={c.type_color} />
                      <Link to={`/wp/${c.id}`} className="ellipsis grow" style={{ color: 'var(--ink)' }}>{c.subject}</Link>
                      <Person id={c.assignee_id} name={c.assignee_name} muted="" />
                      <StatusPill name={c.status_name} color={c.status_color} />
                    </div>
                  ))}
                  <div className="child-row"><span className="small muted">Children done</span><span className="grow"><Progress value={wp.children.length ? (wp.children.filter(c => c.is_closed).length / wp.children.length) * 100 : 0} /></span></div>
                </div>
              ) : <p className="small muted">Break this down into smaller tasks to track progress.</p>}
            </>}
          </div>


        </div>

        <aside className="panel wp-side wp-side-c">
          {!isMilestone && <WorkTimer wp={wp} onChanged={reload} canUse={can.log_time} />}
          <section className="wp-sec s-status">
            <div className="wp-band">Status &amp; people{wp.carry_from && <span className="wp-carry" title={`Moved here from ${sprintLabel(wp.carry_from)}`}><Icon name="chevronRight" size={12} />Carry Forward · from SPR-{wp.carry_from.id}</span>}</div>
            <div className="wp-sec-body">
              <div className="attr-list">
                <span className="k">Status</span>
                <span className="v">{sel('status_id', meta.statuses)}</span>
                <span className="k">Priority</span>
                <span className="v">{sel('priority_id', [...meta.priorities].reverse())}</span>
                <span className="k">Requestor</span>
                <span className="v wp-v-dated"><RequestedBy value={wp.requested_by || ''} disabled={!can.edit || busy} onSave={(v) => update({ requested_by: v })} /><small title={fmtDateTime(wp.created_at)}>Created {fmtDate(wp.created_at, { year: true })}</small></span>
                <span className="k">Assigned To</span>
                <span className="v wp-v-dated">{can.assign || !can.edit
                  ? <UserSelect value={wp.assignee_id} disabled={!can.edit || !can.assign} onChange={(v) => update({ assignee_id: v })} />
                  : <select value={wp.assignee_id ?? ''} onChange={(e) => update({ assignee_id: e.target.value ? Number(e.target.value) : null })}>
                      <option value="">Unassigned</option><option value={user.id}>{user.name}</option>
                      {wp.assignee_id && wp.assignee_id !== user.id && <option value={wp.assignee_id}>{wp.assignee_name}</option>}
                    </select>}
                  {wp.assigned_at && <small title={fmtDateTime(wp.assigned_at)}>Assigned {fmtDate(wp.assigned_at, { year: true })}</small>}
                </span>
                <span className="k">Assigned By</span>
                <span className="v" style={{ paddingLeft: 8 }}>{wp.assigned_by_name || <span className="muted">—</span>}</span>
                <span className="k">Update/Close</span>
                <span className="v" style={{ paddingLeft: 8 }} title={fmtDateTime(wp.updated_at)}>
                  {wp.is_closed
                    ? `${wp.status_name === 'Rejected' ? 'Rejected' : 'Closed'} on ${fmtDate(wp.closed_on || wp.updated_at, { year: true })}`
                    : `Updated on ${fmtDate(wp.updated_at, { year: true })}`}
                </span>
                {dueOn && <>
                <span className="k">{isMilestone ? 'Date' : 'Due date'}</span>
                <span className="v">
                  <input type="date" value={wp.due_date || ''} disabled={!can.edit} min={wp.start_date || undefined}
                    onChange={(e) => update(isMilestone ? { start_date: e.target.value || null, due_date: e.target.value || null } : { due_date: e.target.value || null })} />
                </span>
                {wp.due_date && <><span className="k" /><span className="v" style={{ paddingLeft: 8 }}><Due date={wp.due_date} closed={wp.is_closed} /></span></>}
                {!isMilestone && !!prioDays && <><span className="k" /><span className="v xs muted" style={{ paddingLeft: 8 }}>{wp.priority_name.split(' ')[0]} = {prioDays} working day{prioDays === 1 ? '' : 's'}; changing the priority sets the due date again</span></>}
                </>}
                {!isMilestone && <>
                  <span className="k">Estimated</span>
                  <span className="v"><input type="number" min="0" step="0.5" defaultValue={wp.estimated_hours ?? ''} key={`e${wp.estimated_hours}`} disabled={!can.edit} placeholder="2"
                    onBlur={(e) => { const v = e.target.value === '' ? null : Number(e.target.value); if (v !== wp.estimated_hours) update({ estimated_hours: v }); }} /></span>
                </>}
              </div>
            </div>
          </section>
          <section className="wp-sec s-act">
            <div className="wp-band">Activity<span>{comments.length}</span></div>
            <div className="wp-sec-body wp-activity">
              {/* newest first; the latest 4, "View all" for the rest */}
              {[...comments].reverse().slice(0, allActivity ? undefined : 4).map(j => <Journal key={j.id} j={j} label={label} canEditOwn onSaved={reload} />)}
              {comments.length > 4 && (
                <button type="button" className="link-btn wp-act-more" onClick={() => setAllActivity(v => !v)}>
                  {allActivity ? 'Show less' : `View all (${comments.length})`}
                </button>
              )}
              {wp.meetings.length > 0 && <>
                <div className="small soft" style={{ margin: '14px 0 6px' }}>Discussed in meetings</div>
                {wp.meetings.map(m => <div key={m.id} className="small"><Link to={`/meetings/${m.id}`}>{m.title}</Link> <span className="muted">{fmtDate(m.starts_at.slice(0, 10))}</span></div>)}
              </>}
            </div>
          </section>
          <section className="wp-sec s-fol">
            <div className="wp-band">Followers<span>{wp.watchers.length}</span></div>
            <div className="wp-sec-body">
              <div className="row wrap">{wp.watchers.map(w => <Avatar key={w.id} id={w.id} name={w.name} size="sm" />)}{!wp.watchers.length && <span className="small muted">Nobody</span>}</div>
            </div>
          </section>
        </aside>
      </div>
      {modal === 'child' && <NewWpModal projectId={wp.project_id} title={`New child of ${wp.key}`} defaults={{ parent_id: wp.id, version_id: wp.version_id || '' }} onClose={() => setModal(null)} onCreated={() => reload()} />}
      {modal === 'copy' && <NewWpModal projectId={wp.project_id} title={`Duplicate ${wp.key}`} onClose={() => setModal(null)}
        defaults={{ type_id: wp.type_id, subject: `${wp.subject} (copy)`, description: wp.description || '', priority_id: wp.priority_id, assignee_id: wp.assignee_id, responsible_id: wp.responsible_id, designer_id: wp.designer_id, developer_id: wp.developer_id, tester_id: wp.tester_id, parent_id: wp.parent_id, version_id: wp.version_id || '', start_date: wp.start_date || '', due_date: wp.due_date || '', estimated_hours: wp.estimated_hours ?? '' }} />}
      {preview && (() => {
        const imgs = wp.attachments.filter(isImage);
        const i = Math.max(0, imgs.findIndex(x => x.id === preview.id));
        const go = (d) => setPreview(imgs[(i + d + imgs.length) % imgs.length]);
        return (
          <Modal title={preview.filename} wide onClose={() => setPreview(null)} footer={<>
            {imgs.length > 1 && <><button type="button" className="btn" onClick={() => go(-1)}><Icon name="chevronLeft" />Previous</button><span className="xs muted">{i + 1} of {imgs.length}</span><button type="button" className="btn" onClick={() => go(1)}>Next<Icon name="chevronRight" /></button></>}
            <span className="spacer" />
            <a className="btn" href={`/api/attachments/${preview.id}/download`}><Icon name="download" />Download</a>
            <button type="button" className="btn primary" onClick={() => setPreview(null)}>Close</button>
          </>}>
            <div className="wp-preview"><img src={`/api/attachments/${preview.id}/download?inline=1`} alt={preview.filename} /></div>
          </Modal>
        );
      })()}
      {modal === 'relation' && <AddRelation wp={wp} onDone={reload} onClose={() => setModal(null)} />}
      {modal === 'move' && <MoveModal wp={wp} onClose={() => setModal(null)} onDone={(r) => { setData(null); nav(`/wp/${r.id}`); reload(); }} />}
      {modal === 'time' && <LogTimeModal wp={wp} onClose={() => setModal(null)} onSaved={reload} />}
    </div>
  );
}
