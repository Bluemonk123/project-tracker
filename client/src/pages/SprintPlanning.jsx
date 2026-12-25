// Sprint Planning: every task in one place, by sprint: current, future and completed sprints, and the tasks
// not in any sprint yet ("unpicked"). Each sprint belongs to a project and, optionally, one of its versions.
// Pick tasks into a sprint by selecting them and adding, or by dragging them onto a sprint.
import { useTaskPanel, TaskOpenProvider, TaskLink } from '../components/TaskPanel.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, qs } from '../api.js';
import { useApp, useLoad } from '../context.jsx';
import Icon from '../components/Icon.jsx';
import { Loading, ErrorBox, Modal, Field, TypeLabel, Priority, Due, Person, Key, useAsync, confirmDialog, MoreMenu, Avatar } from '../components/ui.jsx';
import { LOCATIONS } from './WpDetail.jsx';
import { fmtDate, today, diffDays, fmtHours } from '../lib/format.js';
import UploadTasksModal from './UploadTasks.jsx';

export const SPRINT_STATE = { current: 'Current', planned: 'Future', ended: 'Completed' };
const STAGE_NAME = { new: 'New', design: 'Picked', develop: 'In-Progress', testing: 'Testing', closed: 'Close', rejected: 'Reject' };

// "18 Nov – 29 Nov · 9 days left"
export function sprintWhen(s) {
  const t = today();
  const dates = `${fmtDate(s.start_date)} – ${fmtDate(s.end_date)}`;
  if (s.state === 'planned') { const n = diffDays(s.start_date, t); return `${dates} · starts ${n === 1 ? 'tomorrow' : `in ${n} days`}`; }
  if (s.state === 'current') { const n = diffDays(s.end_date, t); return `${dates} · ${n === 0 ? 'last day' : `${n + 1} days left`}`; }
  return `${dates} · completed`;
}
export const sprintCode = (id) => (id ? `SPR-${id}` : '');
export const sprintOption = (s, withProject) => `${sprintCode(s.id)} · ${s.name}${withProject && s.project_identifier ? ` · ${s.project_identifier}` : ''}${s.version_name ? ` · ${s.version_name}` : ''} (${SPRINT_STATE[s.state]}, ${fmtDate(s.start_date)} – ${fmtDate(s.end_date)})`;

// Versions of a project, for the version pickers.
export function useVersions(projectId) {
  const { data } = useLoad(() => (projectId ? api.get(`/projects/${projectId}/versions`) : []), [projectId]);
  return Array.isArray(data) ? data : data?.versions || [];
}

// Search-and-select list of sprints, in order of their scheduled dates. value: a sprint id or null (no sprint).
export function SprintPicker({ sprints, value, onChange, currentId, noneLabel = 'No sprint: tasks by dates', withProject, noneLast = false, noNone = false, disabled = false }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const ref = useRef(null);
  const input = useRef(null);
  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    const close = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  const cur = sprints.find(s => s.id === value);
  const needle = q.trim().toLowerCase();
  // the current sprint first, then the other running ones (newest first), upcoming ones (soonest first), then completed (latest first)
  const rank = (s) => (s.id === currentId ? 0 : s.state === 'current' ? 1 : s.state === 'planned' ? 2 : 3);
  const list = sprints.filter(s => !needle || [sprintCode(s.id), String(s.id), s.name, s.version_name, s.project_name, s.project_identifier, s.goal, SPRINT_STATE[s.state]].some(v => String(v || '').toLowerCase().includes(needle)))
    .sort((a, b) => rank(a) - rank(b)
      || (a.state === 'planned' ? String(a.start_date).localeCompare(String(b.start_date))
        : a.state === 'ended' ? String(b.end_date).localeCompare(String(a.end_date)) || b.id - a.id
          : String(b.start_date).localeCompare(String(a.start_date)) || b.id - a.id));
  const GROUP = { current: 'Running', planned: 'Upcoming', ended: 'Completed' };
  const pick = (id) => { onChange(id); setOpen(false); setQ(''); };
  return (
    <div className="sprint-picker" ref={ref}>
      <button type="button" className="sprint-picker-btn" onClick={() => setOpen(o => !o)} aria-haspopup="listbox" aria-expanded={open} disabled={disabled}>
        {cur ? <><span className="sp-code">{sprintCode(cur.id)}</span><span className="ellipsis">{cur.name}{withProject && cur.project_identifier ? ` · ${cur.project_identifier}` : ''}</span><span className={`sp-state ${cur.state}`}>{cur.id === currentId ? 'Current' : SPRINT_STATE[cur.state]}</span></>
          : <span className="ellipsis muted">{noneLabel}</span>}
        <Icon name="chevronDown" size={15} />
      </button>
      {open && (
        <div className="sprint-picker-pop" role="listbox">
          <input ref={input} type="search" placeholder="Search by name or code (SPR-…)" value={q} onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); if (e.key === 'Enter') { e.preventDefault(); if (list[0]) pick(list[0].id); } }} />
          <div className="sprint-picker-list">
            {!needle && !noneLast && !noNone && <button type="button" role="option" aria-selected={!value} className={`sprint-opt${!value ? ' active' : ''}`} onClick={() => pick(null)}><span className="muted">{noneLabel}</span></button>}
 {list.map((s, i) => [
              (i === 0 || list[i - 1].state !== s.state) && <div key={`g-${s.state}`} className="sprint-picker-group">{GROUP[s.state] || SPRINT_STATE[s.state]}</div>,
              <button type="button" key={s.id} role="option" aria-selected={s.id === value} className={`sprint-opt${s.id === value ? ' active' : ''}`} onClick={() => pick(s.id)}>
                <span className="sprint-opt-main">
                  <span className="row" style={{ gap: 6, minWidth: 0 }}><span className="sp-code">{sprintCode(s.id)}</span><b className="ellipsis">{s.name}</b></span>
                  <span className={`sp-state ${s.state}`}>{s.id === currentId ? 'Current' : SPRINT_STATE[s.state]}</span>
                </span>
                <span className="xs muted ellipsis">{fmtDate(s.start_date)} – {fmtDate(s.end_date)}{withProject && s.project_name ? ` · ${s.project_name}` : ''}{s.version_name ? ` · ${s.version_name}` : ''} · {s.done}/{s.total} done</span>
              </button>,
            ])}
            {!list.length && <div className="xs muted" style={{ padding: 10 }}>No sprint matches.</div>}
            {noneLast && !noNone && <button type="button" role="option" aria-selected={!value} className={`sprint-opt sprint-opt-none${!value ? ' active' : ''}`} onClick={() => pick(null)}><span><b>{noneLabel}</b></span></button>}
          </div>
        </div>
      )}
    </div>
  );
}

