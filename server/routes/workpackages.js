import { Router } from 'express';
import { activeTimer, lastTimer, timerView, startTimer, pauseTimer, resumeTimer, stopTimer, stopTimersForTask, reopenTimersForTask, taskTimer, cardTimers, stopTimersOfOthers, autoCutoff, istDay } from '../timers.js';
import { get, all, run, tx } from '../db.js';
import { need, can, fail, visibleProjectIds, parseList } from '../access.js';
import { requireText, dateOrNull, intOrNull, numOrNull, notify, mentionedUserIds, todayISO } from '../util.js';
import { resolveProject } from './projects.js';
import { boardTickets, solveLinkedTickets } from './tickets.js';
import { dueFor, noTimeline, dueDatesOn } from '../calendar.js';
import { checkSprintMove, sprintState } from '../sprints.js';
import { trashTask, restoreTask, purgeTask, purgeExpired, TRASH_DAYS } from '../trash.js';

const norm = (v) => String(v ?? '').trim();
const r = Router();
// pause any timer that ran past the 10 PM IST day cut-off before timers and hours are read or changed
r.use((_req, _res, next) => { try { autoCutoff(); } catch (e) { console.error('Timer cut-off failed:', e.message); } next(); });

const BASE_SELECT = `
  SELECT wp.*, p.identifier AS project_identifier, p.name AS project_name, p.color AS project_color,
    p.identifier || '-' || wp.number AS key,
    t.name AS type_name, t.color AS type_color, t.is_milestone,
    s.name AS status_name, s.color AS status_color, s.is_closed, s.board_column,
    pr.name AS priority_name, pr.color AS priority_color, pr.position AS priority_position,
    cr.name AS criticality_name, cr.color AS criticality_color, cr.position AS criticality_position,
    a.name AS assignee_name, rs.name AS responsible_name, au.name AS author_name,
    dz.name AS designer_name, dv.name AS developer_name, ts.name AS tester_name,
    v.name AS version_name, c.name AS category_name, sp.name AS sprint_name,
    par.subject AS parent_subject, p.identifier || '-' || par.number AS parent_key,
    (SELECT COUNT(*) FROM work_packages ch WHERE ch.parent_id = wp.id) AS children_count,
    (SELECT COALESCE(SUM(te.hours), 0) FROM time_entries te WHERE te.wp_id = wp.id) AS spent_hours,
    -- not in a sprint now: the sprint it last came out of (from its history), shown as "from SPR-3"
    CASE WHEN wp.sprint_id IS NULL THEN (SELECT CAST(json_extract(j.changes, '$.sprint_id[0]') AS INTEGER) FROM journals j
      WHERE j.wp_id = wp.id AND j.changes LIKE '%"sprint_id"%' ORDER BY j.id DESC LIMIT 1) END AS from_sprint_id
  FROM work_packages wp
  JOIN projects p ON p.id = wp.project_id
  JOIN types t ON t.id = wp.type_id
  JOIN statuses s ON s.id = wp.status_id
  JOIN priorities pr ON pr.id = wp.priority_id
  LEFT JOIN criticalities cr ON cr.id = wp.criticality_id
  LEFT JOIN users a ON a.id = wp.assignee_id
  LEFT JOIN users rs ON rs.id = wp.responsible_id
  LEFT JOIN users au ON au.id = wp.author_id
  LEFT JOIN users dz ON dz.id = wp.designer_id
  LEFT JOIN users dv ON dv.id = wp.developer_id
  LEFT JOIN users ts ON ts.id = wp.tester_id
  LEFT JOIN versions v ON v.id = wp.version_id
  LEFT JOIN categories c ON c.id = wp.category_id
  LEFT JOIN sprints sp ON sp.id = wp.sprint_id
  LEFT JOIN work_packages par ON par.id = wp.parent_id`;

const SORTS = {
  id: 'wp.id', key: 'p.identifier, wp.number', subject: 'wp.subject COLLATE NOCASE', type: 't.position', status: 's.position',
  priority: 'pr.position', assignee: 'a.name', due_date: 'wp.due_date', start_date: 'wp.start_date',
  updated_at: 'wp.updated_at', created_at: 'wp.created_at', project: 'p.name', version: 'v.name', position: 'wp.position',
  done_ratio: 'wp.done_ratio', estimated_hours: 'wp.estimated_hours',
};

const listParam = (v) => (v === undefined || v === '' ? [] : String(v).split(',').map(s => s.trim()).filter(Boolean));

// One or more projects (ids or identifiers, comma separated); each must be visible.
function projectsParam(req, v) {
  return [...new Set(listParam(v).map(x => { const p = resolveProject(x); need(req, 'wp.view', p.id); return p.id; }))];
}

// Shared filter builder used by list, CSV export, board, gantt and calendar.
export function buildFilter(req, q) {
  const where = [];
  const params = [];
  let projectIds;
  if (listParam(q.project_id).length > 1) {
    projectIds = projectsParam(req, q.project_id);    // several projects (multi-select filter)
  } else if (q.project_id) {
    const p = resolveProject(q.project_id);
    need(req, 'wp.view', p.id);
    projectIds = [p.id];
    if (q.include_subprojects === '1') {
      const kids = all('SELECT id FROM projects WHERE parent_id = ? AND archived = 0', p.id).map(x => x.id)
        .filter(id => can(req, 'wp.view', id));
      projectIds.push(...kids);
    }
  } else {
    projectIds = visibleProjectIds(req, 'wp.view');
  }
  if (!projectIds.length) return { where: '0', params: [] };
  where.push(`wp.project_id IN (${projectIds.map(() => '?').join(',')})`);
  params.push(...projectIds);

  const status = q.status ?? 'open';
  if (status === 'open') where.push('s.is_closed = 0');
  else if (status === 'closed') where.push('s.is_closed = 1');
  else if (status !== 'all') {
    const ids = listParam(status).map(Number).filter(Boolean);
    if (ids.length) { where.push(`wp.status_id IN (${ids.map(() => '?').join(',')})`); params.push(...ids); }
  }
  const inFilter = (col, val) => {
    const vals = listParam(val);
    if (!vals.length) return;
    const parts = [];
    const ids = [];
    for (const v of vals) {
      if (v === 'me') ids.push(req.user.id);
      else if (v === 'none') parts.push(`${col} IS NULL`);
      else if (/^\d+$/.test(v)) ids.push(Number(v));
    }
    if (ids.length) { parts.push(`${col} IN (${ids.map(() => '?').join(',')})`); params.push(...ids); }
    if (parts.length) where.push(`(${parts.join(' OR ')})`);
  };
  inFilter('wp.type_id', q.type_id);
  if (q.location === 'none') where.push('wp.location IS NULL');
  else if (['local', 'staging', 'production', 'external'].includes(q.location)) { where.push('wp.location = ?'); params.push(q.location); }
  inFilter('wp.priority_id', q.priority_id);
  inFilter('wp.criticality_id', q.criticality_id);
  // source: project / ticket / email (comma-separated for several)
  const sources = String(q.source || '').split(',').filter(x => ['project', 'ticket', 'email'].includes(x));
  if (sources.length) { where.push(`wp.source IN (${sources.map(() => '?').join(',')})`); params.push(...sources); }
  inFilter('wp.assignee_id', q.assignee_id);
  if (norm(q.requested_by)) { where.push('LOWER(TRIM(wp.requested_by)) = ?'); params.push(norm(q.requested_by).toLowerCase()); }
  inFilter('wp.responsible_id', q.responsible_id);
  inFilter('wp.author_id', q.author_id);
  inFilter('wp.designer_id', q.designer_id);
  inFilter('wp.developer_id', q.developer_id);
  inFilter('wp.tester_id', q.tester_id);
  inFilter('wp.version_id', q.version_id);
  inFilter('wp.sprint_id', q.sprint_id); // a sprint's id, or 'none' for unpicked (upcoming) tasks
  // stage = Task Board column(s): new, design, develop, testing, closed, rejected (comma separated)
  const stages = String(q.stage || '').split(',').map(x => x.trim()).filter(x => BOARD_COLUMNS.some(c => c.key === x));
  if (stages.length) { where.push(`wp.status_id IN (SELECT id FROM statuses WHERE board_column IN (${stages.map(() => '?').join(',')}))`); params.push(...stages); }
  if (q.module === 'none') where.push("TRIM(COALESCE(wp.module, '')) = ''");
  else if (norm(q.module)) { where.push('LOWER(TRIM(wp.module)) = ?'); params.push(norm(q.module).toLowerCase()); }
  // tasks in a current / planned (future) / ended (completed) sprint, or in any sprint
  if (q.sprint_state === 'any') where.push('wp.sprint_id IS NOT NULL');
  else if (q.sprint_state === 'planned') { where.push('wp.sprint_id IN (SELECT id FROM sprints WHERE ended_at IS NULL AND start_date > ?)'); params.push(todayISO()); }
  else if (q.sprint_state === 'current') { where.push('wp.sprint_id IN (SELECT id FROM sprints WHERE ended_at IS NULL AND start_date <= ? AND end_date >= ?)'); params.push(todayISO(), todayISO()); }
  else if (q.sprint_state === 'ended') { where.push('wp.sprint_id IN (SELECT id FROM sprints WHERE ended_at IS NOT NULL OR end_date < ?)'); params.push(todayISO()); }
  inFilter('wp.category_id', q.category_id);
  if (q.parent_id === 'none') where.push('wp.parent_id IS NULL');
  else inFilter('wp.parent_id', q.parent_id);
  if (q.watched === '1') { where.push('wp.id IN (SELECT wp_id FROM wp_watchers WHERE user_id = ?)'); params.push(req.user.id); }
  if (q.involved === '1') {
    where.push('(wp.assignee_id = ? OR wp.responsible_id = ? OR wp.author_id = ? OR wp.designer_id = ? OR wp.developer_id = ? OR wp.tester_id = ?)');
    params.push(...Array(6).fill(req.user.id));
  }
  if (q.overdue === '1') { where.push('wp.due_date < ? AND s.is_closed = 0'); params.push(todayISO()); }
  if (q.due_from) { where.push('wp.due_date >= ?'); params.push(q.due_from); }
  if (q.due_to) { where.push('wp.due_date <= ?'); params.push(q.due_to); }
  // overlapping a date window (calendar / gantt)
  if (q.from && q.to) {
    where.push('COALESCE(wp.start_date, wp.due_date) <= ? AND COALESCE(wp.due_date, wp.start_date) >= ?');
    params.push(q.to, q.from);
  }
  if (q.has_dates === '1') where.push('(wp.start_date IS NOT NULL OR wp.due_date IS NOT NULL)');
  if (q.updated_since) { where.push('wp.updated_at >= ?'); params.push(q.updated_since); }
  if (q.q) {
    const term = String(q.q).trim();
    const keyMatch = term.match(/^([A-Za-z][A-Za-z0-9]*)-(\d+)$/);
    if (keyMatch) {
      where.push('(p.identifier = ? COLLATE NOCASE AND wp.number = ?)');
      params.push(keyMatch[1], Number(keyMatch[2]));
    } else if (/^#?\d+$/.test(term)) {
      where.push('(wp.id = ? OR wp.number = ? OR wp.subject LIKE ?)');
      params.push(Number(term.replace('#', '')), Number(term.replace('#', '')), `%${term}%`);
    } else {
      where.push('(wp.subject LIKE ? OR wp.description LIKE ?)');
      params.push(`%${term}%`, `%${term}%`);
    }
  }
  return { where: where.join(' AND '), params };
}

