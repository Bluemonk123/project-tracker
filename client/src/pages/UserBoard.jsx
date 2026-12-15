// User Board: for a day or a date range, each person's tasks (assigned / closed / pending, counted from what happened
// to tasks in that time), their daily capacity and the hours they used; below, the work behind those hours.
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import BoardSwitch from '../components/BoardSwitch.jsx';
import { sprintWhen, SprintPicker, ProjectMultiSelect, idList } from './SprintPlanning.jsx';
import { LOCATIONS } from './WpDetail.jsx';
import { api, qs } from '../api.js';
import { useApp, useLoad } from '../context.jsx';
import { Loading, ErrorBox, Empty, Person, StatusPill, Modal } from '../components/ui.jsx';
import Icon from '../components/Icon.jsx';
import { useOpenTask } from '../components/TaskPanel.jsx';
import { fmtDate } from '../lib/format.js';

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const shift = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); };
const weekStart = () => { const d = new Date(); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return iso(d); };
const monthStart = () => { const d = new Date(); d.setDate(1); return iso(d); };
// short: "11 Dec, 12:02" (day only for hand-logged hours)
const brief = (v) => (!v ? '' : /^\d{4}-\d{2}-\d{2}$/.test(v) ? fmtDate(v) : new Date(v.includes('T') ? v : `${v.replace(' ', 'T')}Z`).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }));
const h2 = (n) => (n ? `${Number(n).toFixed(2).replace(/\.?0+$/, '')} h` : '0 h');
const when = (v) => {
  if (!v) return '—';
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return fmtDate(v, { year: true });
  return new Date(v.includes('T') ? v : `${v.replace(' ', 'T')}Z`).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
};

// One work run: start (left), hours (middle), stop or ∞ while it is still open (right), and a bar of the hours against
// the person's daily capacity — moving while the timer runs.
function SessionBar({ s }) {
  const live = s.kind === 'timer' && s.state === 'running';
  const [, tick] = useState(0);
  useEffect(() => { if (!live) return undefined; const h = setInterval(() => tick(x => x + 1), 1000); return () => clearInterval(h); }, [live]);
  const secs = s.kind === 'timer' && s.state !== 'stopped' ? s.seconds + (live && s.run_started_at ? (Date.now() - Date.parse(s.run_started_at)) / 1000 : 0) : s.hours * 3600;
  const hours = secs / 3600;
  const pct = s.capacity ? Math.min(100, (hours / s.capacity) * 100) : 0;
  const clock = `${Math.floor(secs / 3600)}h ${String(Math.floor(secs / 60) % 60).padStart(2, '0')}m`;
  return (
    <div className={`ub-sess ${s.kind === 'manual' ? 'manual' : s.state}`} title={`${h2(Math.round(hours * 100) / 100)} of ${h2(s.capacity)} daily capacity`}>
      <div className="ub-sess-top">
        <span className="xs soft nowrap" title={when(s.start)}>{brief(s.start)}</span>
        <b className="ub-sess-h">{live || s.state === 'paused' ? clock : h2(s.hours)}{s.state === 'paused' && <span className="xs muted"> · paused</span>}{s.kind === 'manual' && <span className="xs muted"> · logged</span>}</b>
        <span className="xs soft">{s.kind === 'manual' ? '' : s.state === 'stopped' ? <span className="nowrap" title={when(s.stop)}>{brief(s.stop)}</span> : <span className="ub-inf" title="Not stopped yet">∞</span>}</span>
      </div>
      <div className="ub-sess-bar"><span style={{ width: `${Math.max(2, pct)}%` }} /></div>
    </div>
  );
}

