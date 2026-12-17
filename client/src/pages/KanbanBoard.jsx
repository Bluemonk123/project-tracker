import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useSearchParams } from 'react-router-dom';
import { api, qs } from '../api.js';
import { useApp, useLoad } from '../context.jsx';
import Icon from '../components/Icon.jsx';
import BoardSwitch from '../components/BoardSwitch.jsx';
import { Loading, ErrorBox, Avatar, useAsync, Modal } from '../components/ui.jsx';
import NewWpModal from './NewWpModal.jsx';
import { useTaskPanel, TaskOpenProvider, useOpenTask } from '../components/TaskPanel.jsx';
import RaiseTicketModal from './tickets/RaiseTicketModal.jsx';
import { SlaBadge } from './tickets/common.jsx';
import TicketScreen from './tickets/TicketScreen.jsx';
import ConvertTicketModal from './tickets/ConvertTicketModal.jsx';
import { LOCATIONS } from './WpDetail.jsx';
import { sprintWhen, SprintPicker, SprintSchedule, EndModal, useVersions, ProjectMultiSelect, MultiSelect, splitList, idList } from './SprintPlanning.jsx';
import { addDays, diffDays, fmtDate, startOfWeek, today, parseDate } from '../lib/format.js';
import { liveSeconds } from '../lib/live.js';

const h = (n) => `${Math.round((n || 0) * 100) / 100} h`;

// Default range: this week, Monday to Friday
const thisWeek = () => { const mon = startOfWeek(today()); return { from: mon, to: addDays(mon, 4) }; };

function rangeLabel(from, to) {
  // e.g. "19 Oct – 23 Oct"; the year appears only when it is not the current year
  return `${fmtDate(from)} – ${fmtDate(to)}`;
}

function cardDates(w) {
  const s = w.start_date, e = w.due_date;
  if (!s && !e) return null;
  // the year is shown only when it is not the current year
  if (!s || !e || s === e) return fmtDate(s || e);
  return `${fmtDate(s)} – ${fmtDate(e)}`;
}

// "P2 - High" -> "P2"; ticket priorities map to P1-P3
const prioShort = (name) => (/^P\d/i.test(name || '') ? String(name).split(/[\s-]/)[0].toUpperCase() : String(name || '').slice(0, 3));
const TICKET_P = { urgent: 'P1', high: 'P2', normal: 'P3' };
const hrs = (n) => `${Math.round((n || 0) * 100) / 100}hr`;

function Who({ id, name }) {
  return name ? <Avatar id={id} name={name} size="sm" />
    : <span className="kb-unassigned" title="Unassigned" aria-label="Unassigned"><Icon name="userOff" size={14} /></span>;
}