function orderBy(sort) {
  const parts = listParam(sort || 'id:desc').map(s => {
    const [f, d] = s.split(':');
    const col = SORTS[f];
    if (!col) return null;
    const dir = d === 'asc' ? 'ASC' : 'DESC';
    // nulls last for dates/names
    return col.split(',').map(c => `${c.trim()} IS NULL, ${c.trim()} ${dir}`).join(', ');
  }).filter(Boolean);
  return parts.length ? parts.join(', ') + ', wp.id DESC' : 'wp.id DESC';
}

r.get('/work-packages', (req, res) => {
  const { where, params } = buildFilter(req, req.query);
  const limit = Math.min(Number(req.query.limit) || 200, 2000);
  const offset = Number(req.query.offset) || 0;
  const total = get(`SELECT COUNT(*) AS n FROM work_packages wp JOIN projects p ON p.id = wp.project_id
                     JOIN statuses s ON s.id = wp.status_id WHERE ${where}`, ...params).n;
  const rows = all(`${BASE_SELECT} WHERE ${where} ORDER BY ${orderBy(req.query.sort)} LIMIT ? OFFSET ?`, ...params, limit, offset);
  let relations = [];
  if (req.query.with_relations === '1' && rows.length) {
    const ids = rows.map(x => x.id);
    const ph = ids.map(() => '?').join(',');
    relations = all(`SELECT * FROM wp_relations WHERE from_id IN (${ph}) AND to_id IN (${ph})`, ...ids, ...ids);
  }
  res.json({ total, rows, relations });
});

// ---------- Kanban board (New / Picked / In-Progress / Testing / Closed) ----------
export const BOARD_COLUMNS = [
  { key: 'new', name: 'New', color: '#8FD9C4' },
  { key: 'design', name: 'Picked', color: '#B79BDB' },
  { key: 'develop', name: 'In-Progress', color: '#5BC8DE' },
  { key: 'testing', name: 'Testing', color: '#F39219' },
  { key: 'closed', name: 'Close', color: '#7D8796' },
  { key: 'rejected', name: 'Reject', color: '#C25B6B' },
];

r.get('/board', (req, res) => {
  const q = req.query;
  const DATE = /^\d{4}-\d{2}-\d{2}$/;
  if (!/^\d+$/.test(q.sprint_id || '') && (!DATE.test(q.from || '') || !DATE.test(q.to || ''))) fail(400, 'Choose a date range.');
  if (q.from && q.to && q.from > q.to) fail(400, 'The start of the range must be before its end.');
  const projectIds = q.project_id ? projectsParam(req, q.project_id) : visibleProjectIds(req, 'wp.view');
  const statuses = all('SELECT id, name, color, board_column, is_closed, position FROM statuses ORDER BY position, id');
  const columns = BOARD_COLUMNS.map(c => ({ ...c, statuses: statuses.filter(st => st.board_column === c.key) }));
  // helpdesk tickets in a first "Tickets" column: company-wide board only, for people allowed to see it
  // ("See the Tickets column on the Task Board"; administrators always). Opening a ticket (the Ticket Board) still
  // needs "Enable Ticket Board"; others see a read-only summary.
  const tickets = !q.project_id && (req.user.is_admin || can(req, 'board.tickets')) ? boardTickets(req, q.assignee_id) : null;
  const can_convert = !!tickets && can(req, 'tickets.edit');
  const can_open_tickets = can(req, 'tickets.view');
  if (!projectIds.length) return res.json({ columns, rows: [], tickets, can_convert, can_open_tickets });
  const where = [`wp.project_id IN (${projectIds.map(() => '?').join(',')})`];
  const params = [...projectIds];
  const sprintId = /^\d+$/.test(q.sprint_id || '') ? Number(q.sprint_id) : null;
  if (sprintId) { where.push('wp.sprint_id = ?'); params.push(sprintId); } // a sprint: all its tasks, whatever their dates
  // dated work overlapping the range; undated work that is still open, or was closed/changed in the range
  else where.push(`(
    ((wp.start_date IS NOT NULL OR wp.due_date IS NOT NULL)
       AND COALESCE(wp.start_date, wp.due_date) <= ? AND COALESCE(wp.due_date, wp.start_date) >= ?)
    OR (wp.start_date IS NULL AND wp.due_date IS NULL
       AND ((s.is_closed = 0 AND ? = 1) OR date(wp.updated_at) BETWEEN ? AND ?))
    OR (s.is_closed = 0 AND COALESCE(wp.due_date, wp.start_date) < ?)
  )`);
  // (the last line: open work that is overdue stays on the board until it is done)
  if (!sprintId) params.push(q.to, q.from, q.undated === '0' ? 0 : 1, q.from, q.to, q.from);
  // filters take one value or several (comma separated; requestors separated by |)
  const many = (v, sep = ',') => String(v || '').split(sep).map(x => x.trim()).filter(Boolean);
  const anyOf = (parts) => { if (parts.length) where.push(`(${parts.join(' OR ')})`); };
  { // Team Member: me, none (unassigned) or people
    const parts = [];
    for (const a of many(q.assignee_id)) {
      if (a === 'me') { parts.push('wp.assignee_id = ?'); params.push(req.user.id); }
      else if (a === 'none') parts.push('wp.assignee_id IS NULL');
      else if (/^\d+$/.test(a)) { parts.push('wp.assignee_id = ?'); params.push(Number(a)); }
    }
    anyOf(parts);
  }
  { // Requestor
    const names = many(q.requested_by, '|').map(n => norm(n).toLowerCase()).filter(Boolean).slice(0, 50);
    if (names.length) { where.push(`LOWER(TRIM(wp.requested_by)) IN (${names.map(() => '?').join(',')})`); params.push(...names); }
  }
  { const types = many(q.type_id).filter(x => /^\d+$/.test(x)).map(Number);
    if (types.length) { where.push(`wp.type_id IN (${types.map(() => '?').join(',')})`); params.push(...types); } }
  if (q.version_id === 'none') where.push('wp.version_id IS NULL');
  else if (/^\d+$/.test(q.version_id || '')) { where.push('wp.version_id = ?'); params.push(Number(q.version_id)); }
  { const parts = [];
    for (const l of many(q.location)) {
      if (l === 'none') parts.push('wp.location IS NULL');
      else if (['local', 'staging', 'production', 'external'].includes(l)) { parts.push('wp.location = ?'); params.push(l); }
    }
    anyOf(parts); }
  const rows = all(`${BASE_SELECT} WHERE ${where.join(' AND ')}
                    ORDER BY wp.due_date IS NULL, wp.due_date, pr.position DESC, wp.id LIMIT 2000`, ...params)
    .map(w => ({ ...w, can_edit: canEditWp(req, w), can_log: can(req, 'time.log', w.project_id) }));
  // the ticket a task came from
  if (rows.length) {
    const tk = new Map(all(`SELECT wp_id, ticket_no FROM tickets WHERE wp_id IN (${rows.map(w => w.id).join(',')})`).map(x => [x.wp_id, x.ticket_no]));
    for (const w of rows) w.ticket_no = tk.get(w.id) || null;
    // when the current assignee was set: the last assignee change in the activity, else when the task was created
    const ids = rows.map(w => w.id).join(',');
    const assigned = new Map(all(`SELECT wp_id, MAX(created_at) AS at FROM journals WHERE wp_id IN (${ids}) AND changes LIKE '%"assignee_id"%' GROUP BY wp_id`).map(x => [x.wp_id, x.at]));
    for (const w of rows) w.assigned_at = w.assignee_id ? (assigned.get(w.id) || w.created_at) : null;
    // the signed-in person's work timer on each card (play / pause / stop on the board)
    const timers = cardTimers(rows); // the task's timer (the assignee's), shown the same to everyone
    for (const w of rows) w.timer = timers.get(w.id) || null;
  }
  // hours logged on each task within the board's date range
  if (rows.length && q.from && q.to) {
    const inRange = new Map(all(`SELECT wp_id, SUM(hours) AS h FROM time_entries WHERE wp_id IN (${rows.map(() => '?').join(',')})
                                 AND spent_on BETWEEN ? AND ? GROUP BY wp_id`, ...rows.map(w => w.id), q.from, q.to).map(x => [x.wp_id, x.h]));
    for (const w of rows) w.range_hours = inRange.get(w.id) || 0;
  }
  res.json({ columns, rows, tickets, can_convert, can_open_tickets });
});