// Pick several projects (checkbox list with search). value: array of project ids; empty = all projects.
export function ProjectMultiSelect({ value, onChange, allLabel = 'All projects', label = 'Projects' }) {
  const { projects } = useApp();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const close = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  const chosen = projects.filter(p => value.includes(p.id));
  const text = !chosen.length ? allLabel : chosen.length === 1 ? chosen[0].name : `${chosen.length} projects`;
  const needle = q.trim().toLowerCase();
  const list = projects.filter(p => !needle || p.name.toLowerCase().includes(needle) || String(p.identifier).toLowerCase().includes(needle));
  const toggle = (id) => onChange(value.includes(id) ? value.filter(x => x !== id) : [...value, id]);
  return (
    <div className="proj-multi" ref={ref}>
      <button type="button" className={`proj-multi-btn${chosen.length ? ' on' : ''}`} onClick={() => setOpen(o => !o)} aria-haspopup="listbox" aria-expanded={open} aria-label={label}
        title={chosen.map(p => p.name).join(', ') || allLabel}>
        <span className="ellipsis">{text}</span><Icon name="chevronDown" size={15} />
      </button>
      {open && (
        <div className={`proj-multi-pop${ref.current && ref.current.getBoundingClientRect().left + 300 > window.innerWidth ? ' flip' : ''}`} role="listbox" aria-multiselectable="true">
          {projects.length > 6 && <input type="search" placeholder="Search projects" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />}
          <div className="proj-multi-list">
            {list.map(p => (
              <label key={p.id} className="proj-multi-opt">
                <input type="checkbox" checked={value.includes(p.id)} onChange={() => toggle(p.id)} />
                <span className="proj-dot" style={{ background: p.color }} /><span className="ellipsis grow">{p.name}</span><span className="xs muted">{p.identifier}</span>
              </label>
            ))}
            {!list.length && <div className="xs muted" style={{ padding: 8 }}>No project matches.</div>}
          </div>
          <div className="proj-multi-foot">
            <button type="button" className="btn xs ghost" onClick={() => onChange([])} disabled={!value.length}>Clear</button>
            <button type="button" className="btn xs ghost" onClick={() => onChange(list.map(p => p.id))}>Select all</button>
            <span className="spacer" />
            <button type="button" className="btn xs primary" onClick={() => setOpen(false)}>Done</button>
          </div>
        </div>
      )}
    </div>
  );
}
// Pick several values from a list (checkbox list with search), styled like the project picker.
// options: [{ value, label, color? }]; value: array of values; empty = all.
export function MultiSelect({ options, value, onChange, allLabel, label, noun = 'selected' }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const close = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  const has = (v) => value.includes(v);
  const chosen = options.filter(o => has(o.value));
  const extra = value.filter(v => !options.some(o => o.value === v)); // chosen earlier, not in the list now
  const n = chosen.length + extra.length;
  const text = !n ? allLabel : n === 1 ? (chosen[0]?.label || extra[0]) : `${n} ${noun}`;
  const needle = q.trim().toLowerCase();
  const list = options.filter(o => !needle || String(o.label).toLowerCase().includes(needle));
  const toggle = (v) => onChange(has(v) ? value.filter(x => x !== v) : [...value, v]);
  return (
    <div className="proj-multi" ref={ref}>
      <button type="button" className={`proj-multi-btn${n ? ' on' : ''}`} onClick={() => setOpen(o => !o)} aria-haspopup="listbox" aria-expanded={open} aria-label={label}
        title={[...chosen.map(o => o.label), ...extra].join(', ') || allLabel}>
        <span className="ellipsis">{text}</span><Icon name="chevronDown" size={15} />
      </button>
      {open && (
        <div className={`proj-multi-pop${ref.current && ref.current.getBoundingClientRect().left + 300 > window.innerWidth ? ' flip' : ''}`} role="listbox" aria-multiselectable="true">
          {options.length > 6 && <input type="search" placeholder={`Search ${String(label).toLowerCase()}`} value={q} onChange={(e) => setQ(e.target.value)} autoFocus />}
          <div className="proj-multi-list">
            {list.map(o => (
              <label key={o.value} className="proj-multi-opt">
                <input type="checkbox" checked={has(o.value)} onChange={() => toggle(o.value)} />
                {o.color && <span className="proj-dot" style={{ background: o.color }} />}<span className="ellipsis grow">{o.label}</span>
              </label>
            ))}
            {!list.length && <div className="xs muted" style={{ padding: 8 }}>Nothing matches.</div>}
          </div>
          <div className="proj-multi-foot">
            <button type="button" className="btn xs ghost" onClick={() => onChange([])} disabled={!value.length}>Clear</button>
            <button type="button" className="btn xs ghost" onClick={() => onChange(list.map(o => o.value))}>Select all</button>
            <span className="spacer" />
            <button type="button" className="btn xs primary" onClick={() => setOpen(false)}>Done</button>
          </div>
        </div>
      )}
    </div>
  );
}
// several values in one URL parameter: comma separated (requestor names use |, as a name may hold a comma)
export const splitList = (v, sep = ',') => String(v || '').split(sep).filter(Boolean);
export const idList = (v) => String(v || '').split(',').map(Number).filter(Boolean);

// Start day / End day with Start now and End now, for a sprint that has not started (Sprint Planning and the Task Board).
export function SprintSchedule({ s, onChanged }) {
  const [busy, run] = useAsync();
  const save = async (body, msg) => { const r = await run(() => api.patch(`/sprints/${s.id}`, body), msg); if (r) onChanged?.(r); };
  const t = today();
  const endNow = async () => {
    const ok = await confirmDialog({ title: `End ${sprintCode(s.id)} ${s.name} now?`, danger: true, confirmLabel: 'Yes, end it today', cancelLabel: 'No, go back',
      message: `This sprint has not started yet. If you continue, it runs today only and ends tonight.` });
    if (ok) save({ end_now: true }, `${s.name} runs today only`);
  };
  return (
    <span className="sp-schedule">
      <label><span>Start day</span><input type="date" value={s.start_date} max={s.end_date} disabled={busy} onChange={(e) => e.target.value && save({ start_date: e.target.value }, 'Start day saved')} /></label>
      <label><span>End day</span><input type="date" value={s.end_date} min={s.start_date < t ? t : s.start_date} disabled={busy} onChange={(e) => e.target.value && save({ end_date: e.target.value }, 'End day saved')} /></label>
      <button type="button" className="btn sm" disabled={busy} onClick={() => save({ start_now: true }, `${s.name} started today`)} title="The sprint starts today"><Icon name="play" size={13} />Start now</button>
      <button type="button" className="btn sm danger solid sp-end-btn" disabled={busy} onClick={endNow} title="The sprint ends today (it starts today if it was later)"><Icon name="stop" size={13} />End now</button>
    </span>
  );
}

const TABS = [
  { key: 'none', label: 'Not in a sprint', q: { sprint_id: 'none' }, status: 'open' },
  { key: 'current', label: 'Current sprints', q: { sprint_state: 'current' }, status: 'all' },
  { key: 'planned', label: 'Future sprints', q: { sprint_state: 'planned' }, status: 'all' },
  { key: 'ended', label: 'Completed sprints', q: { sprint_state: 'ended' }, status: 'all' },
  { key: 'all', label: 'All tasks', q: {}, status: 'open' },
];
const FILTERS = ['q', 'project_id', 'type_id', 'assignee_id', 'priority_id', 'stage', 'status'];
const dragIds = (e) => { const p = e.dataTransfer.getData('text/plain'); return p.startsWith('tasks:') ? p.slice(6).split(',').map(Number).filter(Boolean) : []; };