// One task: project and estimate on top, subject, then one line of person · P/C · type.
// ---------- expanded view of one stage ----------
const plain = (t) => String(t || '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[#*_`>]+/g, '').replace(/\s+/g, ' ').trim();
const dayOf = (s) => String(s || '').slice(0, 10);
// days the task has been open (to the closed day once closed)
function ageing(w) {
  const from = dayOf(w.created_at);
  if (!from) return null;
  const to = w.is_closed && w.closed_on ? w.closed_on : today();
  return Math.max(0, diffDays(to, from));
}
const ageText = (n) => (n == null ? '—' : n === 0 ? 'Today' : `${n} day${n === 1 ? '' : 's'}`);

// Stage dropdown on each expanded card: moving a task here takes it out of this stage's list.
function StageSelect({ w, columns, onMove }) {
  const stop = (e) => e.stopPropagation();
  if (!w.can_edit || !onMove) return null;
  return (
    <select className="kbx-stage" value={w.board_column} aria-label={`Stage of ${w.key}`} title="Move to another stage"
      onClick={stop} onMouseDown={stop} onKeyDown={stop}
      onChange={(e) => { const c = columns.find(x => x.key === e.target.value); if (c) onMove(c, w.id); }}>
      {columns.filter(c => c.statuses?.length).map(c => <option key={c.key} value={c.key}>{c.name}</option>)}
    </select>
  );
}

// Sprint of a task, from the expanded stage view: sprints of the task's project that have not ended
// Hovering a card on the board: a strong shadow drawn above everything (also over the neighbouring cards and the
// column's scroll edge, which would otherwise cut it off). It follows the card and hides while scrolling.
function HoverGlow({ selector = '.kb-cards .kb-card' }) {
  const [rect, setRect] = useState(null);
  useEffect(() => {
    let card = null;
    const place = () => { if (!card || !card.isConnected) { setRect(null); return; } const r = card.getBoundingClientRect(); setRect({ top: r.top, left: r.left, width: r.width, height: r.height }); };
    const over = (e) => { const c = e.target.closest?.(selector); if (c !== card) { card = c; place(); } };
    const out = (e) => { if (card && !card.contains(e.relatedTarget)) { card = null; setRect(null); } };
    const hide = () => { card = null; setRect(null); };
    document.addEventListener('mouseover', over);
    document.addEventListener('mouseout', out);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    document.addEventListener('dragstart', hide);
    return () => { document.removeEventListener('mouseover', over); document.removeEventListener('mouseout', out); window.removeEventListener('scroll', hide, true); window.removeEventListener('resize', hide); document.removeEventListener('dragstart', hide); };
  }, [selector]);
  if (!rect) return null;
  const radius = getComputedStyle(document.querySelector(selector) || document.body).borderRadius;
  return createPortal(<div className="kb-hover-glow" aria-hidden style={{ ...rect, borderRadius: radius }} />, document.body);
}

function SprintSelect({ w, sprints, onSprint }) {
  const stop = (e) => e.stopPropagation();
  // every sprint that has not ended (current first, then planned); a sprint without the task's project gets it added
  const order = { current: 0, planned: 1, ended: 2 };
  const choices = sprints.filter(s => s.state !== 'ended' || s.id === w.sprint_id).sort((a, b) => order[a.state] - order[b.state] || a.start_date.localeCompare(b.start_date));
  return (
    <select className="kbx-sprint" value={w.sprint_id || ''} aria-label={`Sprint of ${w.key}`} title="Move to another sprint"
      onClick={stop} onMouseDown={stop} onKeyDown={stop} onChange={(e) => onSprint(w, e.target.value ? Number(e.target.value) : null)}>
      <option value="">No sprint</option>
      {choices.map(s => <option key={s.id} value={s.id}>{s.code} · {s.name}{s.state === 'current' ? ' (current)' : s.state === 'planned' ? ' (future)' : ''}</option>)}
    </select>
  );
}

function ExpandedCard({ w, columns, onMove, sprints, onSprint, onTimer }) {
  const openTask = useOpenTask();
  const { meta } = useApp();
  const dueOn = meta?.due_dates !== false;
  const age = ageing(w);
  const overdue = dueOn && !w.is_closed && w.due_date && w.due_date < today();
  return (
    <article className={`kbx-card${overdue ? ' overdue' : ''}`} style={{ '--pc': w.project_color }} role="link" tabIndex={0} aria-label={`${w.key} ${w.subject}`}
      onClick={() => openTask(w.id)} onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) openTask(w.id); }}>
      <div className="kbx-top">
        <span className="kbx-proj ellipsis">{w.project_name} · {w.key}</span>
        <span className="kbx-actions"><CardTimer w={w} onChanged={onTimer} /><StageSelect w={w} columns={columns} onMove={onMove} /></span>
      </div>
      <div className="kbx-type-row"><span className="kb-type-pill" style={{ '--c': w.type_color }}>{w.type_name}</span></div>
      <div className="kbx-module ellipsis">{w.module || <span className="muted">No module</span>}</div>
      <div className="kbx-subject" title={w.subject}>{w.subject}</div>
      <div className="kbx-desc">{plain(w.description) || <span className="muted">No description.</span>}</div>
      <dl className="kbx-meta">
        <div><dt>Requestor</dt><dd className="ellipsis">{w.requested_by || <span className="muted">—</span>}</dd></div>
        <div><dt>Assignee</dt><dd className="ellipsis">{w.assignee_name ? <><Avatar id={w.assignee_id} name={w.assignee_name} size={18} />{w.assignee_name}</> : <span className="muted">Unassigned</span>}</dd></div>
        <div><dt>Sprint</dt><dd><SprintSelect w={w} sprints={sprints} onSprint={onSprint} /></dd></div>
        {dueOn && <div><dt>Due Date</dt><dd>
          <span className={overdue ? 'danger-text' : ''}>{w.due_date ? fmtDate(w.due_date, { year: true }) : <span className="muted">No due date</span>}</span>
          {age != null && <span className={age > 14 && !w.is_closed ? 'kbx-old' : 'muted'}>- {ageText(age)}</span>}
        </dd></div>}
        <div><dt>Priority</dt><dd><span className="kbx-prio" style={{ '--c': w.priority_color }}>{w.priority_name || '—'}</span></dd></div>
      </dl>
    </article>
  );
}

