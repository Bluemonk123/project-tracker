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
import { calendar, isWorkingDay, holidaySet } from '../calendar.js';
import { elapsed, runSeconds, autoCutoff } from '../timers.js';
import { leaveMap, leaveDays } from '../leaves.js';

const r = Router();
// pause any timer that ran past the 10 PM IST day cut-off before timers and hours are read or changed
r.use((_req, _res, next) => { try { autoCutoff(); } catch (e) { console.error('Timer cut-off failed:', e.message); } next(); });
const DAY = /^\d{4}-\d{2}-\d{2}$/;
// Everyone who can open the Sprint Board (can see tasks in at least one project); they see only the projects they can see.
const canSee = (req) => req.user.is_admin || can(req, 'reports.view') || visibleProjectIds(req, 'wp.view').length > 0;
const localDay = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

const nextDay = (iso) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
// working days (weekends and holidays from the working calendar left out) from a to b, both included
function workingDays(a, b) {
  if (!a || !b || b < a) return 0;
  const cal = calendar(); const hol = holidaySet();
  let n = 0;
  for (let d = a; d <= b; d = nextDay(d)) if (isWorkingDay(d, cal, hol)) n += 1;
  return n;
}

r.get('/user-board', (req, res) => {
  if (!canSee(req)) fail(403, 'You need "View tasks" in at least one project to open the User Board.');
  const today = todayISO();
  const ids = req.user.is_admin || can(req, 'reports.view') ? visibleProjectIds(req, 'project.view') : visibleProjectIds(req, 'wp.view');
  const vph = ids.map(() => '?').join(',') || 'NULL';
  // sprints the person can see; the board opens on the running "Internal" sprint (else the running one)
  const sprints = all(`SELECT s.id, s.name, s.start_date, s.end_date, s.ended_at FROM sprints s
    WHERE s.project_id IS NULL OR s.project_id IN (${vph}) OR EXISTS (SELECT 1 FROM sprint_projects sp WHERE sp.sprint_id = s.id AND sp.project_id IN (${vph}))
    ORDER BY s.start_date DESC, s.id DESC`, ...ids, ...ids);
  const running = sprints.filter(s => !s.ended_at && s.start_date <= today && s.end_date >= today);
  const defaultSprint = running.find(s => /internal/i.test(s.name)) || running[0] || null;
  const sprintParam = req.query.sprint_id;
  const sprint = sprintParam === undefined || sprintParam === '' ? defaultSprint : (sprints.find(s => s.id === Number(sprintParam)) || null);
  // dates: the sprint so far; with All sprints, this month so far
  let from = DAY.test(req.query.from || '') ? req.query.from : (sprint ? sprint.start_date : `${today.slice(0, 8)}01`);
  let to = DAY.test(req.query.to || '') ? req.query.to : (req.query.from ? from : sprint ? (sprint.end_date < today || sprint.start_date > today ? sprint.end_date : today) : today);
  if (to < from) [from, to] = [to, from];
  const single = from === to;
  // the Sprint Board's filters: Requestor, Team Member, Projects, Type, Location (values are made safe below)
  const q = (v) => `'${String(v).replace(/'/g, "''")}'`;
  const nums = (v) => String(v || '').split(',').map(Number).filter(n => Number.isInteger(n) && n > 0);
  let sprintSql = sprint ? ' AND wp.sprint_id = ' + Number(sprint.id) : '';
  const many = (v, sep = ',') => String(v || '').split(sep).map(x => x.trim()).filter(Boolean);
  const reqs = many(req.query.requester, '|').slice(0, 50);
  if (reqs.length) sprintSql += ` AND lower(trim(wp.requested_by)) IN (${reqs.map(r => `lower(${q(r.slice(0, 200))})`).join(',')})`;
  const pf = nums(req.query.project_id).filter(id => ids.includes(id));
  if (pf.length) sprintSql += ` AND wp.project_id IN (${pf.join(',')})`;
  if (nums(req.query.type_id).length) sprintSql += ` AND wp.type_id IN (${nums(req.query.type_id).join(',')})`;
  const locs = many(req.query.location).filter(l => /^[a-z_]{1,30}$/.test(l));
  if (locs.length) sprintSql += ` AND (${locs.map(l => (l === 'none' ? 'wp.location IS NULL' : `wp.location = ${q(l)}`)).join(' OR ')})`;
  // Team Member: one or several people (me = the signed-in person)
  const memberSet = new Set(many(req.query.member).map(m => (m === 'me' ? req.user.id : Number(m))).filter(n => Number.isInteger(n) && n > 0));
  const member = memberSet.size ? memberSet : null;
  const sprintInfo = sprint ? (() => {
    const end = sprint.ended_at ? sprint.end_date : (sprint.end_date < today ? sprint.end_date : today);
    return { ...sprint, days_total: workingDays(sprint.start_date, sprint.end_date), days_to_date: sprint.start_date > today ? 0 : workingDays(sprint.start_date, end), running: !sprint.ended_at && sprint.start_date <= today && sprint.end_date >= today };
  })() : null;
  const rangeDays = workingDays(from, to < today ? to : today) || (single ? 1 : 0);
  const hoursPerDay = calendar().hours_per_day;
  const roleNames = new Map(all('SELECT id, name FROM roles').map(x => [x.id, x.name]));
  const users = all("SELECT id, name, job_title, role_ids, daily_hours, global_role_id FROM users WHERE status = 'active' ORDER BY name COLLATE NOCASE");
  const meta = { sprints, default_sprint_id: defaultSprint?.id || null, sprint: sprintInfo, sprint_id: sprint?.id || null, working_days: rangeDays };
  if (!ids.length) return res.json({ from, to, single, hours_per_day: hoursPerDay, users: [], sessions: [], tasks: {}, ...meta });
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
      OR (wp.closed_on BETWEEN ? AND ?))${sprintSql}`, ...ids, from, to, from, to, from, to, to, from, from, to);
  const reassigned = all(`SELECT j.wp_id, CAST(json_extract(j.changes, '$.assignee_id[1]') AS INTEGER) AS uid FROM journals j
    JOIN work_packages wp ON wp.id = j.wp_id WHERE wp.project_id IN (${ph}) AND j.changes LIKE '%"assignee_id"%' AND date(j.created_at, 'localtime') BETWEEN ? AND ?${sprintSql}`, ...ids, from, to);
  const byWp = new Map(active.map(w => [w.id, w]));
  const assigned = new Map(); // user id → Set of task ids
  // a task already closed before the range began is finished work, not part of this time
  const closedBefore = (w) => w.is_closed && w.closed_on && w.closed_on < from;
  const add = (uid, wpId) => { if (!uid || closedBefore(byWp.get(wpId))) return; if (!assigned.has(uid)) assigned.set(uid, new Set()); assigned.get(uid).add(wpId); };
  for (const w of active) add(w.assignee_id, w.id);
  for (const x of reassigned) if (byWp.has(x.wp_id)) add(x.uid, x.wp_id);

  // hours: everything logged in the range (timer runs are logged when they stop) plus timers still running or paused
  const logged = all(`SELECT te.user_id, te.spent_on, SUM(te.hours) AS h FROM time_entries te JOIN work_packages wp ON wp.id = te.wp_id
    WHERE te.project_id IN (${ph}) AND te.spent_on BETWEEN ? AND ?${sprintSql} GROUP BY te.user_id, te.spent_on`, ...ids, from, to);
  const openAll = all(`SELECT t.* FROM wp_timers t JOIN work_packages wp ON wp.id = t.wp_id WHERE t.project_id IN (${ph}) AND t.state IN ('running','paused')${sprintSql}`, ...ids);
  const open = openAll.filter(t => { const d = localDay(t.run_started_at || t.started_at); return d >= from && d <= to; });
  // hours on the sprint's tasks over the whole sprint, for Sprint Utilization
  const sprintHours = new Map();
  if (sprint) {
    for (const x of all(`SELECT te.user_id, SUM(te.hours) AS h FROM time_entries te JOIN work_packages wp ON wp.id = te.wp_id
      WHERE te.project_id IN (${ph}) AND te.spent_on BETWEEN ? AND ?${sprintSql} GROUP BY te.user_id`, ...ids, sprint.start_date, sprint.end_date)) sprintHours.set(x.user_id, x.h);
    for (const t of openAll) if (t.state === 'running' && t.run_started_at) sprintHours.set(t.user_id, (sprintHours.get(t.user_id) || 0) + (Date.now() - Date.parse(t.run_started_at)) / 3600000);
  }
  const hours = new Map(); // user id → Map(day → hours)
  const addH = (uid, day, h) => { if (!hours.has(uid)) hours.set(uid, new Map()); const m = hours.get(uid); m.set(day, (m.get(day) || 0) + h); };
  for (const x of logged) addH(x.user_id, x.spent_on, x.h);
  for (const t of open) if (t.state === 'running' && t.run_started_at) addH(t.user_id, localDay(t.run_started_at), (Date.now() - Date.parse(t.run_started_at)) / 3600000);

  // leave: taken out of each person's working days (range up to today, and the sprint)
  const rangeEnd = to < today ? to : today;
  const lv = leaveMap(sprint && sprint.start_date < from ? sprint.start_date : from, sprint && sprint.end_date > to ? sprint.end_date : to);
  const rows = users.map(u => {
    const leaveInRange = leaveDays(lv, u.id, from, rangeEnd);
    const myDays = single ? 1 : Math.max(0, rangeDays - leaveInRange);
    const sprintLeaveToDate = sprintInfo ? leaveDays(lv, u.id, sprint.start_date, sprintInfo.days_to_date ? (sprint.end_date < today ? sprint.end_date : today) : sprint.start_date) : 0;
    const sprintLeaveTotal = sprintInfo ? leaveDays(lv, u.id, sprint.start_date, sprint.end_date) : 0;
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
      // Daily Utilization: average hours per working day in the dates (up to today); one day = hours that day
      utilization: Math.round((single ? total : (myDays ? total / myDays : 0)) * 100) / 100,
      leave_days: leaveInRange, working_days: single ? 1 : myDays, sprint_leave_days: sprintLeaveTotal,
      // Absent: leave in the chosen dates (upcoming leave included) as hours = days × daily capacity
      absent_days: leaveDays(lv, u.id, from, to), absent_hours: Math.round(leaveDays(lv, u.id, from, to) * (u.daily_hours ?? hoursPerDay) * 100) / 100,
      // Sprint Capacity / Utilization: working days of the sprint so far × daily capacity, and hours on the sprint's tasks
      sprint_capacity: sprintInfo ? Math.round(Math.max(0, sprintInfo.days_to_date - (sprintInfo.days_to_date ? sprintLeaveToDate : 0)) * (u.daily_hours ?? hoursPerDay) * 100) / 100 : null,
      sprint_capacity_total: sprintInfo ? Math.round(Math.max(0, sprintInfo.days_total - sprintLeaveTotal) * (u.daily_hours ?? hoursPerDay) * 100) / 100 : null,
      sprint_hours: sprintInfo ? Math.round((sprintHours.get(u.id) || 0) * 100) / 100 : null,
    };
  }).filter(x => (!member || member.has(x.id)) && (x.assigned || x.hours || x.sprint_hours || x.leave_days || req.query.all === '1'));

  // the work behind the hours, newest first
  const lastAssigned = `(SELECT MAX(j.created_at) FROM journals j WHERE j.wp_id = wp.id AND j.changes LIKE '%"assignee_id"%')`;
  const taskCols = `wp.id AS wp_id, p.identifier || '-' || wp.number AS wp_key, p.color AS project_color, wp.subject, wp.sprint_id, wp.requested_by,
    wp.assignee_id, a.name AS assignee_name, COALESCE(${lastAssigned}, wp.created_at) AS assigned_at, s.name AS status_name, s.color AS status_color`;
  const timers = all(`SELECT t.id, t.user_id, u.name AS user_name, COALESCE(u.daily_hours, ${Number(hoursPerDay)}) AS capacity, t.state, t.started_at, t.stopped_at, t.seconds, t.run_started_at, t.hours, ${taskCols}
    FROM wp_timers t JOIN work_packages wp ON wp.id = t.wp_id JOIN projects p ON p.id = wp.project_id JOIN statuses s ON s.id = wp.status_id
    JOIN users u ON u.id = t.user_id LEFT JOIN users a ON a.id = wp.assignee_id
    WHERE t.project_id IN (${ph}) AND date(t.started_at, 'localtime') <= date(?, '+1 day') AND date(COALESCE(t.stopped_at, 'now'), 'localtime') >= date(?, '-1 day')${sprintSql}
    ORDER BY t.started_at DESC LIMIT 2000`, ...ids, to, from)
    .filter(t => { const d = localDay(t.started_at); return d >= from && d <= to; })
    .map(t => ({ kind: 'timer', ...t, run_seconds: runSeconds(t), hours: t.state === 'stopped' ? t.hours : Math.round((elapsed(t) / 3600) * 100) / 100, start: t.started_at, stop: t.stopped_at }));
  const manual = all(`SELECT te.id, te.user_id, u.name AS user_name, COALESCE(u.daily_hours, ${Number(hoursPerDay)}) AS capacity, te.spent_on, te.hours, ${taskCols}
    FROM time_entries te JOIN work_packages wp ON wp.id = te.wp_id JOIN projects p ON p.id = wp.project_id JOIN statuses s ON s.id = wp.status_id
    JOIN users u ON u.id = te.user_id LEFT JOIN users a ON a.id = wp.assignee_id
    WHERE te.project_id IN (${ph}) AND te.spent_on BETWEEN ? AND ? AND COALESCE(te.comment, '') NOT LIKE 'Work timer%'${sprintSql}
    ORDER BY te.spent_on DESC, te.id DESC LIMIT 2000`, ...ids, from, to)
    .map(e => ({ kind: 'manual', ...e, state: 'logged', start: e.spent_on, stop: null }));
  const sessions = [...timers, ...manual].filter(x => !member || member.has(x.user_id)).sort((a, b) => String(b.start).localeCompare(String(a.start)));
  // details of every task the tables mention (also those with no time yet), for the person's work window
  const wanted = [...new Set([...rows.flatMap(u => u.task_ids), ...sessions.map(x => x.wp_id)])];
  const tasks = {};
  for (let i = 0; i < wanted.length; i += 500) {
    const chunk = wanted.slice(i, i + 500);
    for (const t of all(`SELECT ${taskCols} FROM work_packages wp JOIN projects p ON p.id = wp.project_id JOIN statuses s ON s.id = wp.status_id
      LEFT JOIN users a ON a.id = wp.assignee_id WHERE wp.id IN (${chunk.map(() => '?').join(',')})`, ...chunk)) tasks[t.wp_id] = t;
  }
  res.json({ from, to, single, hours_per_day: hoursPerDay, users: rows, sessions, tasks, ...meta, can_edit_capacity: !!(req.user.is_admin || can(req, 'admin.users')) });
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