// Teams view: each person's load in the chosen sprint (or the running sprints)
const hrs = (n) => `${Math.round(Number(n || 0) * 10) / 10} h`;
function TeamCapacity({ sprintId, projectIds, onTasks }) {
  const { data, error, loading } = useLoad(() => api.get('/sprints/capacity' + qs({ sprint_id: sprintId || undefined, project_id: projectIds.join(',') || undefined })), [sprintId, projectIds.join(',')]);
  if (error) return <ErrorBox error={error} />;
  if (loading && !data) return <Loading />;
  const label = data.sprints.length ? data.sprints.map(s => `${s.code} ${s.name}`).join(', ') : null;
  return (
    <section className="panel sp-team" aria-label="Team capacity">
      <div className="sp-team-head">
        {label ? <>
          <span><b>{sprintId ? label : `Running sprints: ${label}`}</b></span>
          <span className="muted small">{fmtDate(data.start, { year: true })} – {fmtDate(data.end, { year: true })} · {data.working_days} working day{data.working_days === 1 ? '' : 's'}{data.holidays ? ` (${data.holidays} holiday${data.holidays === 1 ? '' : 's'} excluded)` : ''} · {hrs(data.daily_hours)} a day · {hrs(data.sprint_hours)} per person</span>
        </> : <span className="muted">No sprint is running. Choose a sprint in the Sprint filter to see the team's load.</span>}
      </div>
      {data.rows.length ? (
        <div className="table-wrap">
          <table className="table sp-team-table">
            <thead><tr>
              <th>Member name</th><th>Roles</th><th>Projects</th>
              <th className="num" title="Tasks of the sprint assigned to this person">Tasks</th>
              <th className="num" title="Estimated hours of their tasks, per working day of the sprint">Occupancy</th>
              <th className="num" title="Sprint hours minus the estimated hours of their tasks">Available</th>
              <th className="num" title="Working hours a day (Time → Working calendar)">Daily hours</th>
              <th className="num" title="Working hours in the sprint: working days × daily hours (weekly off days and holidays excluded)">Sprint hours</th>
            </tr></thead>
            <tbody>
              {data.rows.map(r => (
                <tr key={r.id}>
                  <td><span className="row" style={{ gap: 8 }}><Avatar id={r.id} name={r.name} size="sm" />{r.name}</span></td>
                  <td className="small">{r.roles.length ? r.roles.join(', ') : <span className="muted">—</span>}</td>
                  <td className="small">{r.projects.length ? r.projects.map(p => p.name).join(', ') : <span className="muted">—</span>}</td>
                  <td className="num">{r.tasks ? <button type="button" className="link" onClick={() => onTasks(r.id)} title={`${r.open_tasks} open`}>{r.tasks}</button> : <span className="muted">0</span>}</td>
                  <td className="num"><span className={r.occupancy_pct > 100 ? 'danger-text' : ''}>{hrs(r.occupancy)}/day</span> <span className="xs muted">{r.occupancy_pct}%</span></td>
                  <td className={`num${r.available < 0 ? ' danger-text' : ''}`}>{hrs(r.available)}</td>
                  <td className="num">{hrs(r.daily_hours)}</td>
                  <td className="num">{hrs(r.sprint_hours)}{r.leave_days > 0 && <div className="xs muted">less {r.leave_days} d leave</div>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : label ? <div className="kb-empty" style={{ margin: 14 }}>Nobody is a member of this sprint's projects yet.</div> : null}
    </section>
  );
}

// User estimates, under every current and future sprint on the Task Board: the product team (Teams page) with their
// tasks in this sprint. Capacity = working days of the sprint (Time → Working calendar: weekly off days and holidays
// left out) less the person's leave × their daily hours; the bar fills with the estimated hours of their tasks.
function UserEstimates({ s, tasks }) {
  const [open, setOpen] = useState(false);
  const [person, setPerson] = useState(null); // whose tasks are listed
  const stamp = tasks.map(t => `${t.id}:${t.assignee_id}:${t.estimated_hours}`).join() + s.start_date + s.end_date + s.project_ids.join();
  const { data, error } = useLoad(() => (open ? api.get('/sprints/capacity' + qs({ sprint_id: s.id })) : null), [open, open && stamp]);
  const team = (data?.rows || []).filter(r => r.in_team).sort((a, b) => b.occupancy_pct - a.occupancy_pct || b.tasks - a.tasks);
  const inTeam = new Set(team.map(r => r.id));
  const other = data ? tasks.filter(t => !inTeam.has(t.assignee_id)) : [];
  const unassigned = other.filter(t => !t.assignee_id);
  const outside = other.filter(t => t.assignee_id);
  const sum = (list, k) => list.reduce((n, x) => n + (Number(x[k]) || 0), 0);
  const est = sum(team, 'estimated_hours'); const total = sum(team, 'sprint_hours');
  const noEst = tasks.filter(t => !(t.estimated_hours > 0)).length;
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  return (
    <div className="sp-ue">
      <button type="button" className="sp-ue-toggle" onClick={() => setOpen(o => !o)} aria-expanded={open}>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={14} />User estimates
      </button>
      {open && error && <ErrorBox error={error} />}
      {open && !data && !error && <Loading />}
      {open && data && (
        <>
          <div className="sp-ue-sum">
            <div><b>{hrs(total)}</b><span>Total hours</span></div>
            <div><b>{hrs(est)}</b><span>Estimated</span></div>
            <div><b className={total < est ? 'danger-text' : ''}>{hrs(total - est)}</b><span>{total < est ? 'Over' : 'Free'}</span></div>
          </div>
          <p className="xs muted sp-ue-note">{plural(data.working_days, 'working day')} × {hrs(data.daily_hours)} = {hrs(data.sprint_hours)} per person{data.holidays ? `, ${plural(data.holidays, 'holiday')} left out` : ''}</p>
          <ul className="sp-ue-list">
            {team.map(r => {
              const mine = tasks.filter(t => t.assignee_id === r.id);
              const show = person === r.id;
              const over = r.estimated_hours > r.sprint_hours;
              return (
                <li key={r.id}>
                  <button type="button" className="sp-ue-row" onClick={() => setPerson(show ? null : r.id)} aria-expanded={show} disabled={!mine.length}
                    title={over ? `${hrs(-r.available)} more than their sprint hours` : `${hrs(r.available)} free`}>
                    <Avatar id={r.id} name={r.name} size="sm" />
                    <span className="sp-ue-main">
                      <span className="sp-ue-line"><span className="ellipsis">{r.name}</span><span className="xs muted">{plural(mine.length, 'task')}</span></span>
                      <span className="sp-ue-bar" aria-hidden="true"><span className={over ? 'over' : r.occupancy_pct >= 85 ? 'full' : ''} style={{ width: `${Math.min(100, r.estimated_hours > 0 && !r.sprint_hours ? 100 : r.occupancy_pct)}%` }} /></span>
                      <span className="sp-ue-line xs"><span className={over ? 'danger-text' : 'muted'}>{hrs(r.estimated_hours)} of {hrs(r.sprint_hours)}{r.leave_days > 0 ? ` (${r.leave_days} d leave)` : ''}</span><b className={over ? 'danger-text' : ''}>{r.sprint_hours ? `${r.occupancy_pct}%` : '—'}</b></span>
                    </span>
                  </button>
                  {show && <TaskLines tasks={mine} />}
                </li>
              );
            })}
          </ul>
          {!team.length && <p className="xs muted sp-ue-note">Nobody from a product team is in this sprint's projects yet. Add people on the Teams page and to the project.</p>}
          {[['none', 'Unassigned', unassigned], ['outside', 'Not in a product team', outside]].map(([k, label, list]) => list.length > 0 && (
            <div key={k} className="sp-ue-other">
              <button type="button" className="link xs" onClick={() => setPerson(person === k ? null : k)} aria-expanded={person === k}>{label}: {plural(list.length, 'task')}, {hrs(sum(list, 'estimated_hours'))}</button>
              {person === k && <TaskLines tasks={list} who={k === 'outside'} />}
            </div>
          ))}
          {noEst > 0 && <p className="xs sp-ue-note sp-ue-warn">{plural(noEst, 'task')} without an estimate {noEst === 1 ? 'is' : 'are'} not counted in the hours.</p>}
        </>
      )}
    </div>
  );
}
function TaskLines({ tasks, who }) {
  return (
    <ul className="sp-tasks sp-ue-tasks">
      {tasks.map(t => (
        <li key={t.id} className={t.is_closed ? 'done' : ''}>
          <Key k={t.key} color={t.project_color} />
          <TaskLink id={t.id} className="ellipsis grow" title={t.subject}>{t.subject}</TaskLink>
          {who && <span className="xs muted ellipsis">{t.assignee_name}</span>}
          <span className={`sp-stage${t.estimated_hours > 0 ? '' : ' sp-ue-warn'}`}>{t.estimated_hours > 0 ? hrs(t.estimated_hours) : 'No estimate'}</span>
        </li>
      ))}
    </ul>
  );
}

export default function SprintPlanning() {
  const { meta, projects, activeUsers, me, can } = useApp();
  const [sp, setSp] = useSearchParams();
  const [selected, setSelected] = useState([]);
  const [modal, setModal] = useState(null); // { sprint?, taskIds? } | { end: sprint }
  const [over, setOver] = useState(null);
  const [showEnded, setShowEnded] = useState(false);
  // accordion: one sprint open at a time (null = all closed); undefined until chosen = the first sprint
  const [openId, setOpenId] = useState(undefined);
  const [limit, setLimit] = useState(500);
  const [busy, run] = useAsync();

  // ?sprint=<id>: only that sprint's tasks (e.g. from the Sprints column in All tasks)
  const sprintFilter = /^\d+$/.test(sp.get('sprint') || '') ? Number(sp.get('sprint')) : null;
  const view = sp.get('view') === 'teams' ? 'teams' : 'tasks'; // Tasks (the lists) or Teams (each person's load)
  const tab = sprintFilter ? { key: 'sprint', q: { sprint_id: sprintFilter }, status: 'all' } : TABS.find(t => t.key === sp.get('tab')) || TABS[0];
  const f = Object.fromEntries(FILTERS.map(k => [k, sp.get(k) || undefined]));
  // choosing a stage shows its tasks whatever their status (Closed, Rejected), unless a status is chosen too
  const status = f.status || (f.stage ? 'all' : tab.status);
  const base = { ...f, version_id: idList(f.project_id).length === 1 ? f.version_id : undefined, status, sort: sp.get('sort') || 'priority:desc,id:asc' };
  const query = { ...base, ...tab.q, limit };
  const up = useLoad(() => api.get('/work-packages' + qs(query)), [JSON.stringify(query)]);
  // how many tasks each tab has with the same filters
  const counts = useLoad(() => (sprintFilter ? null : Promise.all(TABS.map(t => api.get('/work-packages' + qs({ ...base, status: f.status || (f.stage ? 'all' : t.status), ...t.q, limit: 1 })).then(r => r.total)))), [JSON.stringify(base), sprintFilter]);
  const sl = useLoad(() => api.get('/sprints' + qs({ project_id: f.project_id, version_id: idList(f.project_id).length === 1 ? f.version_id : undefined })), [f.project_id, f.version_id]);
  const projectIds = idList(f.project_id);
  const oneProject = projectIds.length === 1 ? projectIds[0] : null; // versions belong to one project
  const versions = useVersions(oneProject);
  const sprints = sl.data?.sprints || [];
  const live = sprints.filter(s => s.state !== 'ended').sort((a, b) => b.start_date.localeCompare(a.start_date) || b.id - a.id); // most recent first
  const ended = sprints.filter(s => s.state === 'ended').reverse();
  const focus = sprints.find(s => s.id === sprintFilter) || null;
  useEffect(() => { if (focus?.state === 'ended') setShowEnded(true); }, [focus?.id, focus?.state]);
  useEffect(() => { if (focus) setTimeout(() => document.getElementById(`sprint-${focus.id}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 150); }, [focus?.id]);
  const shownIds = [...live, ...(showEnded ? ended : [])].map(s => s.id);
  // every sprint starts collapsed; the filtered sprint (or the one clicked) opens
  const openSprint = openId !== undefined ? openId : (focus?.id ?? null);
  useEffect(() => { if (focus) setOpenId(focus.id); }, [focus?.id]);
  const toggle = (id) => setOpenId(openSprint === id ? null : id);
  // keep the sprints column within the visible part of the window (it sticks below the top bar)
  const asideRef = useRef(null);
  useEffect(() => {
    const fit = () => {
      const el = asideRef.current;
      if (!el) return;
      if (window.innerWidth <= 1100) { el.style.maxHeight = ''; return; }
      const top = Math.max(68, el.getBoundingClientRect().top);
      el.style.maxHeight = `${Math.max(320, window.innerHeight - top - 12)}px`;
    };
    fit();
    window.addEventListener('scroll', fit, { passive: true });
    window.addEventListener('resize', fit);
    return () => { window.removeEventListener('scroll', fit); window.removeEventListener('resize', fit); };
  }, []);
  const st = useLoad(() => (shownIds.length ? api.get('/work-packages' + qs({ sprint_id: shownIds.join(','), status: 'all', sort: 'status:asc,id:asc', limit: 2000 })) : { rows: [] }), [shownIds.join(',')]);
  const bySprint = useMemo(() => {
    const m = new Map();
    for (const r of st.data?.rows || []) { if (!m.has(r.sprint_id)) m.set(r.sprint_id, []); m.get(r.sprint_id).push(r); }
    return m;
  }, [st.data]);

  const rows = up.data?.rows || [];
  const reloadAll = () => { up.reload(); sl.reload(); st.reload(); counts.reload(); setSelected([]); };
  const taskPanel = useTaskPanel(() => { up.reload(); sl.reload(); st.reload(); counts.reload(); });
  const setParams = (changes) => {
    const n = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(changes)) { if (!v) n.delete(k); else n.set(k, v); }
    setSp(n, { replace: true }); setSelected([]);
  };
  const setParam = (k, v) => setParams(k === 'project_id' ? { project_id: v, ...(idList(v).length === 1 && idList(v)[0] === oneProject ? {} : { version_id: '' }) } : { [k]: v });
  const filtered = FILTERS.some(k => sp.get(k)) || !!sprintFilter;
  const exportUrl = '/api/work-packages/export.csv' + qs({ ...base, ...tab.q, sort: undefined, file: tab.key === 'none' ? 'upcoming' : undefined });

  // the selected tasks' project, when they are all in one (sprints of that project are offered)
  const selProjects = [...new Set(rows.filter(r => selected.includes(r.id)).map(r => r.project_id))];
  // every running / upcoming sprint you can add to; a task's project joins the sprint when the task goes in
  // (a sprint tied to a version takes only that version's project)
  const addable = sprints.filter(s => s.can_add && (!s.version_id || selProjects.every(pid => s.project_ids.includes(pid))));

  const move = async (ids, sprint) => {
    if (!ids.length) return;
    const name = sprint ? sprint.name : 'Not in a sprint';
    const r = await run(() => api.patch('/work-packages-bulk', { ids, changes: { sprint_id: sprint ? sprint.id : null } }), `${ids.length} task${ids.length > 1 ? 's' : ''} moved to ${name}`);
    if (r) reloadAll();
  };
  const remove = async (s) => {
    if (!window.confirm(`Delete ${s.name}? Its ${s.total} task(s) go back to "Not in a sprint".`)) return;
    if (await run(() => api.del(`/sprints/${s.id}`), `${s.name} deleted`)) reloadAll();
  };
  const allSel = rows.length > 0 && selected.length === rows.length;
  const dropProps = (key, onIds) => ({
    onDragOver: (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (over !== key) setOver(key); },
    onDragLeave: (e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(o => (o === key ? null : o)); },
    onDrop: (e) => { e.preventDefault(); setOver(null); onIds(dragIds(e)); },
  });
  const dragStart = (e, id) => {
    const ids = selected.includes(id) ? selected : [id];
    e.dataTransfer.setData('text/plain', `tasks:${ids.join(',')}`);
    e.dataTransfer.effectAllowed = 'move';
  };
  const sprintGroups = [['current', live.filter(s => s.state === 'current')], ['planned', live.filter(s => s.state === 'planned')]];

  return (
    <TaskOpenProvider value={taskPanel.open}>
    <div className="content wide sp-page">
      <div className="page-head row wrap" style={{ marginBottom: 12 }}>
        <div className="sp-head-title">
          <h1 style={{ margin: 0 }}>Task Board</h1>
          <p className="small muted" style={{ margin: '4px 0 0' }}>All tasks by sprint. Pick tasks into a sprint: select them and add, or drag them onto a sprint.</p>
        </div>
        <div className="sp-head-actions">
        <div className="subtabs" role="tablist" aria-label="View">
          <button type="button" role="tab" aria-selected={view !== 'teams'} className={view !== 'teams' ? 'active' : ''} onClick={() => setParams({ view: '' })}>Tasks</button>
          <button type="button" role="tab" aria-selected={view === 'teams'} className={view === 'teams' ? 'active' : ''} onClick={() => setParams({ view: 'teams' })}>Teams</button>
        </div>
        {me?.canUploadTasks !== false && <button type="button" className="btn sm" onClick={() => setModal({ upload: true })} title="Upload tasks (CSV or Excel)" aria-label="Upload tasks"><Icon name="upload" /></button>}
        <a className="btn sm" href={exportUrl} title={filtered ? 'Export CSV: the tasks in this list that match the filters' : 'Export CSV: the tasks in this list'} aria-label="Export CSV"><Icon name="download" /></a>
        <Link className="btn sm" to="/work-packages" title="Every task, in one list"><Icon name="list" />All Tasks</Link>
        {can('wp.delete') && <Link className="btn sm" to="/trash" title="Trash: deleted tasks, kept for 30 days" aria-label="Trash"><Icon name="trash" /></Link>}
        {sl.data?.can_create && <button type="button" className="btn primary" onClick={() => setModal({ taskIds: selected })}><Icon name="plus" />New sprint{selected.length ? ` with ${selected.length} task${selected.length > 1 ? 's' : ''}` : ''}</button>}
        </div>
      </div>

      <div className="filterbar sp-filters" role="group" aria-label="Filters">
        {view !== 'teams' && <>
        <input className="sp-find" type="search" placeholder="Subject or ID" defaultValue={f.q || ''} aria-label="Find" key={f.q || ''}
          onKeyDown={(e) => { if (e.key === 'Enter') setParam('q', e.target.value.trim()); }}
          onBlur={(e) => { if ((e.target.value.trim() || undefined) !== f.q) setParam('q', e.target.value.trim()); }} />
        </>}
        <ProjectMultiSelect value={projectIds} onChange={(ids) => setParam('project_id', ids.join(','))} />
        <SprintPicker sprints={sprints} value={sprintFilter} currentId={sl.data?.current_id} noneLabel="Any sprint" withProject={projectIds.length !== 1}
          onChange={(id) => setParams({ sprint: id ? String(id) : '', tab: '' })} />
        {view !== 'teams' && <>
        <select value={f.type_id || ''} onChange={(e) => setParam('type_id', e.target.value)} aria-label="Type">
          <option value="">Type</option>{meta.types.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <select value={f.assignee_id || ''} onChange={(e) => setParam('assignee_id', e.target.value)} aria-label="Assignee">
          <option value="">Person</option><option value="me">Me</option><option value="none">Unassigned</option>
          {activeUsers.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
        <select value={f.priority_id || ''} onChange={(e) => setParam('priority_id', e.target.value)} aria-label="Priority">
          <option value="">Priority</option>{[...meta.priorities].reverse().map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <select value={f.stage || ''} onChange={(e) => setParam('stage', e.target.value)} aria-label="Stage">
          <option value="">Stage</option>
          {Object.entries(STAGE_NAME).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <select value={status} onChange={(e) => setParam('status', e.target.value === (f.stage ? 'all' : tab.status) ? '' : e.target.value)} aria-label="Status">
          <option value="open">Open</option><option value="closed">Closed</option><option value="all">Any status</option>
        </select>
        </>}
        {filtered && <button type="button" className="btn sm ghost" onClick={() => { setSp(sp.get('tab') ? { tab: sp.get('tab') } : {}, { replace: true }); setSelected([]); }}>Reset</button>}
      </div>
      <ErrorBox error={up.error || sl.error} />

      {view === 'teams' ? (
        <TeamCapacity sprintId={sprintFilter} projectIds={projectIds}
          onTasks={(uid) => setParams({ view: '', assignee_id: String(uid), tab: sprintFilter ? '' : 'current' })} />
      ) : (
      <div className="sp-layout">
        {/* ---------- tasks: not in a sprint / current / future / completed / all ---------- */}
        <section className={`panel sp-upcoming${over === 'upcoming' ? ' drop' : ''}`} aria-label="Tasks"
          {...dropProps('upcoming', (ids) => { const inSprint = ids.filter(id => !rows.some(r => r.id === id && !r.sprint_id)); if (tab.key === 'none') move(inSprint, null); })}>
          {sprintFilter ? (
            <div className="sp-filter-head">
              <Icon name="flag" size={15} />
              <span>Tasks in <span className="sp-code">{sprintCode(sprintFilter)}</span> <b>{focus?.name || ''}</b></span>
              {focus && <span className={`sp-state ${focus.state}`}>{SPRINT_STATE[focus.state]}</span>}
              <span className="spacer" />
              <button type="button" className="btn sm ghost" onClick={() => setParams({ sprint: '' })}><Icon name="x" size={13} />Show all tasks</button>
            </div>
          ) : (
          <div className="sp-tabs" role="tablist" aria-label="Which tasks">
            {TABS.map((t, i) => (
              <button type="button" key={t.key} role="tab" aria-selected={tab.key === t.key} className={tab.key === t.key ? 'active' : ''}
                onClick={() => { setParams({ tab: t.key === 'none' ? '' : t.key, status: '', sprint: '' }); setLimit(500); }}>
                {t.label}<span className="kb-count">{counts.data ? counts.data[i] : '…'}</span>
              </button>
            ))}
          </div>
          )}
          {selected.length > 0 && (
            <div className="bulkbar">
              <b className="small">{selected.length} selected</b>
              {/* same picker as the Sprint filter; completed sprints are left out */}
              <div className="bulk-sprint">
                <SprintPicker sprints={addable.filter(s => s.state !== 'ended')} value={null} currentId={sl.data?.current_id} noNone disabled={busy || !addable.some(s => s.state !== 'ended')}
                  noneLabel={addable.some(s => s.state !== 'ended') ? 'Add to sprint…' : 'No sprint open for planning'} withProject={projectIds.length !== 1}
                  onChange={(id) => { const sp = sprints.find(x => x.id === id); if (sp) move(selected, sp); }} />
              </div>
              {rows.some(r => selected.includes(r.id) && r.sprint_id) && <button type="button" className="btn sm" onClick={() => move(selected, null)}>Take out of sprint</button>}
              {sl.data?.can_create && <button type="button" className="btn sm" onClick={() => setModal({ taskIds: selected })}><Icon name="plus" />Create New Sprint</button>}
              <button type="button" className="btn sm ghost" onClick={() => setSelected([])}>Clear</button>
            </div>
          )}
          <div className="table-wrap">
            <table className="table sp-table">
              <thead>
                <tr>
                  <th style={{ width: 34 }}><input type="checkbox" checked={allSel} aria-label="Select all" onChange={() => setSelected(allSel ? [] : rows.map(r => r.id))} /></th>
                  <th>ID</th><th>Type</th><th>Subject</th><th>Stage</th><th>Sprint</th><th className="hide-sm">Requestor</th><th>Assignee</th>
                  <th className="hide-sm">Priority</th><th className="hide-sm sp-opt">Version</th><th className="hide-sm sp-opt">Location</th>{meta?.due_dates !== false && <th className="hide-sm sp-opt">Due</th>}
                </tr>
              </thead>
              <tbody>
                {up.loading && !up.data && <tr><td colSpan={12}><Loading /></td></tr>}
                {rows.map(r => (
                  <tr key={r.id} className={selected.includes(r.id) ? 'selected' : ''} draggable onDragStart={(e) => dragStart(e, r.id)}
                    title="Drag onto a sprint (selected tasks move together)">
                    <td><input type="checkbox" checked={selected.includes(r.id)} aria-label={`Select ${r.key}`}
                      onChange={() => setSelected(s => (s.includes(r.id) ? s.filter(x => x !== r.id) : [...s, r.id]))} /></td>
                    <td><Key k={r.key} color={r.project_color} /></td>
                    <td><TypeLabel name={r.type_name} color={r.type_color} /></td>
                    <td className="subject">
                      <TaskLink id={r.id} className="ellipsis" style={{ color: 'var(--ink)' }} title={r.subject}>{r.subject}</TaskLink>
                      <div className="xs muted ellipsis">{!r.sprint_id && r.from_sprint_id ? <span className="sp-from" title={`Came back from ${(sprints.find(x => x.id === r.from_sprint_id)?.name) || sprintCode(r.from_sprint_id)}`}>from {sprintCode(r.from_sprint_id)}</span> : null}{r.project_name}{r.module ? <> · <span className="wl-module">{r.module}</span></> : null}</div>
                    </td>
                    <td>{r.sprint_id
                      ? <span className="sp-stage-pill" style={{ '--sc': r.status_color }} title={r.status_name}>{STAGE_NAME[r.board_column] || r.status_name}</span>
                      : <span className="sp-unpicked" title={`On the Sprint Board: ${STAGE_NAME[r.board_column] || r.status_name}`}>Unpicked task</span>}</td>
                    <td>{r.sprint_id ? <span className="sp-sprint-tag ellipsis" title={`${sprintCode(r.sprint_id)} · ${r.sprint_name}`}><span className="sp-code">{sprintCode(r.sprint_id)}</span> <span className="sp-sprint-label">{r.sprint_name}</span></span> : <span className="sp-unpicked soft">Unpicked</span>}</td>
                    <td className="hide-sm sp-requestor ellipsis" title={r.requested_by || undefined}>{r.requested_by || <span className="muted">—</span>}</td>
                    <td><Person id={r.assignee_id} name={r.assignee_name} /></td>
                    <td className="hide-sm"><Priority name={r.priority_name} color={r.priority_color} position={r.priority_position} /></td>
                    <td className="hide-sm sp-opt small soft ellipsis" style={{ maxWidth: 120 }}>{r.version_name || '—'}</td>
                    <td className="hide-sm sp-opt small soft">{LOCATIONS[r.location] || '—'}</td>
                    {meta?.due_dates !== false && <td className="hide-sm sp-opt"><Due date={r.due_date} closed={r.is_closed} /></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {up.data && !rows.length && <div className="kb-empty" style={{ margin: 14 }}>{filtered ? 'No tasks match the filters.' : tab.key === 'none' ? 'Every open task is in a sprint.' : 'No tasks here.'}</div>}
          {up.data && rows.length > 0 && (
            <div className="row between small muted" style={{ padding: '10px 14px', borderTop: '1px solid var(--line-2)' }}>
              <span>Showing {rows.length} of {up.data.total}, {fmtHours(rows.reduce((t, r) => t + (r.estimated_hours || 0), 0))} estimated</span>
              {up.data.total > rows.length && <button type="button" className="btn sm" onClick={() => setLimit(l => l + 500)}>Show more</button>}
            </div>
          )}
        </section>

        {/* ---------- sprints, in order of their dates ---------- */}
        <aside className="sp-sprints" aria-label="Sprints" ref={asideRef}>
          {sl.loading && !sl.data && <Loading />}
          {sl.data && !sprints.length && (
            <div className="panel sp-none">
              <Icon name="flag" size={22} />
              <p><b>No sprints {projectIds.length ? `for ${projectIds.length > 1 ? 'these projects' : 'this project'}` : 'yet'}.</b><br />Select tasks and choose <b>New sprint</b>, or create an empty one and drag tasks onto it.</p>
            </div>
          )}
          {sprintGroups.map(([state, list]) => list.length > 0 && (
            <div key={state} className="sp-group">
              <h3 className="sp-group-title">{SPRINT_STATE[state]} sprint{list.length > 1 ? 's' : ''} <span className="kb-count">{list.length}</span></h3>
              {list.map(s => (
                <SprintGroup key={s.id} s={s} open={openSprint === s.id} onToggle={() => toggle(s.id)} focused={s.id === sprintFilter} tasks={bySprint.get(s.id) || []} over={over === `s${s.id}`} isAdmin={sl.data.is_admin} withProject={projectIds.length !== 1}
                  dropProps={dropProps(`s${s.id}`, (ids) => (s.can_add ? move(ids.filter(id => !(bySprint.get(s.id) || []).some(t => t.id === id)), s) : run(async () => { throw new Error(`${s.name} has ended, so only an administrator can add tasks to it.`); })))}
                  onDragTask={dragStart} onRemove={(t) => move([t.id], null)} onEnd={() => setModal({ end: s })}
                  onEdit={() => setModal({ sprint: s })} onDelete={() => remove(s)} onChanged={reloadAll} />
              ))}
            </div>
          ))}
          {ended.length > 0 && (
            <button type="button" className="btn sm ghost sp-ended-toggle" onClick={() => setShowEnded(v => !v)} aria-expanded={showEnded}>
              <Icon name={showEnded ? 'chevronDown' : 'chevronRight'} />Completed sprints ({ended.length})
            </button>
          )}
          {showEnded && ended.map(s => (
            <SprintGroup key={s.id} s={s} open={openSprint === s.id} onToggle={() => toggle(s.id)} focused={s.id === sprintFilter} tasks={bySprint.get(s.id) || []} over={over === `s${s.id}`} isAdmin={sl.data.is_admin} withProject={projectIds.length !== 1}
              dropProps={s.can_add ? dropProps(`s${s.id}`, (ids) => move(ids, s)) : {}}
              onDragTask={dragStart} onRemove={(t) => move([t.id], null)} onEnd={() => setModal({ end: s })} onEdit={() => setModal({ sprint: s })} onDelete={() => remove(s)} onChanged={reloadAll} />
          ))}
        </aside>
      </div>
      )}

      {modal?.upload && <UploadTasksModal defaultProject={oneProject} onClose={() => setModal(null)}
        onDone={() => { reloadAll(); if (sprintFilter || tab.key !== 'none') setParams({ sprint: '', tab: '' }); }} />}
      {modal && !modal.end && !modal.upload && (
        <SprintModal sprint={modal.sprint} taskIds={modal.taskIds || []}
          defaultProjects={modal.sprint ? modal.sprint.project_ids : selProjects.length ? selProjects : projectIds}
          defaultVersion={oneProject && f.version_id && f.version_id !== 'none' ? Number(f.version_id) : ''}
          onClose={() => setModal(null)} onSaved={() => { setModal(null); reloadAll(); }} />
      )}
      {modal?.end && <EndModal s={modal.end} open={modal.end.open_count ?? (bySprint.get(modal.end.id) || []).filter(t => !t.is_closed).length} others={live}
        onClose={() => setModal(null)} onDone={() => { setModal(null); reloadAll(); }} />}
      {taskPanel.panel}
    </div>
    </TaskOpenProvider>
  );
}

function SprintGroup({ s, open, onToggle, focused, tasks, over, isAdmin, withProject, dropProps, onDragTask, onRemove, onEnd, onEdit, onDelete, onChanged }) {
  const canMoveOut = isAdmin || s.state !== 'ended'; // anyone can move tasks of current and future sprints
  const est = tasks.reduce((t, r) => t + (r.estimated_hours || 0), 0);
  const exportUrl = '/api/work-packages/export.csv' + qs({ sprint_id: s.id, status: 'all' });
  return (
    <section id={`sprint-${s.id}`} className={`panel sp-sprint ${s.state}${open ? ' open' : ''}${over ? ' drop' : ''}${focused ? ' focused' : ''}`} aria-label={s.name} {...dropProps}>
      <div className="sp-sprint-head">
        <button type="button" className="sp-sprint-toggle" onClick={onToggle} aria-expanded={open}>
          <Icon name={open ? 'chevronDown' : 'chevronRight'} size={16} />
          <span className="sp-code">{sprintCode(s.id)}</span>
          <span className="sp-sprint-name">{s.name}</span>
          <span className={`sp-state ${s.state}`}>{SPRINT_STATE[s.state]}</span>
        </button>
        <span className="spacer" />
        {s.state === 'current' && onEnd && s.can_end && <button type="button" className="btn xs danger solid sp-end-btn" onClick={onEnd} title="End the sprint today"><Icon name="stop" size={13} />End now</button>}
        {s.state === 'ended' && onEnd && s.can_end && s.open_count > 0 && <button type="button" className="btn xs" onClick={onEnd} title="This sprint ended with unfinished tasks: move them to another sprint"><Icon name="chevronRight" size={13} />Move {s.open_count} unfinished</button>}
        <MoreMenu label={`More for ${s.name}`}>
          <a className="menu-item" href={exportUrl}><Icon name="download" size={15} />Export tasks</a>
          {s.can_manage && <button type="button" className="menu-item" onClick={onEdit}><Icon name="edit" size={15} />Edit sprint</button>}
          {s.can_manage && <button type="button" className="menu-item danger" onClick={onDelete}><Icon name="trash" size={15} />Delete sprint</button>}
        </MoreMenu>
      </div>
      <div className="sp-sprint-meta xs muted">
        <span>{s.done}/{s.total} done · {fmtHours(est)} est. · {sprintWhen(s)}</span>
      </div>
      {open && s.state === 'planned' && s.can_manage && <div className="sp-sched-row"><SprintSchedule s={s} onChanged={onChanged} /></div>}
      {open && s.goal && <div className="sp-goal small">{s.goal}</div>}
      {s.total > 0 && <div className="sp-progress" aria-hidden="true"><span style={{ width: `${Math.round((s.done / s.total) * 100)}%` }} /></div>}
      {open && (
        <ul className="sp-tasks">
          {tasks.map(t => (
            <li key={t.id} draggable={canMoveOut} onDragStart={(e) => onDragTask(e, t.id)} className={t.is_closed ? 'done' : ''}>
              <Key k={t.key} color={t.project_color} />
              <TaskLink id={t.id} className="ellipsis grow" title={t.subject}>{t.subject}</TaskLink>
              <span className="sp-stage" title={t.status_name}>{STAGE_NAME[t.board_column] || t.status_name}</span>
              {canMoveOut && <button type="button" className="btn icon xs ghost" onClick={() => onRemove(t)} title="Take out of the sprint" aria-label={`Take ${t.key} out of ${s.name}`}><Icon name="x" size={14} /></button>}
            </li>
          ))}
          {!tasks.length && <li className="sp-drop-hint">{s.can_add ? 'Drag tasks here' : 'No tasks'}</li>}
        </ul>
      )}
      {s.state !== 'ended' && <UserEstimates s={s} tasks={tasks} />}
    </section>
  );
}

function SprintModal({ sprint, taskIds, defaultProjects, defaultVersion, onClose, onSaved }) {
  const t = today();
  const [v, setV] = useState({ name: sprint?.name || '', goal: sprint?.goal || '', start_date: sprint?.start_date || t, end_date: sprint?.end_date || '',
    project_ids: defaultProjects || [], version_id: sprint ? sprint.version_id || '' : defaultVersion || '' });
  const single = v.project_ids.length === 1 ? v.project_ids[0] : null;
  const versions = useVersions(single);
  const [busy, run] = useAsync();
  const set = (k) => (e) => setV(x => ({ ...x, [k]: e.target.value }));
  const removed = sprint ? sprint.project_ids.filter(id => !v.project_ids.includes(id)) : [];
  const save = async () => {
    const body = { ...v, name: v.name.trim(), version_id: single ? v.version_id || null : null };
    const r = await run(() => (sprint ? api.patch(`/sprints/${sprint.id}`, body) : api.post('/sprints', { ...body, task_ids: taskIds })), sprint ? 'Sprint saved' : 'Sprint created');
    if (r) onSaved(r);
  };
  const days = v.start_date && v.end_date && v.end_date >= v.start_date ? diffDays(v.end_date, v.start_date) + 1 : null;
  return (
    <Modal title={sprint ? `Edit ${sprintCode(sprint.id)} · ${sprint.name}` : 'New sprint'} onClose={onClose} onSubmit={save}
      footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy}>{sprint ? 'Save' : 'Create sprint'}</button></>}>
      {!sprint && taskIds.length > 0 && <div className="info-box small" style={{ marginBottom: 12 }}>The {taskIds.length} selected task{taskIds.length > 1 ? 's go' : ' goes'} into this sprint{v.version_id ? ' and its version' : ''}.</div>}
      <div className="form-grid">
        <Field label="Projects" hint={removed.length ? 'Tasks of a project you take off go back to "Not in a sprint".' : 'One or more projects.'}>
          <ProjectMultiSelect value={v.project_ids} allLabel="Choose projects…" onChange={(ids) => setV(x => ({ ...x, project_ids: ids, version_id: ids.length === 1 && ids[0] === single ? x.version_id : '' }))} />
        </Field>
        <Field label="Version" hint={single ? 'Tasks in the sprint go into this version.' : v.project_ids.length > 1 ? 'A version belongs to one project, so a sprint with several projects has none.' : 'Choose one project to pick its version.'}>
          <select value={single ? v.version_id : ''} onChange={set('version_id')} disabled={!single}>
            <option value="">No version</option>{versions.filter(x => x.status !== 'closed' || x.id === v.version_id).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        </Field>
      </div>
      <Field label="Name" hint={sprint ? undefined : 'Leave empty for the next number, e.g. "Sprint 4".'}><input value={v.name} onChange={set('name')} maxLength={80} placeholder="Sprint name" /></Field>
      <div className="form-grid">
        <Field label="Start day">
          <div className="row" style={{ gap: 6 }}>
            <input type="date" value={v.start_date} onChange={set('start_date')} required />
            <button type="button" className={`btn sm${v.start_date === t ? ' active' : ''}`} onClick={() => setV(x => ({ ...x, start_date: t, end_date: x.end_date && x.end_date < t ? t : x.end_date }))}>Start now</button>
          </div>
        </Field>
        <Field label="End day">
          <div className="row" style={{ gap: 6 }}>
            <input type="date" value={v.end_date} min={v.start_date} onChange={set('end_date')} required />
            <button type="button" className={`btn sm${v.end_date === t ? ' active' : ''}`} onClick={() => setV(x => ({ ...x, end_date: t, start_date: x.start_date > t ? t : x.start_date }))}>End now</button>
          </div>
        </Field>
      </div>
      {days && <p className="xs muted" style={{ marginTop: -4 }}>{days} day{days > 1 ? 's' : ''}{v.start_date <= t && v.end_date >= t ? ' · this sprint is running today, so only an administrator can change its tasks afterwards' : ''}</p>}
      <Field label="Goal (optional)"><textarea rows={2} value={v.goal} onChange={set('goal')} maxLength={500} placeholder="What this sprint should deliver" /></Field>
    </Modal>
  );
}

// End a sprint, or (for a sprint that already ended by its date) move its unfinished tasks on. Asks where the
// unfinished tasks go: they keep their stage; Closed and Rejected tasks stay in the sprint.
export function EndModal({ s, open, others, onClose, onDone }) {
  const ended = s.state === 'ended';
  // the next sprint first: running ones, then planned ones by start day
  const targets = [...others].filter(o => o.id !== s.id && o.state !== 'ended')
    .sort((a, b) => (a.state === 'current' ? 0 : 1) - (b.state === 'current' ? 0 : 1) || String(b.start_date).localeCompare(String(a.start_date)));
  const [to, setTo] = useState(targets[0] ? String(targets[0].id) : 'upcoming');
  const [sure, setSure] = useState(false); // ending a running sprint needs a tick first, so a stray click or Enter does nothing
  const [busy, run] = useAsync();
  const go = async () => {
    if (!ended && !sure) return;
    const r = ended
      ? await run(() => api.post(`/sprints/${s.id}/move-open`, { move_to: to }), 'Unfinished tasks moved')
      : await run(() => api.post(`/sprints/${s.id}/end`, { move_to: to }), `${s.name} ended`);
    if (r) onDone();
  };
  return (
    <Modal title={ended ? `Unfinished tasks of ${s.name}` : `End ${sprintCode(s.id)} ${s.name} now?`} onClose={onClose} onSubmit={go}
      footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button className={`btn ${ended ? 'primary' : 'danger solid sp-end-btn'}`} disabled={busy || (ended ? !open : !sure)}>{ended ? 'Move tasks' : 'End sprint'}</button></>}>
      {!ended && <div className="sp-end-warn small" role="alert"><b>This ends the sprint for everyone, right away.</b> After that, only an administrator can change its tasks.</div>}
      <p className="small">{ended ? 'This sprint has ended. ' : ''}{open ? <><b>{open}</b> of its tasks {open > 1 ? 'are' : 'is'} not finished.</> : 'All its tasks are finished.'}</p>
      {open > 0 && (
        <>
          <Field label="Where should the unfinished tasks go?">
            <select value={to} onChange={(e) => setTo(e.target.value)} autoFocus>
              {targets.map(o => <option key={o.id} value={o.id}>Move to {sprintOption(o)}</option>)}
              <option value="upcoming">Back to "Not in a sprint"</option>
              {!ended && <option value="keep">Keep them in {s.name}</option>}
            </select>
          </Field>
          <p className="xs muted" style={{ margin: 0 }}>Tasks keep their stage (New, Picked, In-Progress, Testing). Closed and Rejected tasks stay in {s.name}.</p>
        </>
      )}
      {!ended && <label className="sp-end-sure"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /><span>Yes, I want to end <b>{sprintCode(s.id)} {s.name}</b> now</span></label>}
    </Modal>
  );
}