function StageModal({ col, items, columns, onMove, onClose, sprints = [], onSprint, onTimer }) {
  const { meta } = useApp();
  const [q, setQ] = useState('');
  const [sort, setSort] = useState('age');
  const [member, setMember] = useState('');   // assignee id, 'none' or ''
  const [proj, setProj] = useState('');       // project id or ''
  const [type, setType] = useState('');       // type id or ''
  const [prio, setPrio] = useState('');       // priority id or ''
  const needle = q.trim().toLowerCase();
  // choices: only the people and projects that appear in this stage
  const members = [...new Map(items.filter(w => w.assignee_id).map(w => [w.assignee_id, w.assignee_name])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const projects = [...new Map(items.map(w => [w.project_id, w.project_name])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const types = [...new Map(items.map(w => [w.type_id, w.type_name])).entries()].sort((a, b) => String(a[1]).localeCompare(String(b[1])));
  const prios = [...new Map(items.map(w => [w.priority_id, [w.priority_name, w.priority_position || 0]])).entries()].sort((a, b) => b[1][1] - a[1][1]);
  const list = items.filter(w => (!needle || [w.subject, w.key, w.module, w.requested_by, w.assignee_name, w.project_name, w.description].some(v => String(v || '').toLowerCase().includes(needle)))
    && (!member || (member === 'none' ? !w.assignee_id : String(w.assignee_id) === member))
    && (!proj || String(w.project_id) === proj)
    && (!type || String(w.type_id) === type)
    && (!prio || String(w.priority_id) === prio));
  const count = (pred) => items.filter(pred).length;
  const sorted = [...list].sort((a, b) => {
    if (sort === 'age') return (ageing(b) ?? -1) - (ageing(a) ?? -1);
    if (sort === 'priority') return (b.priority_position || 0) - (a.priority_position || 0) || (ageing(b) ?? 0) - (ageing(a) ?? 0);
    if (sort === 'assigned') return String(b.assigned_at || '').localeCompare(String(a.assigned_at || ''));
    if (sort === 'due') return String(a.due_date || '9999').localeCompare(String(b.due_date || '9999'));
    return 0;
  });
  return (
    <Modal wide="xl" title={`${col.name} · ${items.length} task${items.length === 1 ? '' : 's'}`} onClose={onClose}>
      <div className="kbx-tools">
        <input type="search" placeholder="Find in this stage: subject, module, person…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find in this stage" />
        <select value={member} onChange={(e) => setMember(e.target.value)} aria-label="Team member" style={{ width: 'auto' }}>
          <option value="">All team members</option>
          {items.some(w => !w.assignee_id) && <option value="none">Unassigned ({count(w => !w.assignee_id)})</option>}
          {members.map(([id, name]) => <option key={id} value={id}>{name} ({count(w => w.assignee_id === id)})</option>)}
        </select>
        <select value={proj} onChange={(e) => setProj(e.target.value)} aria-label="Project" style={{ width: 'auto' }}>
          <option value="">All projects</option>
          {projects.map(([id, name]) => <option key={id} value={id}>{name} ({count(w => w.project_id === id)})</option>)}
        </select>
        {(member || proj || q) && <button type="button" className="btn sm ghost" onClick={() => { setMember(''); setProj(''); setQ(''); }}>Reset</button>}
        <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Type" style={{ width: 'auto' }}>
          <option value="">All types</option>
          {types.map(([id, name]) => <option key={id} value={id}>{name} ({count(w => w.type_id === id)})</option>)}
        </select>
        <select value={prio} onChange={(e) => setPrio(e.target.value)} aria-label="Priority" style={{ width: 'auto' }}>
          <option value="">All priorities</option>
          {prios.map(([id, [name]]) => <option key={id} value={id}>{name} ({count(w => w.priority_id === id)})</option>)}
        </select>
        <label className="row" style={{ gap: 6 }}><span className="small muted">Sort</span>
          <select value={sort} onChange={(e) => setSort(e.target.value)} style={{ width: 'auto' }}>
            <option value="age">Oldest first (ageing)</option><option value="priority">Priority</option>
            <option value="assigned">Recently assigned</option>{meta?.due_dates !== false && <option value="due">Due date</option>}
          </select>
        </label>
        <span className="small muted" style={{ marginLeft: 'auto' }}>{list.length === items.length ? '' : `${list.length} of ${items.length}`}</span>
      </div>
      <div className="kbx-grid" style={{ '--cc': col.color }}>
        {sorted.map(w => <ExpandedCard key={w.id} w={w} columns={columns} onMove={onMove} sprints={sprints} onSprint={onSprint} onTimer={onTimer} />)}
        {!sorted.length && <div className="kb-empty">No tasks{needle ? ' match' : ''}.</div>}
      </div>
    </Modal>
  );
}

const hmsShort = (secs) => `${Math.floor(secs / 3600)}:${String(Math.floor((secs % 3600) / 60)).padStart(2, '0')}:${String(Math.floor(secs % 60)).padStart(2, '0')}`; // h:mm:ss
const initials = (name) => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(x => x[0]).join('').toUpperCase();

// The work timers on a board card: the signed-in person's own (Play / Pause) and, read only, anyone else's running or
// paused timer on the task, so everybody can see who is working on it right now.
function CardTimer({ w, onChanged }) {
  const { toast, user } = useApp();
  const [t, setT] = useState(w.my_timer);
  const [busy, setBusy] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => { setT(w.my_timer); }, [w.my_timer]);
  const others = w.other_timers || [];
  const running = t?.state === 'running', paused = t?.state === 'paused';
  const anyLive = running || others.some(o => o.state === 'running');
  useEffect(() => { if (!anyLive) return undefined; const h = setInterval(() => tick(x => x + 1), 1000); return () => clearInterval(h); }, [anyLive]);
  if (w.is_closed) return null;
  // only the assignee runs the timer; anyone may start it on an unassigned task (and becomes its assignee).
  // A timer you already have can always be paused.
  const mine = (w.can_log || w.can_edit) && (running || paused || !w.assignee_id || w.assignee_id === user.id);
  const canStart = !w.assignee_id || w.assignee_id === user.id;
  if (!mine && !others.length) return null;
  const act = async (e, action) => {
    e.stopPropagation(); e.preventDefault();
    setBusy(true);
    try {
      const r = await api.post(`/work-packages/${w.id}/timer`, { action });
      setT(r.timer && r.timer.state !== 'stopped' ? r.timer : null);
      if (r.assigned_to_me) toast(`${w.key} is now assigned to you`);
      onChanged?.(); // pause adds the hours to Spent; starting may have assigned the task to you
    } catch (err) { toast(err.message, 'error'); }
    setBusy(false);
  };
  const stopEv = { onClick: (e) => e.stopPropagation(), onMouseDown: (e) => e.stopPropagation(), onKeyDown: (e) => e.stopPropagation(), draggable: false, onDragStart: (e) => { e.preventDefault(); e.stopPropagation(); } };
  const first = others[0];
  return (
    <span className={`kb-tm${running ? ' running' : paused ? ' paused' : ' idle'}`} {...stopEv}>
      {first && (
        <span className={`kb-tm-clock other ${first.state}`}
          title={others.map(o => `${o.user_name}: ${o.state === 'running' ? 'running' : 'paused'} ${hmsShort(liveSeconds(o))}`).join('\n')}>
          <span className="kb-tm-who">{initials(first.user_name)}</span>{hmsShort(liveSeconds(first))}{others.length > 1 && <span className="kb-tm-more">+{others.length - 1}</span>}
        </span>
      )}
      {(running || paused) && <span className="kb-tm-clock" title={running ? 'Your timer is running' : 'Your timer is paused'}>{hmsShort(liveSeconds(t))}</span>}
      {mine && (running
        ? <button type="button" className="kb-tm-btn pause" disabled={busy} onClick={(e) => act(e, 'pause')} title="Pause your timer" aria-label={`Pause timer on ${w.key}`}><Icon name="pause" size={14} /></button>
        : canStart && <button type="button" className="kb-tm-btn play" disabled={busy} onClick={(e) => act(e, paused ? 'resume' : 'start')} title={paused ? 'Resume your timer' : w.assignee_id ? 'Start your timer' : 'Start the timer (assigns this task to you)'} aria-label={`${paused ? 'Resume' : 'Start'} timer on ${w.key}`}><Icon name="play" size={14} /></button>)}
      {/* Stop lives in the task panel; moving the card to Closed / Rejected also stops the timer */}
    </span>
  );
}

function Card({ w, onDragStart, onDragEnd, dragging, onTimer }) {
  const openTask = useOpenTask();
  const overdue = !w.is_closed && w.due_date && w.due_date < today();
  const dates = cardDates(w);
  const est = w.estimated_hours || 0, spent = w.spent_hours || 0;
  const tip = [w.subject, w.module && `Module: ${w.module}`, `${w.key} · ${w.status_name}`, w.requested_by && `Requested by ${w.requested_by}`, w.assignee_name ? `Assigned to ${w.assignee_name}` : 'Unassigned', w.priority_name && `Priority ${w.priority_name}`,
dates && `Dates ${dates}${overdue ? ' (overdue)' : ''}`, `Logged ${hrs(spent)} of ${hrs(est)} estimated`,
    w.ticket_no && `From ticket #${w.ticket_no}`].filter(Boolean).join('\n');
  return (
    <article className={`kb-card${dragging ? ' dragging' : ''}${overdue ? ' overdue' : ''}`} style={{ '--tc': w.type_color }} title={tip}
      draggable={w.can_edit} tabIndex={0} role="link" aria-label={`${w.key} ${w.subject}`}
      onClick={() => openTask(w.id)} onKeyDown={(e) => { if (e.key === 'Enter') openTask(w.id); }}
      onDragStart={(e) => { e.dataTransfer.setData('text/plain', String(w.id)); e.dataTransfer.effectAllowed = 'move'; onDragStart(w.id); }}
      onDragEnd={onDragEnd}>
      <div className="kb-top">
        <span className="kb-project">{w.project_name}</span>
        <CardTimer w={w} onChanged={onTimer} />
      </div>
      <div className="kb-title">{w.subject}</div>
      <div className="kb-line">
        <Who id={w.assignee_id} name={w.assignee_name} />
        <span className="kb-pc" style={{ '--pcol': w.priority_color }} title={w.priority_name}><b>{prioShort(w.priority_name)}</b></span>
        <span className="kb-type-pill" style={{ '--c': w.type_color }}>{w.type_name}</span>
      </div>
    </article>
  );
}

// A helpdesk ticket in the first column: opens it on the Ticket Board.
// Read-only summary of a ticket, for Task Board users who cannot open the Ticket Board
function TicketPeek({ t, onClose }) {
  return (
    <Modal title={`Ticket #${t.ticket_no}`} onClose={onClose} footer={<button type="button" className="btn primary" onClick={onClose}>Close</button>}>
      <h3 style={{ margin: 0 }}>{t.subject_display}</h3>
      <div className="row wrap small" style={{ gap: 10 }}>
        <span><span className="muted">Raised by</span> {t.requester_display}</span>
        <span><span className="muted">Assignee</span> {t.assignee_name || 'Unassigned'}</span>
        <span><span className="muted">Priority</span> {TICKET_P[t.priority] || 'P3'}</span>
        <SlaBadge sla={t.sla} />
      </div>
      <div className="tk-body" style={{ whiteSpace: 'pre-wrap' }}>{t.description || '(no description)'}</div>
      <p className="xs muted" style={{ margin: 0 }}>Opening and replying to tickets is on the Ticket Board, for people with "Enable Ticket Board".</p>
    </Modal>
  );
}

function TicketCard({ t, draggable, onDragStart, onDragEnd, dragging, canOpen, onOpen }) {
  const [peek, setPeek] = useState(false);
  const open = () => (canOpen ? onOpen(t.ticket_no) : setPeek(true)); // the ticket opens in a side panel on this page
  return (
    <>
    <article className={`kb-card${dragging ? ' dragging' : ''}`} style={{ '--tc': '#E5484D' }} tabIndex={0} role="link" aria-label={`Ticket ${t.ticket_no} ${t.subject_display}`}
      title={`Ticket #${t.ticket_no} · raised by ${t.requester_display}${draggable ? '\nDrag onto a task column to turn it into a task' : ''}`}
      draggable={draggable} onDragStart={(e) => { e.dataTransfer.setData('text/plain', `ticket:${t.ticket_no}`); e.dataTransfer.effectAllowed = 'move'; onDragStart?.(); }}
      onDragEnd={onDragEnd}
      onClick={open} onKeyDown={(e) => { if (e.key === 'Enter') open(); }}>
      <div className="kb-top">
        <span className="kb-project">{t.group_name}</span>
      </div>
      <div className="kb-title">{t.subject_display}</div>
      <div className="kb-line">
        <Who id={t.assignee_id} name={t.assignee_name} />
        <span className="kb-pc" style={{ '--pcol': { urgent: '#C2453B', high: '#C98A1B', normal: '#3B6EA8' }[t.priority] }}><b>{TICKET_P[t.priority] || 'P3'}</b></span>
        <span className="kb-ticket-no">#{t.ticket_no}</span>
        <span className="kb-type-pill" style={{ '--c': '#E5484D' }}>Ticket</span>
      </div>
    </article>
    {peek && <TicketPeek t={t} onClose={() => setPeek(false)} />}
    </>
  );
}

export default function KanbanBoard({ project }) {
  const { activeUsers, projects, user, meta, can } = useApp();
  const [sp, setSp] = useSearchParams();
  const def = thisWeek();
  const from = sp.get('from') || def.from;
  const to = sp.get('to') || def.to;
  // Team Member: whose tasks (assignee); Requestor: who asked for them ("Requested by")
  // Team Member opens on "Me" for team members; managers (workload reports, administrators) see everyone.
  // Choosing "All team members" is kept in the address as member=all.
  const isManager = can('reports.view');
  const memberParam = sp.get('member') ?? sp.get('employee');
  const employee = memberParam === 'all' ? '' : memberParam || (isManager ? '' : 'me');
  const requester = sp.get('requester') || '';
  const teamsLoad = useLoad(() => api.get('/teams'), []);
  // everyone in a team, once each (A–Z), by full name
  const boardPeople = useMemo(() => {
    const byId = new Map();
    for (const t of teamsLoad.data || []) for (const m of t.members) if (!byId.has(m.id)) byId.set(m.id, { id: m.id, name: m.name });
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [teamsLoad.data]);
  const reqLoad = useLoad(() => api.get('/work-packages-requesters'), []);
  const projectId = project ? String(project.id) : (sp.get('project') || ''); // one or more project ids, comma separated
  const projectIds = idList(projectId);
  const oneProject = projectIds.length === 1 ? projectIds[0] : null; // versions belong to one project
  const undated = sp.get('undated') !== '0';
  const typeId = sp.get('type') || '';
  const location = sp.get('location') || '';
  const [dragId, setDragId] = useState(null);
  const [over, setOver] = useState(null);
  const [adding, setAdding] = useState(null);
  const [raising, setRaising] = useState(false);
  // Closed and Rejected share the last column, with a switcher (remembered in this browser)
  const [endTab, setEndTab] = useState(() => { try { return localStorage.getItem('pt-board-end') === 'rejected' ? 'rejected' : 'closed'; } catch { return 'closed'; } });
  const chooseEnd = (k) => { setEndTab(k); try { localStorage.setItem('pt-board-end', k); } catch { /* ignore */ } };
  const [converting, setConverting] = useState(null); // { ticket, col }
  const [dragTicket, setDragTicket] = useState(null);
  // ticket side panel on the Task Board (?ticket=<no>, so the browser Back button closes it)
  const ticketOpen = sp.get('ticket');
  const openTicket = (no) => { const p = new URLSearchParams(sp); p.set('ticket', no); setSp(p); };
  const closeTicket = () => { const p = new URLSearchParams(sp); p.delete('ticket'); setSp(p); };
  const [, run] = useAsync();
  const moveSprint = async (w, id) => {
    const s = sprints.find(x => x.id === id);
    if (await run(() => api.patch(`/work-packages/${w.id}`, { sprint_id: id }), id ? `${w.key} moved to ${s ? `${s.code} ${s.name}` : 'the sprint'}` : `${w.key} taken out of its sprint`)) reload();
  };

  const set = (changes) => {
    const next = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(changes)) { if (v === '' || v == null) next.delete(k); else next.set(k, v); }
    setSp(next, { replace: true });
  };
  // Sprint: the current sprint by default; "all" shows the tasks by dates instead
  const versionId = oneProject ? sp.get('version') || '' : '';
  const versions = useVersions(oneProject);
  const sl = useLoad(() => api.get('/sprints' + qs({ project_id: projectId || undefined, version_id: versionId || undefined })), [projectId, versionId]);
  const [ending, setEnding] = useState(false);
  const [expanded, setExpanded] = useState(null); // a stage shown in the larger view
  const sprintParam = sp.get('sprint') || '';
  const sprints = sl.data?.sprints || [];
  const sprintId = sprintParam === 'all' ? null : /^\d+$/.test(sprintParam) ? Number(sprintParam) : (sl.data?.current_id || null);
  const sprint = sprints.find(x => x.id === sprintId) || null;
  // New tasks from this page go into the sprint on screen, or the current sprint when that one can't take them.
  const currentSprint = sprints.find(x => x.id === sl.data?.current_id) || null;
  const addSprint = sprint?.can_add ? sprint : currentSprint?.can_add ? currentSprint : null;
  const waiting = !sprintParam && !sl.data && !sl.error; // the default sprint is not known yet
  const filters = { assignee_id: employee || undefined, requested_by: requester || undefined, project_id: projectId || undefined, version_id: versionId || undefined, type_id: typeId || undefined, location: location || undefined };
  const query = sprintId ? { ...filters, sprint_id: sprintId } : { ...filters, from, to, undated: undated ? undefined : 0 };
  const { data, error, loading, reload, setData } = useLoad(() => (waiting ? null : api.get('/board' + qs(query))), [JSON.stringify(query), waiting]);
  const taskPanel = useTaskPanel(() => reload());
  useEffect(() => { // refresh when a ticket or task is raised from the top bar
    const again = () => reload();
    window.addEventListener('pt-wp-created', again);
    window.addEventListener('pt-ticket-created', again);
    return () => { window.removeEventListener('pt-wp-created', again); window.removeEventListener('pt-ticket-created', again); };
  });

  const span = Math.max(1, diffDays(to, from) + 1);
  const step = span <= 7 ? 7 : span;
  const shift = (dir) => set({ from: addDays(from, dir * step), to: addDays(to, dir * step) });
  const isThisWeek = from === def.from && to === def.to;

  const people = useMemo(() => {
    if (!project) return activeUsers;
    const ids = new Set(project.members.map(m => m.user_id));
    return activeUsers.filter(u => ids.has(u.id));
  }, [project, activeUsers]);

  const columns = data?.columns || [];
  // quick find across the cards on the board (subject, ID, ticket number, assignee)
  const find = ''; // the Find box was removed; the matching below is kept for a possible return
  const needle = find.trim().toLowerCase();
  const matches = (...vals) => !needle || vals.some(v => String(v ?? '').toLowerCase().includes(needle));
  const rows = (data?.rows || []).filter(r => matches(r.subject, r.key, r.assignee_name, r.project_name, r.ticket_no));
  const tickets = data?.tickets ? data.tickets.filter(t => matches(t.subject_display, t.ticket_no, t.assignee_name, t.requester_display)) : null;
  // Compact cards fit many more on screen (remembered in this browser)
  const dense = true; // compact cards only
  // the board fills the rest of the window; each column scrolls on its own, headers stay in view
  const boardRef = useRef(null);
  const [boardTop, setBoardTop] = useState(260);
  useEffect(() => {
    const measure = () => { if (boardRef.current) setBoardTop(Math.max(120, boardRef.current.getBoundingClientRect().top + window.scrollY)); };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [loading, data ? 1 : 0]);
  const byColumn = (c) => rows.filter(r => r.board_column === c.key);
  const sum = (list, k) => list.reduce((t, r) => t + (r[k] || 0), 0);

  const drop = async (col, droppedId) => {
    const w = rows.find(r => r.id === (droppedId || dragId));
    setOver(null); setDragId(null);
    if (!w || w.board_column === col.key || !w.can_edit) return;
    const target = col.statuses[0];
    if (!target) return;
    setData(d => ({ ...d, rows: d.rows.map(r => (r.id === w.id ? { ...r, board_column: col.key, status_id: target.id, status_name: target.name, status_color: target.color, is_closed: target.is_closed } : r)) }));
    const res = await run(() => api.patch(`/work-packages/${w.id}`, { status_id: target.id }), `${w.key} moved to ${col.name}`);
    if (!res) reload();
  };

  const canCreateIn = project ? project.permissions.includes('wp.create') : projects.length > 0;

  return (
    <TaskOpenProvider value={taskPanel.open}>
    <div className={`content wide kb${dense ? ' dense' : ''}`}>
      <div className="kb-head">
        <div className="kb-titlebar">
        {!project && <h1>Sprint Board</h1>}
        <div className="kb-sprint" role="group" aria-label="Sprint">
          <SprintPicker sprints={sprints} value={sprintId} currentId={sl.data?.current_id}
            onChange={(id) => set({ sprint: id === (sl.data?.current_id || null) ? '' : id ? String(id) : (sl.data?.current_id ? 'all' : '') })} />
          {sprint ? (
            <span className="kb-sprint-info">
              {sprint.id === sl.data?.current_id && <b>Current sprint</b>}
              {sprint.version_name && <span>Version {sprint.version_name}</span>}
              <span>{sprintWhen(sprint)}</span>
              <span>{sprint.done}/{sprint.total} done</span>
              {sprint.goal && <span className="ellipsis" title={sprint.goal}>Goal: {sprint.goal}</span>}
            </span>
          ) : (
            <span className="kb-sprint-info muted">{sl.data && !sl.data.current_id ? 'No sprint is running. ' : ''}Showing tasks by their dates.</span>
          )}
          {sprint?.state === 'planned' && sprint.can_manage && <SprintSchedule s={sprint} onChanged={() => { sl.reload(); reload(); }} />}
          <span className="spacer" />
          {sprint?.state === 'current' && sprint.can_end && <button type="button" className="btn sm" onClick={() => setEnding(true)} title="End the sprint today"><Icon name="stop" size={14} />End now</button>}
          {sprint?.state === 'ended' && sprint.can_end && sprint.open_count > 0 && <button type="button" className="btn sm" onClick={() => setEnding(true)} title="This sprint ended with unfinished tasks: move them to another sprint"><Icon name="chevronRight" size={13} />Move {sprint.open_count} unfinished</button>}
          <BoardSwitch current="sprint" />
        </div>
        </div>
        <div className="kb-filters" role="group" aria-label="Board filters">
          {!sprintId && <>
          <div className="kb-range">
            <button className="btn icon sm" onClick={() => shift(-1)} aria-label="Previous period"><Icon name="chevronLeft" /></button>
            <span className="kb-range-label">{rangeLabel(from, to)}</span>
            <button className="btn icon sm" onClick={() => shift(1)} aria-label="Next period"><Icon name="chevronRight" /></button>
            {!isThisWeek && <button className="btn sm ghost" onClick={() => set({ from: '', to: '' })}>This week</button>}
          </div>
          <label className="kb-field"><span>From</span>
            <input type="date" value={from} max={to} onChange={(e) => e.target.value && set({ from: e.target.value })} />
          </label>
          <label className="kb-field"><span>To</span>
            <input type="date" value={to} min={from} onChange={(e) => e.target.value && set({ to: e.target.value })} />
          </label>
          </>}
          {!project && (
            <div className="kb-field"><span>Projects</span>
              <ProjectMultiSelect value={projectIds} onChange={(ids) => set({ project: ids.join(','), ...(ids.length === 1 && ids[0] === oneProject ? {} : { version: '' }), sprint: '' })} />
            </div>
          )}
          {oneProject && (
            <label className="kb-field kb-narrow"><span>Version</span>
              <select value={versionId} onChange={(e) => set({ version: e.target.value, sprint: '' })}>
                <option value="">Any version</option><option value="none">No version</option>
                {versions.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
            </label>
          )}
          <div className="kb-field"><span>Type</span>
            <MultiSelect label="Type" allLabel="All types" noun="types" value={splitList(typeId)} onChange={(v) => set({ type: v.join(',') })}
              options={meta.types.map(t => ({ value: String(t.id), label: t.name, color: t.color }))} />
          </div>
          <div className="kb-field"><span>Team Member</span>
            <MultiSelect label="Team Member" allLabel="All team members" noun="people" value={splitList(employee)}
              onChange={(v) => set({ member: v.join(',') || (isManager ? '' : 'all'), employee: '' })}
              options={[{ value: 'me', label: 'Me' }, { value: 'none', label: 'Unassigned' },
                ...boardPeople.map(m => ({ value: String(m.id), label: m.name })),
                ...splitList(employee).filter(id => /^\d+$/.test(id) && !boardPeople.some(m => String(m.id) === id)).map(id => ({ value: id, label: people.find(u => String(u.id) === id)?.name || 'Selected person' }))]} />
          </div>
          <div className="kb-field"><span>Requestor</span>
            <MultiSelect label="Requestor" allLabel="All requestors" noun="requestors" value={splitList(requester, '|')} onChange={(v) => set({ requester: v.join('|') })}
              options={(reqLoad.data || []).map(x => ({ value: x.name, label: x.name }))} />
          </div>
          <div className="kb-field"><span>Location</span>
            <MultiSelect label="Location" allLabel="All locations" noun="locations" value={splitList(location)} onChange={(v) => set({ location: v.join(',') })}
              options={[...Object.entries(LOCATIONS).map(([k, l]) => ({ value: k, label: l })), { value: 'none', label: 'Not set' }]} />
          </div>
          {!sprintId && <label className="check small kb-undated"><input type="checkbox" checked={undated} onChange={(e) => set({ undated: e.target.checked ? '' : '0' })} /><span>Show open items<br />without dates</span></label>}
          {((employee && !(employee === 'me' && !isManager && !memberParam)) || requester || (!project && projectId) || (!sprintId && (!isThisWeek || !undated)) || typeId || location || sprintParam || versionId) && (
            <button className="btn sm ghost" onClick={() => setSp({}, { replace: true })}>Reset</button>
          )}
          <span className="spacer" />
        </div>
      </div>

      <ErrorBox error={error} />
      {!data ? (error ? null : <Loading />) : (
        <div className="kb-board" ref={boardRef} style={{ '--kb-h': `calc(100vh - ${Math.round(boardTop)}px - 34px)` }}>
          {tickets && (
            <section className="kb-col" aria-label="Tickets">
              <div className="kb-col-head" style={{ '--cc': '#E5484D' }}>
                <div className="kb-col-title"><h2>Tickets</h2><span className="kb-count">{tickets.length}</span></div>
                <button type="button" className="kb-add" onClick={() => setRaising(true)} title="Raise a ticket" aria-label="Raise a ticket"><Icon name="plus" /></button>
              </div>
              <div className="kb-cards">
                {tickets.map(t => <TicketCard key={t.id} t={t} canOpen={data.can_open_tickets !== false} onOpen={openTicket} draggable={!!data.can_convert} dragging={dragTicket === t.ticket_no}
                  onDragStart={() => setDragTicket(t.ticket_no)} onDragEnd={() => { setDragTicket(null); setOver(null); }} />)}
                {!tickets.length && <div className="kb-empty">{needle ? 'No matching tickets' : 'No open tickets'}</div>}
              </div>
            </section>
          )}
          {columns.filter(c => !(c.key === 'rejected' && columns.some(x => x.key === 'closed'))).map(base => {
            const rejectedCol = base.key === 'closed' ? columns.find(c => c.key === 'rejected') : null;
            const col = rejectedCol && endTab === 'rejected' ? rejectedCol : base;
            const items = byColumn(col);
            return (
              <section key={base.key} className={`kb-col${over === col.key ? ' drop' : ''}`} aria-label={col.name}
                onDragOver={(e) => { if (!col.statuses.length) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (over !== col.key) setOver(col.key); }}
                onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(o => (o === col.key ? null : o)); }}
                onDrop={(e) => {
                  e.preventDefault();
                  const payload = e.dataTransfer.getData('text/plain');
                  if (payload.startsWith('ticket:')) {
                    const ticket = data.tickets?.find(x => String(x.ticket_no) === payload.slice(7));
                    setOver(null); setDragTicket(null);
                    if (ticket && col.statuses.length) setConverting({ ticket, col });
                    return;
                  }
                  drop(col, Number(payload));
                }}>
                <div className="kb-col-head" style={{ '--cc': col.color }}>
                  {rejectedCol ? (
                    <div className="kb-switch" role="tablist" aria-label="Closed or rejected work">
                      {[base, rejectedCol].map(c => (
                        <button type="button" key={c.key} role="tab" aria-selected={col.key === c.key} className={col.key === c.key ? 'active' : ''}
                          onClick={() => chooseEnd(c.key)} onDragEnter={() => chooseEnd(c.key)} title={c.key === 'rejected' ? 'Show rejected work (drop here to reject)' : 'Show closed work'}>
                          {c.name}<span className="kb-count">{byColumn(c).length}</span>
                        </button>
                      ))}
                    </div>
                  ) : (
                  <div className="kb-col-title">
                    <h2>{col.name}</h2><span className="kb-count">{items.length}</span>
                  </div>
                  )}
                  <button type="button" className="kb-add kb-expand" onClick={() => setExpanded(col.key)} title={`Expand ${col.name}`} aria-label={`Expand ${col.name} in a larger view`}><Icon name="maximize" /></button>
                  {canCreateIn && col.statuses.length > 0 && !['closed', 'rejected'].includes(col.key) && (
                    <button type="button" className="kb-add" onClick={() => setAdding(col)} title={`Add to ${col.name}`} aria-label={`Add a task to ${col.name}`}><Icon name="plus" /></button>
                  )}
                </div>
                <div className="kb-cards">
                  {items.map(w => <Card key={w.id} w={w} dragging={dragId === w.id} onDragStart={setDragId} onDragEnd={() => { setDragId(null); setOver(null); }} onTimer={reload} />)}
                  {!items.length && <div className="kb-empty">{needle ? 'No matching cards' : sprintId ? 'Nothing here in this sprint' : 'Nothing here for this period'}</div>}
                </div>
              </section>
            );
          })}
        </div>
      )}
      {ending && sprint && <EndModal s={sprint} open={sprint.open_count ?? rows.filter(r => !r.is_closed).length} others={sprints.filter(x => x.id !== sprint.id && x.state !== 'ended')}
        onClose={() => setEnding(false)} onDone={() => { setEnding(false); set({ sprint: '' }); sl.reload(); reload(); }} />}
      <HoverGlow />
      {ticketOpen && (
        <div className="tk-drawer-wrap" onMouseDown={(e) => { if (e.target === e.currentTarget) closeTicket(); }}>
          <div className="tk-drawer" role="dialog" aria-label={`Ticket ${ticketOpen}`}>
            <TicketScreen no={ticketOpen} embedded onChanged={reload} onClose={closeTicket} />
          </div>
        </div>
      )}
      {raising && <RaiseTicketModal onClose={() => setRaising(false)} />}
      {expanded && data && (() => {
        const c = data.columns.find(x => x.key === expanded);
        return c ? <StageModal col={c} items={byColumn(c)} columns={columns} onMove={drop} onClose={() => setExpanded(null)} sprints={sprints} onSprint={moveSprint} onTimer={reload} /> : null;
      })()}
      {converting && (
        <ConvertTicketModal ticket={converting.ticket} column={converting.col} sprints={sprints}
          defaultSprint={addSprint ? addSprint.id : null} defaultProject={oneProject || null}
          onClose={() => setConverting(null)} onCreated={() => { setConverting(null); reload(); }} />
      )}
      {adding && (
        <NewWpModal projectId={project?.id || oneProject || undefined} title={`New task in ${adding.name}`}
          defaults={{
            status_id: adding.statuses[0].id,
            ...(sprintId ? {} : { start_date: from, due_date: to }),
            ...(addSprint ? { sprint_id: addSprint.id } : {}),
          }}
          onClose={() => setAdding(null)} onCreated={() => reload()} />
      )}
      <p className="xs muted" style={{ marginTop: 10 }}>
        {sprintId ? `Shows the tasks in ${sprint?.name || 'the sprint'}.` : 'Shows work whose dates fall in the selected period.'} {addSprint ? `New tasks added here go into ${addSprint.id === sprint?.id ? 'this sprint' : `the current sprint (${addSprint.name})`}.` : 'New tasks added here go to "Not in a sprint" in Task Board.'} Drag a card to another column to change its status. <Link to={project ? `/projects/${project.identifier}/work-packages` : '/work-packages'}>Open the full list</Link>
      </p>
      {taskPanel.panel}
    </div>
    </TaskOpenProvider>
  );
}