// Work and hours for one person (or everyone): their tasks — all, or only the assigned / closed / pending ones counted
// above — with the time worked on each (one bar per timer run or logged entry).
const FILTERS = [['all', 'All'], ['assigned', 'Assigned'], ['closed', 'Closed'], ['pending', 'Pending']];
function WorkModal({ data, work, setWork, onClose }) {
  const openTask = useOpenTask();
  const u = data.users.find(x => x.id === work.user) || null;
  const mine = data.sessions.filter(x => !u || x.user_id === u.id);
  const byTask = new Map();
  for (const x of mine) { if (!byTask.has(x.wp_id)) byTask.set(x.wp_id, []); byTask.get(x.wp_id).push(x); }
  let ids;
  if (!u) ids = [...byTask.keys()];
  else {
    const closed = new Set(u.closed_ids);
    ids = work.filter === 'assigned' ? u.task_ids : work.filter === 'closed' ? u.closed_ids : work.filter === 'pending' ? u.task_ids.filter(id => !closed.has(id))
      : [...new Set([...u.task_ids, ...byTask.keys()])];
  }
  const rows = ids.map(id => data.tasks[id]).filter(Boolean);
  const count = (f) => (f === 'assigned' ? u.assigned : f === 'closed' ? u.closed : f === 'pending' ? u.pending : new Set([...u.task_ids, ...byTask.keys()]).size);
  return (
    <Modal wide="xl" title={`Work and hours · ${u ? u.name : 'Everyone'}`} onClose={onClose} footer={<button type="button" className="btn primary" onClick={onClose}>Close</button>}>
      {u && (
        <div className="ub-presets" style={{ marginBottom: 12 }}>
          {FILTERS.map(([k, l]) => <button key={k} type="button" className={`chip${work.filter === k ? ' active' : ''}`} onClick={() => setWork({ ...work, filter: k })}>{l} <span className="muted">{count(k)}</span></button>)}
        </div>
      )}
      {!rows.length ? <Empty small>{u ? 'No tasks here in this time.' : 'No timed or logged work in this time.'}</Empty> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr>
              <th>Task ID</th><th>Sprint ID</th><th>Task subject</th><th>Requestor</th><th>Assignee</th><th>Assigned</th><th style={{ minWidth: 260 }}>Utilization</th>
            </tr></thead>
            <tbody>
              {rows.map(t => {
                const runs = byTask.get(t.wp_id) || [];
                const by = [...new Set(runs.map(x => x.user_id !== t.assignee_id && x.user_name).filter(Boolean))];
                return (
                  <tr key={t.wp_id}>
                    <td className="nowrap"><a href={`/wp/${t.wp_id}`} className="key plain" style={{ '--pc': t.project_color }} onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); onClose(); openTask(t.wp_id); }}>{t.wp_key}</a></td>
                    <td className="small nowrap">{t.sprint_id ? `SPR-${t.sprint_id}` : <span className="muted">—</span>}</td>
                    <td style={{ minWidth: 200 }}>{t.subject}<div><StatusPill name={t.status_name} color={t.status_color} /></div></td>
                    <td className="small">{t.requested_by || <span className="muted">—</span>}</td>
                    <td className="small">{t.assignee_name || <span className="muted">Unassigned</span>}{by.length > 0 && <div className="xs muted">Worked by {by.join(', ')}</div>}</td>
                    <td className="small nowrap">{when(t.assigned_at)}</td>
                    <td>{runs.length ? <div className="ub-runs">{runs.map(x => <SessionBar key={`${x.kind}-${x.id}`} s={x} />)}</div> : <span className="xs muted">No time recorded</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

export default function UserBoard() {
  const { toast } = useApp();
  const today = shift(0);
  // dates and sprint: empty = let the server choose (it opens on the running Internal sprint and its dates)
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [sprintId, setSprintId] = useState(''); // '' = default sprint, '0' = all sprints, else a sprint id
  const [work, setWork] = useState(null); // { user: id | null, filter: 'all' | 'assigned' | 'closed' | 'pending' } — the Work and hours window
  // the Sprint Board's filters
  const [f, setFAll] = useState({ requester: '', member: '', project: '', type: '', location: '' });
  const setF = (patch) => setFAll(x => ({ ...x, ...patch }));
  const { meta } = useApp();
  const query = { sprint_id: sprintId, from, to: from ? (to || from) : '', requester: f.requester, member: f.member, project_id: f.project, type_id: f.type, location: f.location };
  const { data, loading, error, reload } = useLoad(() => api.get('/user-board' + qs(query)), Object.values(query));
  const sl = useLoad(() => api.get('/sprints'), []);
  const sprints = sl.data?.sprints || [];
  const sprint = data?.sprint_id ? sprints.find(x => x.id === data.sprint_id) || null : null;
  const reqLoad = useLoad(() => api.get('/work-packages-requesters'), []);
  const teamsLoad = useLoad(() => api.get('/teams'), []);
  const boardPeople = useMemo(() => {
    const byId = new Map();
    for (const t of teamsLoad.data || []) for (const m of t.members) if (!byId.has(m.id)) byId.set(m.id, { id: m.id, name: m.name });
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [teamsLoad.data]);
  const range = { from: data?.from || from, to: data?.to || to || from };
  const pickSprint = (v) => { setSprintId(v || '0'); setFrom(''); setTo(''); };
  const presets = [['Today', today, ''], ['Yesterday', shift(-1), ''], ['This week', weekStart(), today], ['This month', monthStart(), today]];
  const saveCapacity = async (u, v) => {
    const h = v === '' ? null : Number(v);
    if (h === u.daily_hours) return;
    try { await api.put(`/user-board/capacity/${u.id}`, { daily_hours: h }); toast(`Daily capacity saved for ${u.name}`); reload(); } catch (e) { toast(e.message, 'error'); }
  };
  const single = range.from === range.to;
  const sp = data?.sprint;

  return (
    <div className="content wide kb">
      {/* same header as the Sprint Board: title, sprint bar with the switcher, then the filters */}
      <div className="kb-head">
        <div className="kb-titlebar">
          <h1>User Board</h1>
          <div className="kb-sprint" role="group" aria-label="Sprint">
            <SprintPicker sprints={sprints} value={data ? data.sprint_id : null} currentId={sl.data?.current_id} noneLabel="All sprints: people by dates"
              onChange={(id) => pickSprint(id ? String(id) : '0')} />
            {sprint ? (
              <span className="kb-sprint-info">
                {sprint.id === data?.default_sprint_id && <b>Active sprint</b>}
                <span>{sprintWhen(sprint)}</span>
                <span>{sprint.done}/{sprint.total} done</span>
                {sprint.goal && <span className="ellipsis" title={sprint.goal}>Goal: {sprint.goal}</span>}
              </span>
            ) : <span className="kb-sprint-info muted">All sprints: everything in the chosen dates.</span>}
            <span className="spacer" />
            <Link to="/time?tab=leave" className="btn sm" title="Who is away when"><Icon name="calendar" size={13} />Leave calendar</Link>
            <BoardSwitch current="user" />
          </div>
        </div>
        <div className="kb-filters ub-kbf" role="group" aria-label="User Board filters">
          <label className="kb-field"><span>Requestor</span>
            <select value={f.requester} onChange={(e) => setF({ requester: e.target.value })}>
              <option value="">All requestors</option>
              {(reqLoad.data || []).map(x => <option key={x.name} value={x.name}>{x.name}</option>)}
            </select>
          </label>
          <label className="kb-field"><span>Team Member</span>
            <select value={f.member} onChange={(e) => setF({ member: e.target.value })}>
              <option value="">All team members</option>
              <option value="me">Me</option>
              {boardPeople.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </label>
          <div className="kb-field"><span>Projects</span>
            <ProjectMultiSelect value={idList(f.project)} onChange={(ids) => setF({ project: ids.join(',') })} />
          </div>
          <label className="kb-field kb-narrow"><span>Type</span>
            <select value={f.type} onChange={(e) => setF({ type: e.target.value })}>
              <option value="">All types</option>
              {meta.types.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          <label className="kb-field kb-narrow"><span>Location</span>
            <select value={f.location} onChange={(e) => setF({ location: e.target.value })}>
              <option value="">All locations</option>
              {Object.entries(LOCATIONS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              <option value="none">Not set</option>
            </select>
          </label>
          {Object.values(f).some(Boolean) && <button className="btn sm ghost" onClick={() => setFAll({ requester: '', member: '', project: '', type: '', location: '' })}>Reset</button>}
          <span className="spacer" />
          <div className="kb-field ub-dates"><span>Dates {sprint ? '(within the sprint)' : ''}</span>
            <div className="row" style={{ gap: 6 }}>
              <input type="date" value={range.from || ''} max={range.to || undefined} onChange={(e) => { setFrom(e.target.value || today); setTo(range.to); }} aria-label="From" />
              <span className="soft">–</span>
              <input type="date" value={range.to || ''} min={range.from} onChange={(e) => { setFrom(range.from); setTo(e.target.value); }} aria-label="To" />
              <select value="" onChange={(e) => { const p = presets.find(x => x[0] === e.target.value); if (p) { setFrom(p[1]); setTo(p[2] || p[1]); } }} aria-label="Quick dates" className="ub-quick">
                <option value="">Quick…</option>
                {presets.map(([l]) => <option key={l} value={l}>{l}</option>)}
              </select>
            </div>
          </div>
        </div>
      </div>
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : data && <>
        <section className="panel">
          <div className="panel-head"><div className="actions" style={{ order: 2 }}><button type="button" className="btn sm" onClick={() => setWork({ user: null, filter: 'all' })}><Icon name="timer" size={14} />All work and hours</button></div><h3>People <span className="xs muted" style={{ fontWeight: 400 }}>{sp ? `SPR-${sp.id} · ` : ''}{single ? fmtDate(range.from, { year: true }) : `${fmtDate(range.from)} – ${fmtDate(range.to, { year: true })}`}{` · ${data.working_days} working day${data.working_days === 1 ? '' : 's'}`}</span></h3></div>
          {!data.users.length ? <Empty small>No task activity or hours in this time.</Empty> : (
            <div className="table-wrap">
              <table className="table ub-table">
                <thead><tr>
                  <th>User</th><th>Roles</th><th className="num">Tasks assigned</th><th className="num">Closed</th><th className="num">Pending</th>
                  <th className="num">Daily Capacity</th>
                  <th className="num" title="Leave in these dates from the Leave calendar (Time → Leave), in hours: days × daily capacity">Absent</th>
                  <th className="num" title={single ? 'Hours used on this day' : 'Average hours per working day in these dates (up to today)'}>Daily Utilization {single ? '' : <span className="xs muted">(avg)</span>}</th>
                  <th className="num" title={sp ? `${sp.days_to_date} of ${sp.days_total} working days so far × daily capacity` : 'Choose a sprint'}>Sprint Capacity</th>
                  <th className="num" title="Hours on the sprint's tasks during the sprint, against sprint capacity so far">Sprint Utilization</th>
                </tr></thead>
                <tbody>
                  {data.users.map(u => {
                    const pct = u.capacity ? Math.round((u.utilization / u.capacity) * 100) : 0;
                    return (
                      <tr key={u.id} className={`ub-row${work?.user === u.id ? ' selected' : ''}`} onClick={() => setWork({ user: u.id, filter: 'all' })} title={`Open ${u.name}'s work and hours`}>
                        <td><Person id={u.id} name={u.name} />{u.job_title && <div className="xs muted" style={{ paddingLeft: 29 }}>{u.job_title}</div>}</td>
                        <td className="small">{u.roles.length ? u.roles.join(', ') : <span className="muted">—</span>}</td>
                        <td className="num"><button type="button" className="ub-count" disabled={!u.assigned} onClick={(e) => { e.stopPropagation(); setWork({ user: u.id, filter: 'assigned' }); }} title={`Show ${u.name}'s assigned tasks`}>{u.assigned}</button></td>
                        <td className="num"><button type="button" className="ub-count" disabled={!u.closed} onClick={(e) => { e.stopPropagation(); setWork({ user: u.id, filter: 'closed' }); }} title={`Show ${u.name}'s closed tasks`}>{u.closed}</button></td>
                        <td className="num"><button type="button" className="ub-count" disabled={!u.pending} onClick={(e) => { e.stopPropagation(); setWork({ user: u.id, filter: 'pending' }); }} title={`Show ${u.name}'s pending tasks`}>{u.pending}</button></td>
                        <td className="num" onClick={(e) => data.can_edit_capacity && e.stopPropagation()}>
                          {data.can_edit_capacity
                            ? <input type="number" className="ub-cap" min="0" max="24" step="0.5" defaultValue={u.daily_hours ?? ''} key={`${u.id}-${u.daily_hours}`} placeholder={String(data.hours_per_day)}
                                aria-label={`Daily capacity for ${u.name} (hours)`} onBlur={(e) => saveCapacity(u, e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
                            : h2(u.capacity)}
                        </td>
                        <td className="num" onClick={(e) => e.stopPropagation()}>
                          {u.absent_days ? <Link to={`/time?tab=leave&month=${range.from.slice(0, 7)}`} className="ub-absent" title="Open the Leave calendar">{h2(u.absent_hours)}<div className="xs muted">{u.absent_days} day{u.absent_days === 1 ? '' : 's'} leave</div></Link> : <span className="muted">0 h</span>}
                        </td>
                        <td className="num">
                          <div className="ub-util"><span>{h2(u.utilization)}</span><span className={`xs ${pct > 100 ? 'danger-text' : 'muted'}`}>{pct}%</span></div>
                          <div className="ub-bar" aria-hidden="true"><span style={{ width: `${Math.min(100, pct)}%` }} className={pct > 100 ? 'over' : ''} /></div>
                          {!single && <div className="xs muted">{h2(u.hours)} over {u.working_days} working day{u.working_days === 1 ? '' : 's'}{u.leave_days ? ` · ${u.leave_days} on leave` : ''}</div>}{single && u.leave_days > 0 && <div className="xs muted">On leave{u.leave_days < 1 ? ' (half day)' : ''}</div>}
                        </td>
                        <td className="num">{sp ? <>{h2(u.sprint_capacity)}{sp.running && <div className="xs muted">of {h2(u.sprint_capacity_total)} · to date</div>}{u.sprint_leave_days > 0 && <div className="xs muted">less {u.sprint_leave_days} day{u.sprint_leave_days === 1 ? '' : 's'} leave</div>}</> : <span className="muted">—</span>}</td>
                        <td className="num">{sp ? (() => { const sPct = u.sprint_capacity ? Math.round((u.sprint_hours / u.sprint_capacity) * 100) : 0; return <>
                          <div className="ub-util"><span>{h2(u.sprint_hours)}</span><span className={`xs ${sPct > 100 ? 'danger-text' : 'muted'}`}>{sPct}%</span></div>
                          <div className="ub-bar" aria-hidden="true"><span style={{ width: `${Math.min(100, sPct)}%` }} className={sPct > 100 ? 'over' : ''} /></div>
                        </>; })() : <span className="muted">—</span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {work && <WorkModal data={data} work={work} setWork={setWork} onClose={() => setWork(null)} />}
      </>}
    </div>
  );
}