// ---------- import (administrators): many tasks at once, keeping their own dates, status, source and remarks ----------
// Body: { project_id, rows: [{ ref, subject, description, status_id, priority_id, criticality_id, type_id, source, requested_by,
//          created_on, updated_on, closed_on, remarks: [{ author, body }] }] }. Each row is checked before anything is saved.
const DAY = /^\d{4}-\d{2}-\d{2}$/;
r.post('/admin/import/tasks', (req, res) => {
  if (!req.user.is_admin) fail(403, 'Only administrators can import tasks.');
  const p = resolveProject(req.body.project_id);
  const rows = Array.isArray(req.body.rows) ? req.body.rows : [];
  if (!rows.length || rows.length > 1000) fail(400, 'Send between 1 and 1000 rows.');
  const defType = (get("SELECT id FROM types WHERE name = 'Task'") || get('SELECT id FROM types ORDER BY position LIMIT 1')).id;
  const users = all("SELECT id, name FROM users WHERE status = 'active'");
  const findUser = (name) => {
    const n = String(name || '').trim().toLowerCase();
    if (!n) return null;
    return users.find(u => u.name.toLowerCase() === n) || users.find(u => u.name.toLowerCase().split(/\s+/)[0] === n.split(/\s+/)[0]) || null;
  };
  const clean = rows.map((x, i) => {
    const where = `Row ${x.ref ?? i + 1}`;
    const subject = String(x.subject || '').trim().slice(0, 255);
    if (!subject) fail(400, `${where}: subject is required.`);
    const status = get('SELECT id, is_closed, board_column FROM statuses WHERE id = ?', Number(x.status_id)) || fail(400, `${where}: unknown status.`);
    if (!get('SELECT id FROM priorities WHERE id = ?', Number(x.priority_id))) fail(400, `${where}: unknown priority.`);
    if (x.criticality_id && !get('SELECT id FROM criticalities WHERE id = ?', Number(x.criticality_id))) fail(400, `${where}: unknown criticality.`);
    for (const k of ['created_on', 'updated_on', 'closed_on']) if (x[k] && !DAY.test(x[k])) fail(400, `${where}: ${k} must be YYYY-MM-DD.`);
    if (!x.created_on) fail(400, `${where}: created_on is required.`);
    return {
      ...x, subject, status, priority_id: Number(x.priority_id), criticality_id: x.criticality_id ? Number(x.criticality_id) : null,
      type_id: x.type_id ? Number(x.type_id) : defType, source: ['project', 'ticket', 'email'].includes(x.source) ? x.source : 'project',
      requested_by: String(x.requested_by || '').trim().slice(0, 100) || null,
      remarks: (Array.isArray(x.remarks) ? x.remarks : []).filter(m => String(m?.body || '').trim()),
    };
  });
  const created = tx(() => clean.map(x => {
    const number = nextNumber(p.id);
    const at = `${x.created_on} 04:30:00`; // 10:00 India time
    const upd = `${x.updated_on || x.closed_on || x.created_on} 04:30:00`;
    const pos = get('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM work_packages WHERE project_id = ?', p.id).p;
    const startDay = x.start_date || x.created_on;
    const dueDay = dueDatesOn() ? (x.due_date || dueFor(x.priority_id, startDay) || null) : null;
    const id = run(`INSERT INTO work_packages(project_id, number, type_id, subject, description, status_id, priority_id, criticality_id, author_id, start_date, due_date,
                      source, requested_by, closed_on, done_ratio, position, created_at, updated_at, solution, module, location)
                    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      p.id, number, x.type_id, x.subject, x.description || null, x.status.id, x.priority_id, x.criticality_id, req.user.id, startDay, dueDay,
      x.source, x.requested_by, x.status.is_closed ? (x.closed_on || null) : null, x.status.is_closed ? 100 : 0, pos, at, upd, String(x.solution || '').trim() || null, String(x.module || '').trim().slice(0, 80) || null, ['local', 'staging', 'production', 'external'].includes(x.location) ? x.location : null).id;
    run('INSERT INTO wp_stages(wp_id, stage, user_id, entered_at) VALUES(?,?,?,?)', id, x.status.board_column || 'develop', req.user.id, at);
    run('INSERT INTO journals(wp_id, user_id, notes, changes, created_at) VALUES(?,?,?,?,?)', id, req.user.id,
      x.ref ? `Imported (${x.ref})` : 'Imported', JSON.stringify({ created: [null, true] }), at);
    // remarks from the sheet become comments in the task's Activity, in order, by their author
    x.remarks.forEach((m, j) => {
      const u = findUser(m.author);
      run('INSERT INTO journals(wp_id, user_id, notes, changes, created_at, author_name) VALUES(?,?,?,NULL,?,?)',
        id, u?.id ?? null, String(m.body).trim().slice(0, 5000), `${x.updated_on || x.created_on} 04:3${Math.min(j + 1, 9)}:00`,
        u ? null : String(m.author || '').trim().slice(0, 100) || null);
    });
    return { ref: x.ref, id, key: `${p.identifier}-${number}` };
  }));
  res.status(201).json({ created: created.length, items: created });
});

// ---------- modules of a project ----------
// The list (project_modules) plus how many tasks use each module. ?full=1 also says whether the person may edit the list.
const canEditModules = (req, pid) => !!req.user.is_admin || can(req, 'modules.manage', pid);
export const rememberModule = (projectId, name) => { const n = String(name || '').trim(); if (n) run('INSERT OR IGNORE INTO project_modules(project_id, name) VALUES(?,?)', projectId, n.slice(0, 80)); };
function moduleList(pid) {
  return all(`SELECT m.id, m.name AS module,
      (SELECT COUNT(*) FROM work_packages w WHERE w.project_id = m.project_id AND LOWER(TRIM(w.module)) = LOWER(m.name)) AS n,
      (SELECT COUNT(*) FROM work_packages w JOIN statuses s ON s.id = w.status_id WHERE w.project_id = m.project_id AND LOWER(TRIM(w.module)) = LOWER(m.name) AND s.is_closed = 0) AS open
    FROM project_modules m WHERE m.project_id = ? ORDER BY m.name COLLATE NOCASE`, pid);
}
r.get('/projects/:pid/modules', (req, res) => {
  const p = resolveProject(req.params.pid);
  need(req, 'wp.view', p.id);
  const list = moduleList(p.id);
  if (req.query.full) return res.json({ modules: list, can_edit: canEditModules(req, p.id) });
  res.json(list);
});
const moduleName = (v) => { const n = String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 80); if (!n) fail(400, 'Enter the module name.'); return n; };
r.post('/projects/:pid/modules', (req, res) => {
  const p = resolveProject(req.params.pid);
  if (!canEditModules(req, p.id)) fail(403, 'You cannot change the modules of this project.');
  const name = moduleName(req.body?.name);
  if (get('SELECT id FROM project_modules WHERE project_id = ? AND name = ?', p.id, name)) fail(409, `${name} is already in the list.`);
  run('INSERT INTO project_modules(project_id, name) VALUES(?,?)', p.id, name);
  res.status(201).json(moduleList(p.id));
});
// Rename: the tasks with the old name get the new one. Renaming to a module that exists merges the two.
r.patch('/projects/:pid/modules/:id', (req, res) => {
  const p = resolveProject(req.params.pid);
  if (!canEditModules(req, p.id)) fail(403, 'You cannot change the modules of this project.');
  const m = get('SELECT * FROM project_modules WHERE id = ? AND project_id = ?', Number(req.params.id), p.id) || fail(404, 'Module not found.');
  const name = moduleName(req.body?.name);
  tx(() => {
    const other = get('SELECT id FROM project_modules WHERE project_id = ? AND name = ? AND id <> ?', p.id, name, m.id);
    if (other) run('DELETE FROM project_modules WHERE id = ?', m.id); else run('UPDATE project_modules SET name = ? WHERE id = ?', name, m.id);
    for (const w of all('SELECT id, module FROM work_packages WHERE project_id = ? AND LOWER(TRIM(module)) = LOWER(?)', p.id, m.name)) {
      if (w.module === name) continue;
      run("UPDATE work_packages SET module = ?, updated_at = datetime('now') WHERE id = ?", name, w.id);
      run('INSERT INTO journals(wp_id, user_id, notes, changes) VALUES(?,?,?,?)', w.id, req.user.id, null, JSON.stringify({ module: [w.module, name] }));
    }
  });
  res.json(moduleList(p.id));
});
// Remove from the list; the tasks that used it are left without a module.
r.delete('/projects/:pid/modules/:id', (req, res) => {
  const p = resolveProject(req.params.pid);
  if (!canEditModules(req, p.id)) fail(403, 'You cannot change the modules of this project.');
  const m = get('SELECT * FROM project_modules WHERE id = ? AND project_id = ?', Number(req.params.id), p.id) || fail(404, 'Module not found.');
  tx(() => {
    for (const w of all('SELECT id, module FROM work_packages WHERE project_id = ? AND LOWER(TRIM(module)) = LOWER(?)', p.id, m.name)) {
      run("UPDATE work_packages SET module = NULL, updated_at = datetime('now') WHERE id = ?", w.id);
      run('INSERT INTO journals(wp_id, user_id, notes, changes) VALUES(?,?,?,?)', w.id, req.user.id, `Module "${m.name}" was removed from the project.`, JSON.stringify({ module: [w.module, null] }));
    }
    run('DELETE FROM project_modules WHERE id = ?', m.id);
  });
  res.json(moduleList(p.id));
});

r.get('/work-packages/export.csv', (req, res) => {
  const { where, params } = buildFilter(req, req.query);
  const rows = all(`${BASE_SELECT} WHERE ${where} ORDER BY ${orderBy(req.query.sort)} LIMIT 10000`, ...params);
  // the tasks matching the list's filters (all tasks when there are none), with their details
  const cols = [['key', 'ID'], ['project_name', 'Project'], ['type_name', 'Type'], ['subject', 'Subject'], ['module', 'Module'],
    ['description', 'Problem'], ['solution', 'Solution'], ['board_column', 'Stage'], ['status_name', 'Status'], ['priority_name', 'Priority'],
    ['location', 'Location'], ['assignee_name', 'Assignee'], ['requested_by', 'Requester'], ['source', 'Source'],
    ['designer_name', 'Designer'], ['developer_name', 'Developer'], ['tester_name', 'Tester'], ['sprint_name', 'Sprint'], ['version_name', 'Version'], ['parent_key', 'Parent'],
    ['start_date', 'Start date'], ['due_date', 'Due date'], ['closed_on', 'Closed on'], ['estimated_hours', 'Estimated hours'], ['spent_hours', 'Spent hours'],
    ['author_name', 'Created by'], ['created_at', 'Created'], ['updated_at', 'Updated']];
  const LABEL = {
    board_column: { new: 'New', design: 'Picked', develop: 'In-Progress', testing: 'Testing', closed: 'Close', rejected: 'Reject' },
    location: { local: 'On Local', staging: 'On Staging', production: 'On Production', external: 'On External' },
    source: { project: 'Project', ticket: 'Ticket', email: 'Email' },
  };
  const val = (r1, k) => (k === 'sprint_name' ? (r1.sprint_id ? `SPR-${r1.sprint_id} ${r1.sprint_name}` : 'Unpicked') : LABEL[k] ? LABEL[k][r1[k]] ?? r1[k] : r1[k]);
  const esc = (v) => { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const csv = [cols.map(c => c[1]).join(','), ...rows.map(r1 => cols.map(c => esc(val(r1, c[0]))).join(','))].join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  const name = req.query.file === 'upcoming' ? 'upcoming-tasks' : /^\d+$/.test(req.query.sprint_id || '') ? `sprint-${req.query.sprint_id}-tasks` : 'work-packages';
  res.setHeader('Content-Disposition', `attachment; filename="${name}-${todayISO()}.csv"`);
  res.send('﻿' + csv);
});

export function loadWp(id) {
  return get(`${BASE_SELECT} WHERE wp.id = ?`, id) || fail(404, 'Task not found.');
}

export function canEditWp(req, wp) {
  if (can(req, 'wp.edit', wp.project_id)) return true;
  if (can(req, 'wp.edit_own', wp.project_id)) {
    const me = req.user.id;
    return [wp.assignee_id, wp.author_id, wp.responsible_id, wp.designer_id, wp.developer_id, wp.tester_id].includes(me);
  }
  return false;
}

function checkMemberOrNull(projectId, userId, label) {
  if (userId == null) return null;
  const u = get("SELECT id FROM users WHERE id = ? AND status = 'active'", userId);
  if (!u) fail(400, `${label} must be an active user.`);
  return u.id;
}

// Someone assigned to a task must be able to see it: add them to the project if needed.
function ensureMember(projectId, userId) {
  if (!userId || get('SELECT 1 AS x FROM project_members WHERE project_id = ? AND user_id = ?', projectId, userId)) return;
  // their own role (Administration → Users / Teams page), else a developer role
  const own = parseList(get('SELECT role_ids FROM users WHERE id = ?', userId)?.role_ids).map(Number)
    .find(id => get("SELECT 1 AS x FROM roles WHERE id = ? AND scope = 'project'", id));
  const role = own ? { id: own } : (get("SELECT id FROM roles WHERE scope = 'project' AND name IN ('Backend Developer', 'Developer') ORDER BY name = 'Backend Developer' DESC")
    || get("SELECT id FROM roles WHERE scope = 'project' ORDER BY position LIMIT 1"));
  run('INSERT OR IGNORE INTO project_members(project_id, user_id, role_id) VALUES(?,?,?)', projectId, userId, role.id);
}

const URL_RE = /^https?:\/\/[^\s]+$/i;
function cleanLink(l) {
  let url = String(l?.url ?? l ?? '').trim();
  if (!url) return null;
  // only web links; reject other schemes such as javascript: or file:
  if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(url) && !/^https?:\/\//i.test(url)) fail(400, 'Only web links starting with http:// or https:// can be added.');
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  if (!URL_RE.test(url)) fail(400, `“${url}” is not a valid web link.`);
  return { url: url.slice(0, 2000), title: l?.title ? String(l.title).trim().slice(0, 200) || null : null };
}
export function addLinks(wpId, links, userId) {
  for (const l of (links || []).map(cleanLink).filter(Boolean)) {
    run('INSERT INTO wp_links(wp_id, url, title, created_by) VALUES(?,?,?,?)', wpId, l.url, l.title, userId);
  }
}

function validateRefs(projectId, f, wpId = null) {
  if (f.type_id !== undefined && !get('SELECT id FROM types WHERE id = ?', f.type_id)) fail(400, 'Unknown type.');
  if (f.status_id !== undefined && !get('SELECT id FROM statuses WHERE id = ?', f.status_id)) fail(400, 'Unknown status.');
  if (f.priority_id !== undefined && !get('SELECT id FROM priorities WHERE id = ?', f.priority_id)) fail(400, 'Unknown priority.');
  if (f.criticality_id && !get('SELECT id FROM criticalities WHERE id = ?', f.criticality_id)) fail(400, 'Unknown criticality.');
  if (f.version_id && !get('SELECT id FROM versions WHERE id = ? AND project_id = ?', f.version_id, projectId)) fail(400, 'That version belongs to another project.');
  if (f.category_id && !get('SELECT id FROM categories WHERE id = ? AND project_id = ?', f.category_id, projectId)) fail(400, 'That category belongs to another project.');
  if (f.assignee_id !== undefined) f.assignee_id = checkMemberOrNull(projectId, f.assignee_id, 'Assignee');
  if (f.responsible_id !== undefined) f.responsible_id = checkMemberOrNull(projectId, f.responsible_id, 'Accountable');
  for (const [k, label] of Object.entries(STAGE_LABEL)) if (f[k] !== undefined) f[k] = checkMemberOrNull(projectId, f[k], label);
  if (f.parent_id) {
    const parent = get('SELECT id, project_id FROM work_packages WHERE id = ?', f.parent_id) || fail(400, 'Parent task not found.');
    if (wpId) {
      // prevent cycles
      let cur = parent.id;
      for (let i = 0; cur && i < 100; i++) {
        if (cur === wpId) fail(400, 'A task cannot be placed under one of its own children.');
        cur = get('SELECT parent_id FROM work_packages WHERE id = ?', cur)?.parent_id;
      }
    }
  }
  if (f.start_date && f.due_date && f.start_date > f.due_date) fail(400, 'Finish date must be on or after the start date.');
  if (f.done_ratio != null && (f.done_ratio < 0 || f.done_ratio > 100)) fail(400, '% done must be between 0 and 100.');
  if (f.estimated_hours != null && f.estimated_hours < 0) fail(400, 'Estimated hours cannot be negative.');
}

function readFields(b) {
  return {
    type_id: intOrNull(b.type_id) ?? undefined,
    subject: b.subject !== undefined ? requireText(b.subject, 'Subject') : undefined,
    description: b.description,
    location: b.location === undefined ? undefined : (['local', 'staging', 'production', 'external'].includes(b.location) ? b.location : b.location === null || b.location === '' ? null : fail(400, 'Location must be local, staging, production or external.')),
    module: b.module === undefined ? undefined : (String(b.module || '').trim().replace(/\s+/g, ' ').slice(0, 80) || null),
    solution: b.solution === undefined ? undefined : (String(b.solution || '').trim() || null),
    status_id: intOrNull(b.status_id) ?? undefined,
    priority_id: intOrNull(b.priority_id) ?? undefined,
    criticality_id: intOrNull(b.criticality_id),
    requested_by: b.requested_by === undefined ? undefined : (String(b.requested_by || '').trim().slice(0, 100) || null),
    assignee_id: intOrNull(b.assignee_id),
    responsible_id: intOrNull(b.responsible_id),
    designer_id: intOrNull(b.designer_id),
    developer_id: intOrNull(b.developer_id),
    tester_id: intOrNull(b.tester_id),
    parent_id: intOrNull(b.parent_id),
    version_id: intOrNull(b.version_id),
    sprint_id: intOrNull(b.sprint_id),
    category_id: intOrNull(b.category_id),
    start_date: dateOrNull(b.start_date, 'Start date'),
    due_date: dueDatesOn() ? dateOrNull(b.due_date, 'Finish date') : (b.due_date === undefined ? undefined : null),
    estimated_hours: numOrNull(b.estimated_hours),
    done_ratio: intOrNull(b.done_ratio),
    position: numOrNull(b.position) ?? undefined,
  };
}

// Next per-project number (CRM-1, CRM-2, ...). Robust even if wp_seq was not maintained by an import.
function nextNumber(projectId) {
  const n = get(`SELECT MAX(COALESCE(p.wp_seq, 0), COALESCE((SELECT MAX(number) FROM work_packages WHERE project_id = p.id), 0)) + 1 AS n
                 FROM projects p WHERE p.id = ?`, projectId).n;
  run('UPDATE projects SET wp_seq = ? WHERE id = ?', n, projectId);
  return n;
}

// ---------- Stages: Design / Develop / Testing, each with its own person ----------
export const STAGE_FIELD = { design: 'designer_id', develop: 'developer_id', testing: 'tester_id' };
const STAGE_LABEL = { designer_id: 'Designer', developer_id: 'Developer', tester_id: 'Tester' };
const STAGE_ROLE = { designer_id: 'designer', developer_id: 'developer', tester_id: 'tester' };
const STAGE_NAME = { tickets: 'Ticket', new: 'New', design: 'Picked', develop: 'In-Progress', testing: 'Testing', closed: 'Close', rejected: 'Reject' };
const stageOf = (statusId) => get('SELECT board_column FROM statuses WHERE id = ?', statusId)?.board_column || 'develop';
function enterStage(wpId, stage, userId) {
  run("UPDATE wp_stages SET left_at = datetime('now') WHERE wp_id = ? AND left_at IS NULL", wpId);
  run('INSERT INTO wp_stages(wp_id, stage, user_id) VALUES(?,?,?)', wpId, stage, userId);
}
// Assigning anyone other than yourself to a task needs the assign permission.
function assignsOthers(req, f, wp = {}) {
  return ['assignee_id', 'responsible_id', ...Object.keys(STAGE_LABEL)]
    .some(k => f[k] !== undefined && f[k] != null && f[k] !== (wp[k] ?? null) && f[k] !== req.user.id);
}

const watch = (wpId, userId) => userId && run('INSERT OR IGNORE INTO wp_watchers(wp_id, user_id) VALUES(?,?)', wpId, userId);

export function createWp(req, projectId, body, { journalNote } = {}) {
  need(req, 'wp.create', projectId);
  const f = readFields(body);
  if (!f.subject) fail(400, 'Subject is required.');
  if (assignsOthers(req, f) && !can(req, 'wp.assign', projectId) && !can(req, 'wp.edit', projectId)) fail(403, 'You can only assign work to yourself.');
  f.type_id ??= get('SELECT id FROM types ORDER BY position LIMIT 1').id;
  f.status_id ??= (get('SELECT id FROM statuses WHERE is_default = 1') || get('SELECT id FROM statuses ORDER BY position LIMIT 1')).id;
  f.priority_id ??= (get('SELECT id FROM priorities WHERE is_default = 1') || get('SELECT id FROM priorities ORDER BY position LIMIT 1')).id;
  if (f.criticality_id === undefined) f.criticality_id = get('SELECT id FROM criticalities WHERE is_default = 1')?.id ?? null;
  const t = get('SELECT is_milestone FROM types WHERE id = ?', f.type_id);
  // a task starts the day it is created, and is due after its priority's number of working days (both can be changed)
  if (!t?.is_milestone) {
    if (!f.start_date) f.start_date = f.due_date && f.due_date < todayISO() ? f.due_date : todayISO();
    if (!f.due_date) f.due_date = dueFor(f.priority_id, f.start_date);
  }
  if (t?.is_milestone && f.due_date && !f.start_date) f.start_date = f.due_date;
  if (t?.is_milestone && f.start_date && !f.due_date) f.due_date = f.start_date;
  if (f.sprint_id) {
    const sp = checkSprintMove(req, null, f.sprint_id, projectId);
    if (sp?.version_id && !f.version_id) f.version_id = sp.version_id;
  }
  validateRefs(projectId, f);
  // A task that starts in Design / Develop / Testing goes to that stage's person unless someone else was chosen.
  const stage = stageOf(f.status_id);
  if (!f.assignee_id && f[STAGE_FIELD[stage]]) f.assignee_id = f[STAGE_FIELD[stage]];
  const st = get('SELECT done_ratio FROM statuses WHERE id = ?', f.status_id);
  if (st?.done_ratio != null && f.done_ratio == null) f.done_ratio = st.done_ratio;
  (body.links || []).forEach(cleanLink); // validate before saving anything
  return tx(() => {
    ensureMember(projectId, f.assignee_id);
    ensureMember(projectId, f.responsible_id);
    for (const k of Object.keys(STAGE_LABEL)) ensureMember(projectId, f[k]);
    const number = nextNumber(projectId);
    const pos = get('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM work_packages WHERE project_id = ?', projectId).p;
    const { id } = run(`INSERT INTO work_packages(project_id, number, type_id, subject, description, status_id, priority_id, assignee_id,
        responsible_id, author_id, parent_id, version_id, category_id, start_date, due_date, estimated_hours, done_ratio, position,
        designer_id, developer_id, tester_id, criticality_id, requested_by, solution, module, location, sprint_id)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      projectId, number, f.type_id, f.subject, f.description || null, f.status_id, f.priority_id, f.assignee_id || null,
      f.responsible_id || null, req.user.id, f.parent_id || null, f.version_id || null, f.category_id || null,
      f.start_date || null, f.due_date || null, f.estimated_hours ?? null, f.done_ratio ?? 0, f.position ?? pos,
      f.designer_id || null, f.developer_id || null, f.tester_id || null, f.criticality_id || null, f.requested_by || null, f.solution || null, f.module || null, f.location || null, f.sprint_id || null);
    enterStage(id, stage, req.user.id);
    if (f.module) rememberModule(projectId, f.module);
    if (get('SELECT is_closed FROM statuses WHERE id = ?', f.status_id)?.is_closed) run("UPDATE work_packages SET closed_on = date('now', 'localtime') WHERE id = ?", id);
    run('INSERT INTO journals(wp_id, user_id, notes, changes) VALUES(?,?,?,?)', id, req.user.id, journalNote || null, JSON.stringify({ created: [null, true] }));
    addLinks(id, body.links, req.user.id);
    watch(id, req.user.id); watch(id, f.assignee_id); watch(id, f.responsible_id);
    for (const k of Object.keys(STAGE_LABEL)) watch(id, f[k]);
    const wp = loadWp(id);
    for (const k of Object.keys(STAGE_LABEL)) {
      if (f[k] && f[k] !== f.assignee_id) notify([f[k]], { actorId: req.user.id, projectId, wpId: id, reason: 'stage', message: `${req.user.name} made you the ${STAGE_ROLE[k]} for ${wp.key}: ${wp.subject}` });
    }
    if (f.assignee_id) notify([f.assignee_id], { actorId: req.user.id, projectId, wpId: id, reason: 'assigned', message: `${req.user.name} assigned you ${wp.key}: ${wp.subject}` });
    if (f.responsible_id) notify([f.responsible_id], { actorId: req.user.id, projectId, wpId: id, reason: 'accountable', message: `${req.user.name} made you accountable for ${wp.key}: ${wp.subject}` });
    notify(mentionedUserIds(f.description), { actorId: req.user.id, projectId, wpId: id, reason: 'mentioned', message: `${req.user.name} mentioned you in ${wp.key}: ${wp.subject}` });
    return wp;
  });
}

r.post('/work-packages', (req, res) => {
  const p = resolveProject(req.body.project_id);
  if (p.archived) fail(400, 'This project is archived.');
  res.status(201).json(createWp(req, p.id, req.body));
});

r.get('/work-packages/:id', (req, res) => {
  const wp = loadWp(req.params.id);
  need(req, 'wp.view', wp.project_id);
  const children = all(`${BASE_SELECT} WHERE wp.parent_id = ? ORDER BY wp.position, wp.id`, wp.id);
  const relations = all(`
    SELECT rel.id, rel.type, rel.from_id, rel.to_id,
      CASE WHEN rel.from_id = ? THEN 'out' ELSE 'in' END AS direction,
      o.id AS other_id, op.identifier || '-' || o.number AS other_key, o.subject AS other_subject,
      os.name AS other_status, os.color AS other_status_color, os.is_closed AS other_closed
    FROM wp_relations rel
    JOIN work_packages o ON o.id = CASE WHEN rel.from_id = ? THEN rel.to_id ELSE rel.from_id END
    JOIN projects op ON op.id = o.project_id JOIN statuses os ON os.id = o.status_id
    WHERE rel.from_id = ? OR rel.to_id = ?`, wp.id, wp.id, wp.id, wp.id);
  const journals = all(`SELECT j.*, COALESCE(u.name, j.author_name) AS user_name FROM journals j LEFT JOIN users u ON u.id = j.user_id
                        WHERE j.wp_id = ? ORDER BY j.created_at, j.id`, wp.id);
  const watchers = all('SELECT u.id, u.name FROM wp_watchers w JOIN users u ON u.id = w.user_id WHERE w.wp_id = ? ORDER BY u.name', wp.id);
  const attachments = all(`SELECT a.*, u.name AS uploaded_by_name FROM attachments a LEFT JOIN users u ON u.id = a.uploaded_by
                           WHERE a.container_type = 'wp' AND a.container_id = ? ORDER BY a.created_at`, wp.id);
  const links = all(`SELECT l.*, u.name AS created_by_name FROM wp_links l LEFT JOIN users u ON u.id = l.created_by
                     WHERE l.wp_id = ? ORDER BY l.id`, wp.id);
  const time = all(`SELECT te.*, u.name AS user_name FROM time_entries te JOIN users u ON u.id = te.user_id
                    WHERE te.wp_id = ? ORDER BY te.spent_on DESC, te.id DESC`, wp.id);
  const meetings = all(`SELECT m.id, m.title, m.starts_at FROM meetings m WHERE m.id IN (
                          SELECT meeting_id FROM meeting_agenda_items WHERE wp_id = ? UNION SELECT meeting_id FROM meeting_actions WHERE wp_id = ?)
                        ORDER BY m.starts_at DESC`, wp.id, wp.id);
  const stages = all(`SELECT s.stage, s.entered_at, s.left_at, s.user_id, u.name AS user_name FROM wp_stages s
                      LEFT JOIN users u ON u.id = s.user_id WHERE s.wp_id = ? ORDER BY s.entered_at, s.id`, wp.id);
  const stage_hours = Object.fromEntries(all(`SELECT activity, SUM(hours) AS hours FROM time_entries WHERE wp_id = ? GROUP BY activity`, wp.id)
    .map(x => [x.activity, x.hours]));
  const ancestors = [];
  let cur = wp.parent_id;
  for (let i = 0; cur && i < 20; i++) {
    const a = get(`SELECT wp.id, wp.parent_id, wp.subject, p.identifier || '-' || wp.number AS key FROM work_packages wp
                   JOIN projects p ON p.id = wp.project_id WHERE wp.id = ?`, cur);
    if (!a) break;
    ancestors.unshift(a);
    cur = a.parent_id;
  }
  const ticket = get('SELECT id, ticket_no, status FROM tickets WHERE wp_id = ? ORDER BY id LIMIT 1', wp.id) || null;
  // a ticket that came by email: its whole original email ("View full email" on the task too)
  if (ticket) { ticket.email = get('SELECT id, size_bytes FROM ticket_emails WHERE ticket_id = ? AND message_id IS NULL ORDER BY id LIMIT 1', ticket.id) || null; delete ticket.id; }
  const sprint = wp.sprint_id ? get('SELECT * FROM sprints WHERE id = ?', wp.sprint_id) : null;
  res.json({
    ...wp, children, relations, journals, watchers, attachments, links, time, meetings, ancestors, stages, stage_hours, max_files: 5, ticket, sprint_state: sprintState(sprint),
    timer: taskTimer(wp), // the assignee's timer, shown the same to everyone; only the assignee controls it
    // Spent per person (current assignee and anyone who worked on it before), most hours first
    spent_by: all(`SELECT te.user_id, u.name AS user_name, ROUND(SUM(te.hours), 2) AS hours FROM time_entries te JOIN users u ON u.id = te.user_id
                   WHERE te.wp_id = ? GROUP BY te.user_id ORDER BY hours DESC`, wp.id),
    // hours per day and person (newest day first), so the split of Spent across days is visible
    spent_daily: all(`SELECT te.spent_on AS day, te.user_id, u.name AS user_name, ROUND(SUM(te.hours), 2) AS hours FROM time_entries te JOIN users u ON u.id = te.user_id
                      WHERE te.wp_id = ? GROUP BY te.spent_on, te.user_id ORDER BY te.spent_on DESC, hours DESC`, wp.id),
    today: istDay(Date.now()), // IST date, to add a running timer's time to today's row
    ...assignmentInfo(wp), carry_from: carryFrom(wp),
    can: {
      edit: canEditWp(req, wp), assign: can(req, 'wp.assign', wp.project_id) || can(req, 'wp.edit', wp.project_id),
      delete: can(req, 'wp.delete', wp.project_id), comment: can(req, 'wp.comment', wp.project_id),
      log_time: can(req, 'time.log', wp.project_id), upload: can(req, 'files.upload', wp.project_id),
      create: can(req, 'wp.create', wp.project_id), open_ticket: can(req, 'tickets.view'),
    },
    watching: watchers.some(w => w.id === req.user.id),
  });
});

const TRACKED = ['type_id', 'subject', 'location', 'module', 'description', 'solution', 'status_id', 'priority_id', 'criticality_id', 'requested_by', 'assignee_id', 'responsible_id', 'parent_id',
  'version_id', 'sprint_id', 'category_id', 'start_date', 'due_date', 'estimated_hours', 'done_ratio', 'designer_id', 'developer_id', 'tester_id'];

export function updateWp(req, wp, body) {
  // changing only the sprint is open to everyone who can see the task (Sprint Board drag and drop, task page)
  const sprintOnly = Object.keys(body || {}).every(k => ['sprint_id', 'lock_version'].includes(k)) && body.sprint_id !== undefined;
  if (sprintOnly) need(req, 'wp.view', wp.project_id);
  else if (!canEditWp(req, wp)) fail(403, 'You do not have permission to edit this task.');
  const f = readFields(body);
  let projectId = wp.project_id;
  if (body.project_id && Number(body.project_id) !== wp.project_id) {
    // move to another project
    const target = resolveProject(body.project_id);
    need(req, 'wp.create', target.id);
    need(req, 'wp.edit', wp.project_id);
    projectId = target.id;
    f.version_id = null; f.category_id = null;
    if (!body.parent_id) f.parent_id = null;
  }
  if (assignsOthers(req, f, wp) && !can(req, 'wp.assign', wp.project_id) && !can(req, 'wp.edit', wp.project_id)) fail(403, 'You can only assign work to yourself.');
  // moving the task to another project takes it out of its sprint (a sprint holds one project's tasks)
  if (projectId !== wp.project_id && wp.sprint_id && f.sprint_id === undefined) f.sprint_id = null;
  if (f.sprint_id !== undefined && (f.sprint_id ?? null) !== (wp.sprint_id ?? null)) {
    const sp = checkSprintMove(req, wp.sprint_id, f.sprint_id, projectId);
    if (sp?.version_id && f.version_id === undefined) f.version_id = sp.version_id; // a task in a sprint goes into the sprint's version
  }
  validateRefs(projectId, f, wp.id);
  // choosing a priority sets the due date from its working days (counted from the start date, or the day it was created);
  // changing the due date by hand never changes the priority
  if (f.priority_id !== undefined && f.priority_id !== wp.priority_id && f.due_date === undefined && !wp.is_milestone) {
    const start = f.start_date ?? wp.start_date ?? String(wp.created_at).slice(0, 10);
    const due = dueFor(f.priority_id, start);
    if (due) { f.due_date = due; if (!wp.start_date && f.start_date === undefined) f.start_date = start; }
    else if (noTimeline(f.priority_id) || !dueDatesOn()) f.due_date = null; // P0 - Not Required (or due dates off): no timeline
  }
  // Moving into Design / Develop / Testing hands the task to that stage's person (unless the assignee was chosen in the same change).
  // Changing the person of the current stage moves the task to them if it was with the previous person.
  const oldStage = wp.board_column || 'develop';
  const newStage = f.status_id ? stageOf(f.status_id) : oldStage;
  const stageField = STAGE_FIELD[newStage];
  let autoAssigned = false;
  if (stageField && f.assignee_id === undefined) {
    const person = f[stageField] !== undefined ? f[stageField] : wp[stageField];
    const handover = newStage !== oldStage
      || (f[stageField] !== undefined && f[stageField] !== wp[stageField] && (wp.assignee_id == null || wp.assignee_id === wp[stageField]));
    if (handover && person && person !== wp.assignee_id) { f.assignee_id = person; autoAssigned = true; }
  }
  const start = f.start_date !== undefined ? f.start_date : wp.start_date;
  const due = f.due_date !== undefined ? f.due_date : wp.due_date;
  if (start && due && start > due) fail(400, 'Finish date must be on or after the start date.');
  if (f.status_id && f.status_id !== wp.status_id && f.done_ratio === undefined) {
    const st = get('SELECT done_ratio FROM statuses WHERE id = ?', f.status_id);
    if (st?.done_ratio != null) f.done_ratio = st.done_ratio;
  }
  const changes = {};
  for (const k of TRACKED) if (f[k] !== undefined && (f[k] ?? null) !== (wp[k] ?? null)) changes[k] = [wp[k] ?? null, f[k] ?? null];
  const set = { ...f };
  if (projectId !== wp.project_id) { set.project_id = projectId; changes.project_id = [wp.project_id, projectId]; }
  const keys = Object.keys(set).filter(k => set[k] !== undefined);
  return tx(() => {
    if (changes.assignee_id) ensureMember(projectId, changes.assignee_id[1]);
    if (changes.responsible_id) ensureMember(projectId, changes.responsible_id[1]);
    for (const k of Object.keys(STAGE_LABEL)) if (changes[k]) ensureMember(projectId, changes[k][1]);
    if (keys.length) {
      if (projectId !== wp.project_id) {
        set.number = nextNumber(projectId);
        keys.push('number');
      }
      run(`UPDATE work_packages SET ${keys.map(k => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`, ...keys.map(k => set[k]), wp.id);
      if (set.module) rememberModule(projectId, set.module);
    }
    // reassigned: the previous person's timer stops and their hours are recorded; the new assignee starts their own
    if (changes.assignee_id) stopTimersOfOthers(wp.id, changes.assignee_id[1]);
    // closed on: set when the task reaches a closed status, cleared when it is reopened
    if (changes.status_id) {
      const nowClosed = !!get('SELECT is_closed FROM statuses WHERE id = ?', changes.status_id[1])?.is_closed;
      if (nowClosed && !wp.is_closed) run("UPDATE work_packages SET closed_on = date('now', 'localtime') WHERE id = ?", wp.id);
      if (nowClosed) stopTimersForTask(wp.id); // closing a task stops its work timers and records the hours
      if (!nowClosed && wp.is_closed) {
        run('UPDATE work_packages SET closed_on = NULL WHERE id = ?', wp.id);
        reopenTimersForTask(wp.id); // reopened: the timers go back to Paused, ready to Resume
      }
    }
    const note = body.notes ? String(body.notes) : null;
    const meaningful = Object.keys(changes).filter(k => k !== 'position');
    if (meaningful.length || note) {
      run('INSERT INTO journals(wp_id, user_id, notes, changes) VALUES(?,?,?,?)', wp.id, req.user.id, note,
        meaningful.length ? JSON.stringify(Object.fromEntries(meaningful.map(k => [k, changes[k]]))) : null);
    }
    if (newStage !== oldStage) enterStage(wp.id, newStage, req.user.id);
    const fresh = loadWp(wp.id);
    if (changes.assignee_id && changes.assignee_id[1]) {
      watch(wp.id, changes.assignee_id[1]);
      notify([changes.assignee_id[1]], { actorId: req.user.id, projectId, wpId: wp.id, reason: 'assigned', message: autoAssigned
        ? `${fresh.key} is now ${STAGE_NAME[newStage]} and with you (${req.user.name} moved it): ${fresh.subject}`
        : `${req.user.name} assigned you ${fresh.key}: ${fresh.subject}` });
    }
    for (const k of Object.keys(STAGE_LABEL)) {
      const to = changes[k]?.[1];
      if (!to) continue;
      watch(wp.id, to);
      if (to !== changes.assignee_id?.[1]) notify([to], { actorId: req.user.id, projectId, wpId: wp.id, reason: 'stage', message: `${req.user.name} made you the ${STAGE_ROLE[k]} for ${fresh.key}: ${fresh.subject}` });
    }
    if (changes.responsible_id && changes.responsible_id[1]) {
      watch(wp.id, changes.responsible_id[1]);
      notify([changes.responsible_id[1]], { actorId: req.user.id, projectId, wpId: wp.id, reason: 'accountable', message: `${req.user.name} made you accountable for ${fresh.key}: ${fresh.subject}` });
    }
    if (changes.status_id || note) {
      const watchers = all('SELECT user_id FROM wp_watchers WHERE wp_id = ?', wp.id).map(x => x.user_id);
      const msg = changes.status_id ? `${req.user.name} moved ${fresh.key} to ${fresh.status_name}` : `${req.user.name} commented on ${fresh.key}: ${fresh.subject}`;
      notify(watchers, { actorId: req.user.id, projectId, wpId: wp.id, reason: changes.status_id ? 'status' : 'commented', message: msg });
    }
    const mentioned = [...mentionedUserIds(note), ...(changes.description ? mentionedUserIds(f.description) : [])];
    notify(mentioned, { actorId: req.user.id, projectId, wpId: wp.id, reason: 'mentioned', message: `${req.user.name} mentioned you in ${fresh.key}: ${fresh.subject}` });
    // closing a task solves its tickets (rejecting it does not: the ticket stays for the support team to answer)
    if (changes.status_id && fresh.is_closed && !wp.is_closed && fresh.board_column !== 'rejected') solveLinkedTickets(req, fresh);
    return fresh;
  });
}

r.patch('/work-packages/:id', (req, res) => {
  const wp = loadWp(req.params.id);
  res.json(updateWp(req, wp, req.body));
});

r.patch('/work-packages-bulk', (req, res) => {
  const ids = (req.body.ids || []).map(Number).filter(Boolean);
  if (!ids.length) fail(400, 'Select at least one task.');
  const allowed = ['status_id', 'priority_id', 'criticality_id', 'assignee_id', 'responsible_id', 'version_id', 'type_id', 'due_date', 'start_date', 'done_ratio',
    'designer_id', 'developer_id', 'tester_id', 'sprint_id'];
  const changes = Object.fromEntries(Object.entries(req.body.changes || {}).filter(([k]) => allowed.includes(k) && (k !== 'due_date' || dueDatesOn())));
  if (!Object.keys(changes).length) fail(400, 'Choose what to change.');
  let updated = 0;
  tx(() => { for (const id of ids) { updateWp(req, loadWp(id), changes); updated++; } });
  res.json({ updated });
});

// Who gave the task to its current assignee, and when (the last assignee change in its history; else its creation).
function assignmentInfo(wp) {
  if (!wp.assignee_id) return { assigned_at: null, assigned_by_id: null, assigned_by_name: null };
  const j = get(`SELECT j.created_at, j.user_id, u.name FROM journals j LEFT JOIN users u ON u.id = j.user_id
    WHERE j.wp_id = ? AND j.changes LIKE '%"assignee_id"%' AND CAST(json_extract(j.changes, '$.assignee_id[1]') AS INTEGER) = ? ORDER BY j.id DESC LIMIT 1`, wp.id, wp.assignee_id);
  if (j) return { assigned_at: j.created_at, assigned_by_id: j.user_id, assigned_by_name: j.name };
  const a = get('SELECT id, name FROM users WHERE id = ?', wp.author_id);
  return { assigned_at: wp.created_at, assigned_by_id: a?.id || null, assigned_by_name: a?.name || null };
}
// Carry Forward: the task moved here from an earlier sprint (its last sprint change went from one sprint to another).
function carryFrom(wp) {
  if (!wp.sprint_id) return null;
  const j = get(`SELECT CAST(json_extract(changes, '$.sprint_id[0]') AS INTEGER) AS old, CAST(json_extract(changes, '$.sprint_id[1]') AS INTEGER) AS cur
    FROM journals WHERE wp_id = ? AND changes LIKE '%"sprint_id"%' ORDER BY id DESC LIMIT 1`, wp.id);
  if (!j?.old || j.cur !== wp.sprint_id || j.old === wp.sprint_id) return null;
  const s = get('SELECT id, name FROM sprints WHERE id = ?', j.old);
  return { id: j.old, name: s?.name || null };
}

// Work timer for the signed-in person on this task: { action: 'start' | 'pause' | 'resume' | 'stop' }
r.post('/work-packages/:id/timer', (req, res) => {
  const wp = loadWp(req.params.id);
  if (!can(req, 'time.log', wp.project_id) && !canEditWp(req, wp)) fail(403, 'You need "Log own time" in this project to use the timer.');
  const action = String(req.body.action || '');
  if (wp.is_closed && (action === 'start' || action === 'resume')) fail(400, 'This task is closed. Reopen it to start the timer.');
  const fn = { start: startTimer, pause: pauseTimer, resume: resumeTimer, stop: stopTimer }[action] || fail(400, 'Unknown timer action.');
  // Only the person the task is assigned to runs its timer. An unassigned task can be started by anyone who may log
  // time on it, and starting it assigns the task to them. (Pause / Stop of a timer someone already has always works.)
  let autoAssigned = false;
  if (action === 'start' || action === 'resume') {
    if (wp.assignee_id && wp.assignee_id !== req.user.id) {
      const who = get('SELECT name FROM users WHERE id = ?', wp.assignee_id)?.name || 'someone else';
      fail(403, `${wp.key} is assigned to ${who}. Only they can start its timer.`);
    }
    autoAssigned = !wp.assignee_id;
  }
  tx(() => {
    if (autoAssigned) {
      run("UPDATE work_packages SET assignee_id = ?, updated_at = datetime('now') WHERE id = ?", req.user.id, wp.id);
      run('INSERT INTO journals(wp_id, user_id, notes, changes) VALUES(?,?,?,?)', wp.id, req.user.id, null, JSON.stringify({ assignee_id: [null, req.user.id] }));
      watch(wp.id, req.user.id);
    }
    fn(wp, req.user.id);
  });
  res.json({ timer: timerView(activeTimer(wp.id, req.user.id) || lastTimer(wp.id, req.user.id)), assigned_to_me: autoAssigned });
});

r.delete('/work-packages/:id', (req, res) => {
  const wp = loadWp(req.params.id);
  need(req, 'wp.delete', wp.project_id);
  const trash_id = trashTask(wp, req.user.id); // kept in the Trash for 30 days
  res.json({ ok: true, trash_id });
});

// ---------- Trash: people who may delete tasks in a project see and restore that project's deleted tasks ----------
r.get('/trash', (req, res) => {
  purgeExpired();
  const rows = all(`SELECT t.id, t.project_id, t.key, t.subject, t.status_name, t.assignee_name, t.deleted_at, u.name AS deleted_by_name,
      p.name AS project_name, p.color AS project_color,
      CAST(julianday(t.deleted_at, '+${TRASH_DAYS} days') - julianday('now') + 0.999 AS INTEGER) AS days_left
    FROM trash t JOIN projects p ON p.id = t.project_id LEFT JOIN users u ON u.id = t.deleted_by ORDER BY t.deleted_at DESC, t.id DESC`)
    .filter(t => can(req, 'wp.delete', t.project_id));
  res.json({ rows, days: TRASH_DAYS, can_purge: !!req.user.is_admin });
});
r.post('/trash/:id/restore', (req, res) => {
  const t = get('SELECT id, project_id FROM trash WHERE id = ?', req.params.id) || fail(404, 'This task is no longer in the Trash.');
  need(req, 'wp.delete', t.project_id);
  res.json(restoreTask(t.id, req.user.id));
});
r.delete('/trash/:id', (req, res) => {
  if (!req.user.is_admin) fail(403, 'Only administrators can delete a task forever.');
  purgeTask(Number(req.params.id));
  res.json({ ok: true });
});

r.post('/work-packages/:id/comments', (req, res) => {
  const wp = loadWp(req.params.id);
  need(req, 'wp.comment', wp.project_id);
  // kind 'note' = a solution note (Solution → Notes tab); otherwise a comment. Both notify the people @mentioned.
  const isNote = req.body.kind === 'note';
  const notes = requireText(req.body.notes, isNote ? 'Note' : 'Comment');
  tx(() => {
    run('INSERT INTO journals(wp_id, user_id, notes, kind) VALUES(?,?,?,?)', wp.id, req.user.id, notes, isNote ? 'note' : null);
    run("UPDATE work_packages SET updated_at = datetime('now') WHERE id = ?", wp.id);
    watch(wp.id, req.user.id);
  });
  const watchers = all('SELECT user_id FROM wp_watchers WHERE wp_id = ?', wp.id).map(x => x.user_id);
  const mentioned = mentionedUserIds(notes);
  notify(mentioned, { actorId: req.user.id, projectId: wp.project_id, wpId: wp.id, reason: 'mentioned', message: `${req.user.name} mentioned you in ${isNote ? 'a solution note on ' : ''}${wp.key}: ${wp.subject}` });
  notify(watchers.filter(id => !mentioned.includes(id)), { actorId: req.user.id, projectId: wp.project_id, wpId: wp.id, reason: 'commented', message: `${req.user.name} ${isNote ? 'added a solution note to' : 'commented on'} ${wp.key}: ${wp.subject}` });
  res.status(201).json({ ok: true });
});

r.patch('/journals/:id', (req, res) => {
  const j = get('SELECT j.*, wp.project_id FROM journals j JOIN work_packages wp ON wp.id = j.wp_id WHERE j.id = ?', req.params.id) || fail(404, 'Comment not found.');
  if (j.user_id !== req.user.id && !req.user.is_admin) fail(403, 'You can only edit your own comments.');
  run('UPDATE journals SET notes = ? WHERE id = ?', requireText(req.body.notes, 'Comment'), j.id);
  res.json({ ok: true });
});

r.post('/work-packages/:id/relations', (req, res) => {
  const wp = loadWp(req.params.id);
  if (!canEditWp(req, wp)) fail(403, 'You do not have permission to edit this task.');
  const type = ['relates', 'blocks', 'precedes', 'duplicates', 'blocked_by', 'follows'].includes(req.body.type) ? req.body.type : fail(400, 'Unknown relation type.');
  const other = loadWp(req.body.to_id);
  need(req, 'wp.view', other.project_id);
  if (other.id === wp.id) fail(400, 'A task cannot relate to itself.');
  // store inverse types in canonical direction
  const [from, to, t] = type === 'blocked_by' ? [other.id, wp.id, 'blocks'] : type === 'follows' ? [other.id, wp.id, 'precedes'] : [wp.id, other.id, type];
  if (get('SELECT id FROM wp_relations WHERE ((from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?))', from, to, to, from)) fail(400, 'These tasks are already related.');
  const { id } = run('INSERT INTO wp_relations(from_id, to_id, type) VALUES(?,?,?)', from, to, t);
  run('INSERT INTO journals(wp_id, user_id, changes) VALUES(?,?,?)', wp.id, req.user.id, JSON.stringify({ relation_added: [null, `${type} ${other.key}`] }));
  res.status(201).json({ id });
});

r.delete('/relations/:id', (req, res) => {
  const rel = get('SELECT * FROM wp_relations WHERE id = ?', req.params.id) || fail(404, 'Relation not found.');
  const wp = loadWp(rel.from_id);
  if (!canEditWp(req, wp) && !canEditWp(req, loadWp(rel.to_id))) fail(403, 'You do not have permission to change this relation.');
  run('DELETE FROM wp_relations WHERE id = ?', rel.id);
  res.json({ ok: true });
});

r.post('/work-packages/:id/links', (req, res) => {
  const wp = loadWp(req.params.id);
  if (!canEditWp(req, wp) && !can(req, 'wp.comment', wp.project_id)) fail(403, 'You do not have permission to add links here.');
  const l = cleanLink(req.body) || fail(400, 'Enter a web link.');
  const { id } = run('INSERT INTO wp_links(wp_id, url, title, created_by) VALUES(?,?,?,?)', wp.id, l.url, l.title, req.user.id);
  run('INSERT INTO journals(wp_id, user_id, changes) VALUES(?,?,?)', wp.id, req.user.id, JSON.stringify({ link_added: [null, l.title || l.url] }));
  res.status(201).json({ id });
});

r.delete('/links/:id', (req, res) => {
  const l = get('SELECT * FROM wp_links WHERE id = ?', req.params.id) || fail(404, 'Link not found.');
  const wp = loadWp(l.wp_id);
  if (l.created_by !== req.user.id && !canEditWp(req, wp)) fail(403, 'You can only remove links you added.');
  run('DELETE FROM wp_links WHERE id = ?', l.id);
  res.json({ ok: true });
});

r.post('/work-packages/:id/watchers', (req, res) => {
  const wp = loadWp(req.params.id);
  need(req, 'wp.view', wp.project_id);
  const uid = Number(req.body.user_id || req.user.id);
  if (uid !== req.user.id && !canEditWp(req, wp)) fail(403, 'You can only add yourself as a watcher.');
  watch(wp.id, uid);
  res.status(201).json({ ok: true });
});

r.delete('/work-packages/:id/watchers/:uid', (req, res) => {
  const wp = loadWp(req.params.id);
  const uid = Number(req.params.uid);
  if (uid !== req.user.id && !canEditWp(req, wp)) fail(403, 'You can only remove yourself.');
  run('DELETE FROM wp_watchers WHERE wp_id = ? AND user_id = ?', wp.id, uid);
  res.json({ ok: true });
});

export default r;
