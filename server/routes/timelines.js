// Timelines: tasks on a calendar, with estimated vs spent hours, by Project, Sprint or Product Team.
// GET /timelines?view=project|sprint|team&from=&to=&project_id=&sprint_id=&team_id=
//   tasks:  every task (in projects the person can see) that runs in the window and matches the filters,
//           with its span (start → closed, or today while open), estimated and spent hours, and hours per day
//   totals: estimated and spent hours per project and sprint, for the same tasks
// Needs the "Open the Timelines page" permission (off for every role until given; administrators always have it).
import { Router } from 'express';
import { all } from '../db.js';
import { can, fail, visibleProjectIds } from '../access.js';
import { todayISO } from '../util.js';
import { leaveMap } from '../leaves.js';

import { autoCutoff } from '../timers.js';
const r = Router();
r.use((_req, _res, next) => { try { autoCutoff(); } catch (e) { console.error('Timer cut-off failed:', e.message); } next(); });
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const ids = (v) => String(v || '').split(',').map(Number).filter(n => Number.isInteger(n) && n > 0);

r.get('/timelines', (req, res) => {
  if (!req.user.is_admin && !can(req, 'timelines.view')) fail(403, 'You do not have access to the Timelines page.');
  const view = ['project', 'sprint', 'team'].includes(req.query.view) ? req.query.view : 'project';
  const today = todayISO();
  const visible = visibleProjectIds(req, 'wp.view');
  const vph = visible.map(() => '?').join(',') || 'NULL';

  const projects = all(`SELECT id, name, identifier, color FROM projects WHERE id IN (${vph}) ORDER BY name COLLATE NOCASE`, ...visible);
  const sprints = all(`SELECT s.id, s.name, s.start_date, s.end_date, s.ended_at FROM sprints s
    WHERE s.project_id IS NULL OR s.project_id IN (${vph}) OR EXISTS (SELECT 1 FROM sprint_projects sp WHERE sp.sprint_id = s.id AND sp.project_id IN (${vph}))
    ORDER BY s.start_date DESC, s.id DESC`, ...visible, ...visible);
  const teams = all('SELECT id, name FROM teams ORDER BY name COLLATE NOCASE');
  const current = sprints.find(s => !s.ended_at && s.start_date <= today && s.end_date >= today);

  const pf = ids(req.query.project_id).filter(id => visible.includes(id));
  const sf = ids(req.query.sprint_id);
  const tf = ids(req.query.team_id);
  // window: given, else the one chosen sprint's dates, else this month
  let from = DAY.test(req.query.from || '') ? req.query.from : null;
  let to = DAY.test(req.query.to || '') ? req.query.to : null;
  const one = sf.length === 1 ? sprints.find(s => s.id === sf[0]) : null;
  if (!from) from = one ? one.start_date : `${today.slice(0, 8)}01`;
  if (!to) {
    if (one) to = one.end_date;
    else { const [y, m] = today.split('-').map(Number); to = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); } // last day of this month
  }
  if (to < from) [from, to] = [to, from];
  if (addDays(from, 186) < to) to = addDays(from, 186); // at most about six months on screen

  const base = { view, from, to, today, projects, sprints, teams, current_sprint_id: current?.id || null };
  if (!visible.length) return res.json({ ...base, tasks: [], totals: [], members: [] });

  const where = [`wp.project_id IN (${vph})`, `COALESCE(wp.start_date, date(wp.created_at, 'localtime')) <= ?`,
    `COALESCE(CASE WHEN st.is_closed = 1 THEN COALESCE(wp.closed_on, date(wp.updated_at, 'localtime')) END, ?) >= ?`, "t.is_milestone = 0"];
  const args = [...visible, to, today, from];
  if (pf.length) { where.push(`wp.project_id IN (${pf.map(() => '?').join(',')})`); args.push(...pf); }
  if (sf.length) { where.push(`wp.sprint_id IN (${sf.map(() => '?').join(',')})`); args.push(...sf); }
  if (view === 'sprint') where.push('wp.sprint_id IS NOT NULL');
  let members = [];
  if (view === 'team' || tf.length) {
    const teamIds = tf.length ? tf : teams.map(t => t.id);
    members = teamIds.length ? all(`SELECT tm.team_id, u.id, u.name FROM team_members tm JOIN users u ON u.id = tm.user_id
      WHERE tm.team_id IN (${teamIds.map(() => '?').join(',')}) ORDER BY u.name COLLATE NOCASE`, ...teamIds) : [];
    const people = [...new Set(members.map(m => m.id))];
    where.push(people.length ? `wp.assignee_id IN (${people.map(() => '?').join(',')})` : '0');
    args.push(...people);
  }

  const tasks = all(`SELECT wp.id, p.identifier || '-' || wp.number AS key, wp.subject, wp.project_id, p.name AS project_name, p.color AS project_color,
      wp.sprint_id, sp.name AS sprint_name, wp.assignee_id, a.name AS assignee_name, st.name AS status_name, st.color AS status_color, st.is_closed,
      COALESCE(wp.start_date, date(wp.created_at, 'localtime')) AS start,
      CASE WHEN st.is_closed = 1 THEN COALESCE(wp.closed_on, date(wp.updated_at, 'localtime')) END AS end_on,
      COALESCE(wp.estimated_hours, 0) AS estimated,
      COALESCE((SELECT SUM(te.hours) FROM time_entries te WHERE te.wp_id = wp.id), 0) AS spent
    FROM work_packages wp JOIN projects p ON p.id = wp.project_id JOIN statuses st ON st.id = wp.status_id JOIN types t ON t.id = wp.type_id
    LEFT JOIN sprints sp ON sp.id = wp.sprint_id LEFT JOIN users a ON a.id = wp.assignee_id
    WHERE ${where.join(' AND ')} ORDER BY start, wp.id LIMIT 1500`, ...args);

  // hours logged per day inside the window, per task
  const daily = new Map();
  if (tasks.length) {
    const tids = tasks.map(t => t.id);
    for (let i = 0; i < tids.length; i += 500) {
      const chunk = tids.slice(i, i + 500);
      for (const x of all(`SELECT wp_id, spent_on, SUM(hours) AS h FROM time_entries WHERE wp_id IN (${chunk.map(() => '?').join(',')})
        AND spent_on BETWEEN ? AND ? GROUP BY wp_id, spent_on`, ...chunk, from, to)) {
        if (!daily.has(x.wp_id)) daily.set(x.wp_id, {});
        daily.get(x.wp_id)[x.spent_on] = Math.round(x.h * 100) / 100;
      }
    }
  }
  for (const t of tasks) {
    t.end = t.end_on || today;
    t.days = daily.get(t.id) || {};
    t.spent = Math.round(t.spent * 100) / 100;
    t.team_ids = members.filter(m => m.id === t.assignee_id).map(m => m.team_id);
  }

  // totals per project → sprint
  const tot = new Map();
  for (const t of tasks) {
    const k = `${t.project_id}|${t.sprint_id || 0}`;
    if (!tot.has(k)) tot.set(k, { project_id: t.project_id, project_name: t.project_name, project_color: t.project_color, sprint_id: t.sprint_id, sprint_name: t.sprint_name || null, tasks: 0, estimated: 0, spent: 0 });
    const x = tot.get(k); x.tasks += 1; x.estimated += t.estimated; x.spent += t.spent;
  }
  const totals = [...tot.values()].map(x => ({ ...x, estimated: Math.round(x.estimated * 100) / 100, spent: Math.round(x.spent * 100) / 100 }))
    .sort((a, b) => a.project_name.localeCompare(b.project_name) || (b.sprint_id || 0) - (a.sprint_id || 0));
  // leave of the people shown (Team tab marks it on each member's row)
  const people = [...new Set([...members.map(m => m.id), ...tasks.map(t => t.assignee_id).filter(Boolean)])];
  const leaves = {};
  for (const [uid, days] of leaveMap(from, to, people)) leaves[uid] = Object.fromEntries(days);
  res.json({ ...base, from, to, tasks, totals, members, leaves });
});

export default r;
