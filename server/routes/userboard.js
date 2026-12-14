// User Board: per person, the tasks they worked on in a day or a date range and the hours they put in.
// GET /user-board?from=YYYY-MM-DD&to=YYYY-MM-DD (to defaults to from; from defaults to today)
//   users:    name, roles, tasks assigned / closed / pending (counted from what happened to tasks in the range),
//             daily capacity (h) and utilization (h): one day = hours that day; a range = hours / days worked.
//   sessions: the work behind those hours: timer runs (start / stop) and hours logged by hand, task by task.
// PUT /user-board/capacity/:userId { daily_hours } (administrators and people who manage users)
import { Router } from 'express';
import { get, all, run } from '../db.js';
import { can, fail, visibleProjectIds, parseList } from '../access.js';
import { todayISO, numOrNull } from '../util.js';
import { calendar } from '../calendar.js';
import { elapsed } from '../timers.js';

const r = Router();
const DAY = /^\d{4}-\d{2}-\d{2}$/;
// Everyone who can open the Sprint Board (can see tasks in at least one project); they see only the projects they can see.
const canSee = (req) => req.user.is_admin || can(req, 'reports.view') || visibleProjectIds(req, 'wp.view').length > 0;
const localDay = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

r.get('/user-board', (req, res) => {
  if (!canSee(req)) fail(403, 'You need "View tasks" in at least one project to open the User Board.');
  let from = DAY.test(req.query.from || '') ? req.query.from : todayISO();
  let to = DAY.test(req.query.to || '') ? req.query.to : from;
  if (to < from) [from, to] = [to, from];
  const single = from === to;
  const ids = req.user.is_admin || can(req, 'reports.view') ? visibleProjectIds(req, 'project.view') : visibleProjectIds(req, 'wp.view');
  const hoursPerDay = calendar().hours_per_day;
  const roleNames = new Map(all('SELECT id, name FROM roles').map(x => [x.id, x.name]));
  const users = all("SELECT id, name, job_title, role_ids, daily_hours, global_role_id FROM users WHERE status = 'active' ORDER BY name COLLATE NOCASE");
  if (!ids.length) return res.json({ from, to, single, hours_per_day: hoursPerDay, users: [], sessions: [] });
  const ph = ids.map(() => '?').join(',');

  // Tasks with something done to them in the range (created, changed, commented, time logged or timed),
  // and who they were assigned to: the current assignee, or anyone a change in the range assigned them to.
  const active = all(`
    SELECT wp.id, wp.assignee_id, CASE WHEN s.is_closed = 1 THEN COALESCE(wp.closed_on, date(wp.updated_at, 'localtime')) END AS closed_on, s.is_closed FROM work_packages wp JOIN statuses s ON s.id = wp.status_id
    WHERE wp.project_id IN (${ph}) AND (
      date(wp.created_at, 'localtime') BETWEEN ? AND ?
      OR EXISTS (SELECT 1 FROM journals j WHERE j.wp_id = wp.id AND date(j.created_at, 'localtime') BETWEEN ? AND ?)
      OR EXISTS (SELECT 1 FROM time_entries te WHERE te.wp_id = wp.id AND te.spent_on BETWEEN ? AND ?)
      OR EXISTS (SELECT 1 FROM wp_timers t WHERE t.wp_id = wp.id AND date(t.started_at, 'localtime') <= ? AND date(COALESCE(t.stopped_at, 'now'), 'localtime') >= ?)
      OR (wp.closed_on BETWEEN ? AND ?))`, ...ids, from, to, from, to, from, to, to, from, from, to);
  const reassigned = all(`SELECT j.wp_id, CAST(json_extract(j.changes, '$.assignee_id[1]') AS INTEGER) AS uid FROM journals j
    JOIN work_packages wp ON wp.id = j.wp_id WHERE wp.project_id IN (${ph}) AND j.changes LIKE '%"assignee_id"%' AND date(j.created_at, 'localtime') BETWEEN ? AND ?`, ...ids, from, to);
  const byWp = new Map(active.map(w => [w.id, w]));
  const assigned = new Map(); // user id → Set of task ids
  // a task already closed before the range began is finished work, not part of this time
  const closedBefore = (w) => w.is_closed && w.closed_on && w.closed_on < from;
  const add = (uid, wpId) => { if (!uid || closedBefore(byWp.get(wpId))) return; if (!assigned.has(uid)) assigned.set(uid, new Set()); assigned.get(uid).add(wpId); };
  for (const w of active) add(w.assignee_id, w.id);
  for (const x of reassigned) if (byWp.has(x.wp_id)) add(x.uid, x.wp_id);

  // hours: everything logged in the range (timer runs are logged when they stop) plus timers still running or paused
  const logged = all(`SELECT user_id, spent_on, SUM(hours) AS h FROM time_entries WHERE project_id IN (${ph}) AND spent_on BETWEEN ? AND ? GROUP BY user_id, spent_on`, ...ids, from, to);
  const open = all(`SELECT * FROM wp_timers WHERE project_id IN (${ph}) AND state IN ('running','paused')`, ...ids).filter(t => { const d = localDay(t.started_at); return d >= from && d <= to; });
  const hours = new Map(); // user id → Map(day → hours)
  const addH = (uid, day, h) => { if (!hours.has(uid)) hours.set(uid, new Map()); const m = hours.get(uid); m.set(day, (m.get(day) || 0) + h); };
  for (const x of logged) addH(x.user_id, x.spent_on, x.h);
  for (const t of open) addH(t.user_id, localDay(t.started_at), elapsed(t) / 3600);

  const rows = users.map(u => {
    const set = assigned.get(u.id) || new Set();
    const closedIds = [...set].filter(id => { const w = byWp.get(id); return w?.is_closed && w.closed_on && w.closed_on >= from && w.closed_on <= to; });
    const closed = closedIds.length;
    const days = hours.get(u.id) || new Map();
    const total = [...days.values()].reduce((s, h) => s + h, 0);
    const worked = [...days.values()].filter(h => h > 0).length;
    const roles = [...new Set([...parseList(u.role_ids).map(Number), u.global_role_id].filter(Boolean).map(id => roleNames.get(id)).filter(Boolean))];
    return {
      id: u.id, name: u.name, job_title: u.job_title, roles,
      assigned: set.size, closed, pending: set.size - closed, task_ids: [...set], closed_ids: closedIds,
      daily_hours: u.daily_hours ?? null, capacity: u.daily_hours ?? hoursPerDay,
      hours: Math.round(total * 100) / 100, days_worked: worked,
      utilization: Math.round((single ? total : (worked ? total / worked : 0)) * 100) / 100,
    };
  }).filter(x => x.assigned || x.hours || req.query.all === '1');

  // the work behind the hours, newest first
  const lastAssigned = `(SELECT MAX(j.created_at) FROM journals j WHERE j.wp_id = wp.id AND j.changes LIKE '%"assignee_id"%')`;
  const taskCols = `wp.id AS wp_id, p.identifier || '-' || wp.number AS wp_key, p.color AS project_color, wp.subject, wp.sprint_id, wp.requested_by,
    wp.assignee_id, a.name AS assignee_name, COALESCE(${lastAssigned}, wp.created_at) AS assigned_at, s.name AS status_name, s.color AS status_color`;
  const timers = all(`SELECT t.id, t.user_id, u.name AS user_name, COALESCE(u.daily_hours, ${Number(hoursPerDay)}) AS capacity, t.state, t.started_at, t.stopped_at, t.seconds, t.run_started_at, t.hours, ${taskCols}
    FROM wp_timers t JOIN work_packages wp ON wp.id = t.wp_id JOIN projects p ON p.id = wp.project_id JOIN statuses s ON s.id = wp.status_id
    JOIN users u ON u.id = t.user_id LEFT JOIN users a ON a.id = wp.assignee_id
    WHERE t.project_id IN (${ph}) AND date(t.started_at, 'localtime') <= date(?, '+1 day') AND date(COALESCE(t.stopped_at, 'now'), 'localtime') >= date(?, '-1 day')
    ORDER BY t.started_at DESC LIMIT 2000`, ...ids, to, from)
    .filter(t => { const d = localDay(t.started_at); return d >= from && d <= to; })
    .map(t => ({ kind: 'timer', ...t, hours: t.state === 'stopped' ? t.hours : Math.round((elapsed(t) / 3600) * 100) / 100, start: t.started_at, stop: t.stopped_at }));
  const manual = all(`SELECT te.id, te.user_id, u.name AS user_name, COALESCE(u.daily_hours, ${Number(hoursPerDay)}) AS capacity, te.spent_on, te.hours, ${taskCols}
    FROM time_entries te JOIN work_packages wp ON wp.id = te.wp_id JOIN projects p ON p.id = wp.project_id JOIN statuses s ON s.id = wp.status_id
    JOIN users u ON u.id = te.user_id LEFT JOIN users a ON a.id = wp.assignee_id
    WHERE te.project_id IN (${ph}) AND te.spent_on BETWEEN ? AND ? AND COALESCE(te.comment, '') NOT LIKE 'Work timer%'
    ORDER BY te.spent_on DESC, te.id DESC LIMIT 2000`, ...ids, from, to)
    .map(e => ({ kind: 'manual', ...e, state: 'logged', start: e.spent_on, stop: null }));
  const sessions = [...timers, ...manual].sort((a, b) => String(b.start).localeCompare(String(a.start)));
  // details of every task the tables mention (also those with no time yet), for the person's work window
  const wanted = [...new Set([...rows.flatMap(u => u.task_ids), ...sessions.map(x => x.wp_id)])];
  const tasks = {};
  for (let i = 0; i < wanted.length; i += 500) {
    const chunk = wanted.slice(i, i + 500);
    for (const t of all(`SELECT ${taskCols} FROM work_packages wp JOIN projects p ON p.id = wp.project_id JOIN statuses s ON s.id = wp.status_id
      LEFT JOIN users a ON a.id = wp.assignee_id WHERE wp.id IN (${chunk.map(() => '?').join(',')})`, ...chunk)) tasks[t.wp_id] = t;
  }
  res.json({ from, to, single, hours_per_day: hoursPerDay, users: rows, sessions, tasks, can_edit_capacity: !!(req.user.is_admin || can(req, 'admin.users')) });
});

r.put('/user-board/capacity/:userId', (req, res) => {
  if (!(req.user.is_admin || can(req, 'admin.users'))) fail(403, 'Only administrators can change daily capacity.');
  const u = get('SELECT id FROM users WHERE id = ?', req.params.userId) || fail(404, 'Person not found.');
  const h = numOrNull(req.body.daily_hours);
  if (h !== null && (h < 0 || h > 24)) fail(400, 'Daily capacity must be between 0 and 24 hours.');
  run('UPDATE users SET daily_hours = ? WHERE id = ?', h, u.id);
  res.json({ ok: true });
});

export default r;
