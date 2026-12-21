// Manager overview: projects, tasks by stage, sprints and team members in one call.
// GET /reports/overview?project_id=1,2 (optional: only those projects)
import { Router } from 'express';
import { get, all } from '../db.js';
import { can, fail, visibleProjectIds } from '../access.js';
import { todayISO } from '../util.js';
import { projectStats, resolveProject } from './projects.js';
import { positionsFor } from '../positions.js';
import { BOARD_COLUMNS } from './workpackages.js';
import { sprintState } from '../sprints.js';
import { calendar, isWorkingDay, holidaySet } from '../calendar.js';
import { leaveMap } from '../leaves.js';
import { istDay, runSeconds } from '../timers.js';

const r = Router();
const weekStart = () => { const d = new Date(); const day = (d.getDay() + 6) % 7; d.setDate(d.getDate() - day); return d.toISOString().slice(0, 10); };

r.get('/reports/overview', (req, res) => {
  if (!can(req, 'reports.view')) fail(403, 'You need a role with "View portfolio and workload reports".');
  let ids = visibleProjectIds(req, 'project.view');
  const want = String(req.query.project_id || '').split(',').map(s => s.trim()).filter(Boolean);
  if (want.length) { const set = new Set(want.map(v => resolveProject(v).id)); ids = ids.filter(id => set.has(id)); }
  const columns = BOARD_COLUMNS.map(({ key, name, color }) => ({ key, name, color }));
  if (!ids.length) return res.json({ columns, totals: {}, stages: {}, types: [], sprints: { current: [], planned: [] }, projects: [], people: [], teams: [] });
  const ph = ids.map(() => '?').join(',');
  const today = todayISO();
  const ws = weekStart();

  // ---------- sprints of these projects ----------
  const sprintRows = all(`SELECT s.* FROM sprints s WHERE EXISTS (SELECT 1 FROM sprint_projects x WHERE x.sprint_id = s.id AND x.project_id IN (${ph}))
                          ORDER BY s.start_date, s.id`, ...ids).map(s => ({ ...s, state: sprintState(s, today) }));
  const currentIds = sprintRows.filter(s => s.state === 'current').map(s => s.id);
  const curPh = currentIds.length ? currentIds.map(() => '?').join(',') : 'NULL';

  // ---------- tasks by stage, per project ----------
  const byProjectStage = all(`SELECT wp.project_id, st.board_column AS col, COUNT(*) AS n,
        SUM(CASE WHEN st.is_closed = 0 AND wp.due_date < ? THEN 1 ELSE 0 END) AS overdue,
        SUM(CASE WHEN st.is_closed = 0 AND wp.sprint_id IS NULL THEN 1 ELSE 0 END) AS unpicked,
        SUM(CASE WHEN wp.sprint_id IN (${curPh}) THEN 1 ELSE 0 END) AS in_sprint,
        SUM(CASE WHEN st.is_closed = 1 AND wp.closed_on >= date(?, '-30 day') THEN 1 ELSE 0 END) AS closed_30
      FROM work_packages wp JOIN statuses st ON st.id = wp.status_id
      WHERE wp.project_id IN (${ph}) GROUP BY wp.project_id, st.board_column`, today, ...currentIds, today, ...ids);
  const stageOf = (pid) => {
    const out = { stages: Object.fromEntries(columns.map(c => [c.key, 0])), unpicked: 0, in_sprint: 0, closed_30: 0, overdue: 0 };
    for (const x of byProjectStage) if (pid == null || x.project_id === pid) {
      out.stages[x.col] = (out.stages[x.col] || 0) + x.n; out.unpicked += x.unpicked || 0; out.in_sprint += x.in_sprint || 0;
      out.closed_30 += x.closed_30 || 0; out.overdue += x.overdue || 0;
    }
    return out;
  };

  // ---------- projects ----------
  const stats = projectStats(ids);
  const positions = positionsFor(ids);
  const projects = all(`SELECT p.id, p.name, p.identifier, p.color, p.status, p.status_explanation, p.manager_id, u.name AS manager_name
                        FROM projects p LEFT JOIN users u ON u.id = p.manager_id WHERE p.id IN (${ph}) ORDER BY p.name COLLATE NOCASE`, ...ids)
    .map(p => {
      const sp = sprintRows.filter(s => s.state === 'current' && get('SELECT 1 FROM sprint_projects WHERE sprint_id = ? AND project_id = ?', s.id, p.id));
      return { ...p, stats: stats.get(p.id), positions: positions.get(p.id), ...stageOf(p.id), current_sprints: sp.map(s => ({ id: s.id, name: s.name })) };
    });

  // ---------- sprint cards ----------
  const sprintTasks = sprintRows.length ? all(`SELECT wp.sprint_id, st.board_column AS col, COUNT(*) AS n,
        SUM(CASE WHEN st.is_closed = 0 AND wp.due_date < ? THEN 1 ELSE 0 END) AS overdue,
        COALESCE(SUM(wp.estimated_hours), 0) AS est
      FROM work_packages wp JOIN statuses st ON st.id = wp.status_id
      WHERE wp.sprint_id IN (${sprintRows.map(() => '?').join(',')}) AND wp.project_id IN (${ph})
      GROUP BY wp.sprint_id, st.board_column`, today, ...sprintRows.map(s => s.id), ...ids) : [];
  const card = (s) => {
    const stages = Object.fromEntries(columns.map(c => [c.key, 0]));
    let overdue = 0; let est = 0;
    for (const x of sprintTasks) if (x.sprint_id === s.id) { stages[x.col] = (stages[x.col] || 0) + x.n; overdue += x.overdue || 0; est += x.est || 0; }
    const total = Object.values(stages).reduce((a, b) => a + b, 0);
    const done = (stages.closed || 0) + (stages.rejected || 0);
    const projs = all(`SELECT p.id, p.name, p.identifier, p.color FROM sprint_projects x JOIN projects p ON p.id = x.project_id WHERE x.sprint_id = ? ORDER BY p.name COLLATE NOCASE`, s.id);
    const days = Math.round((Date.parse(s.end_date) - Date.parse(today)) / 864e5);
    const length = Math.round((Date.parse(s.end_date) - Date.parse(s.start_date)) / 864e5) + 1;
    const elapsed = Math.min(length, Math.max(0, Math.round((Date.parse(today) - Date.parse(s.start_date)) / 864e5) + 1));
    return { id: s.id, code: `SPR-${s.id}`, name: s.name, goal: s.goal, state: s.state, start_date: s.start_date, end_date: s.end_date,
      days_left: days, length, elapsed, projects: projs, stages, total, done, overdue, estimated: Math.round(est * 10) / 10 };
  };
  const sprints = {
    current: sprintRows.filter(s => s.state === 'current').map(card).sort((a, b) => a.end_date.localeCompare(b.end_date)),
    planned: sprintRows.filter(s => s.state === 'planned').slice(0, 6).map(card),
    ended_recent: sprintRows.filter(s => s.state === 'ended').slice(-3).reverse().map(card),
  };

  // ---------- open tasks by type ----------
  const types = all(`SELECT t.id, t.name, t.color, COUNT(*) AS n FROM work_packages wp JOIN statuses st ON st.id = wp.status_id JOIN types t ON t.id = wp.type_id
                     WHERE wp.project_id IN (${ph}) AND st.is_closed = 0 GROUP BY t.id ORDER BY t.position`, ...ids);

  // ---------- team members ----------
  const people = all(`SELECT u.id, u.name, u.job_title,
        SUM(CASE WHEN st.board_column = 'new' THEN 1 ELSE 0 END) AS s_new,
        SUM(CASE WHEN st.board_column = 'design' THEN 1 ELSE 0 END) AS s_design,
        SUM(CASE WHEN st.board_column = 'develop' THEN 1 ELSE 0 END) AS s_develop,
        SUM(CASE WHEN st.board_column = 'testing' THEN 1 ELSE 0 END) AS s_testing,
        SUM(CASE WHEN st.is_closed = 0 THEN 1 ELSE 0 END) AS open_count,
        SUM(CASE WHEN st.is_closed = 0 AND wp.due_date < ? THEN 1 ELSE 0 END) AS overdue,
        SUM(CASE WHEN st.is_closed = 0 AND wp.due_date >= ? AND wp.due_date <= date(?, '+7 day') THEN 1 ELSE 0 END) AS due_week,
        SUM(CASE WHEN st.is_closed = 0 AND wp.sprint_id IN (${curPh}) THEN 1 ELSE 0 END) AS in_sprint,
        SUM(CASE WHEN st.is_closed = 1 AND wp.closed_on >= date(?, '-30 day') THEN 1 ELSE 0 END) AS closed_30,
        ROUND(SUM(CASE WHEN st.is_closed = 0 THEN COALESCE(wp.estimated_hours, 0) * (100 - wp.done_ratio) / 100.0 ELSE 0 END), 1) AS remaining_hours,
        COUNT(DISTINCT CASE WHEN st.is_closed = 0 THEN wp.project_id END) AS projects
      FROM users u
      LEFT JOIN work_packages wp ON wp.assignee_id = u.id AND wp.project_id IN (${ph})
      LEFT JOIN statuses st ON st.id = wp.status_id
      WHERE u.status = 'active' AND (u.id IN (SELECT user_id FROM team_members) OR wp.id IS NOT NULL)
      GROUP BY u.id ORDER BY u.name COLLATE NOCASE`, today, today, today, ...currentIds, today, ...ids);
  const hours = new Map(all(`SELECT user_id, ROUND(SUM(hours), 1) AS h FROM time_entries WHERE spent_on >= ? AND project_id IN (${ph}) GROUP BY user_id`, ws, ...ids).map(x => [x.user_id, x.h]));
  const teams = all(`SELECT t.id, t.name, t.lead_id FROM teams t ORDER BY t.name COLLATE NOCASE`).map(t => ({
    ...t, member_ids: all('SELECT user_id FROM team_members WHERE team_id = ? ORDER BY position IS NULL, position', t.id).map(x => x.user_id),
  }));
  const peopleOut = people.map(p => ({ ...p, hours_week: hours.get(p.id) || 0 }));

  // ---------- totals ----------
  const all30 = stageOf(null);
  const openTotal = ['new', 'design', 'develop', 'testing'].reduce((a, k) => a + (all30.stages[k] || 0), 0);
  const cur = sprints.current;
  const totals = {
    projects: projects.length,
    at_risk: projects.filter(p => p.status === 'at_risk').length,
    off_track: projects.filter(p => p.status === 'off_track').length,
    team_gaps: projects.filter(p => Object.values(p.positions || {}).some(x => x.status !== 'active')).length,
    open: openTotal, overdue: all30.overdue, unpicked: all30.unpicked, closed_30: all30.closed_30,
    sprints_running: cur.length,
    sprint_total: cur.reduce((a, s) => a + s.total, 0), sprint_done: cur.reduce((a, s) => a + s.done, 0),
    hours_month: get(`SELECT ROUND(COALESCE(SUM(hours), 0), 1) AS h FROM time_entries WHERE project_id IN (${ph}) AND spent_on >= ?`, ...ids, today.slice(0, 8) + '01').h,
  };

  // ---------- spent time (IST days) ----------
  const cal = calendar(); const hol = holidaySet();
  const istToday = istDay(Date.now());
  const back = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() - n); return x.toISOString().slice(0, 10); };
  // the heatmap's days: last 7 / 14 working days up to today, or the running sprint so far
  // the hours grid shows one running sprint's days (start → end); weekends and holidays come back as off days
  const range = 'sprint';
  const pickId = Number(req.query.sprint_id) || null;
  const sprintForRange = (pickId && cur.find(x => x.id === pickId)) || [...cur].sort((a, b) => b.total - a.total)[0] || null;
  let days = []; const offDays = [];
  if (sprintForRange) {
    for (let d = sprintForRange.start_date; d <= sprintForRange.end_date; d = back(d, -1)) { days.push(d); if (!isWorkingDay(d, cal, hol)) offDays.push(d); }
  } else {
    for (let d = istToday, guard = 0; days.length < 7 && guard < 30; d = back(d, 1), guard++) { days.unshift(d); if (!isWorkingDay(d, cal, hol)) offDays.push(d); }
  }
  const from = days[0] || istToday; const to = days[days.length - 1] || istToday;
  // running timers: their stretch so far counts for today
  const running = all(`SELECT t.*, u.name AS user_name, wp.subject, p.identifier || '-' || wp.number AS wp_key FROM wp_timers t
                       JOIN users u ON u.id = t.user_id JOIN work_packages wp ON wp.id = t.wp_id JOIN projects p ON p.id = wp.project_id
                       WHERE t.state = 'running' AND t.project_id IN (${ph}) ORDER BY t.run_started_at`, ...ids);
  const runH = (t) => runSeconds(t) / 3600;
  const r1 = (h) => Math.round(h * 10) / 10;
  const userDay = new Map(); const projDay = new Map();
  const add = (m, k, d, h) => { if (!m.has(k)) m.set(k, {}); m.get(k)[d] = (m.get(k)[d] || 0) + h; };
  for (const x of all(`SELECT user_id, project_id, spent_on, SUM(hours) AS h FROM time_entries WHERE project_id IN (${ph}) AND spent_on BETWEEN ? AND ? GROUP BY user_id, project_id, spent_on`, ...ids, from, to)) {
    add(userDay, x.user_id, x.spent_on, x.h); add(projDay, x.project_id, x.spent_on, x.h);
  }
  for (const t of running) { add(userDay, t.user_id, istToday, runH(t)); add(projDay, t.project_id, istToday, runH(t)); }
  const leaves = leaveMap(from, istToday);
  const capOf = (u) => (u && Number(u.daily_hours) > 0 ? Number(u.daily_hours) : cal.hours_per_day);
  const userCap = new Map(all('SELECT id, daily_hours FROM users').map(u => [u.id, capOf(u)]));
  const runningIds = new Set(running.map(t => t.user_id));
  for (const p of peopleOut) {
    const m = userDay.get(p.id) || {}; const lv = leaves.get(p.id);
    p.days = Object.fromEntries(days.map(d => [d, r1(m[d] || 0)]));
    p.leave = Object.fromEntries(days.filter(d => lv?.get(d)).map(d => [d, lv.get(d)]));
    p.capacity = userCap.get(p.id) || cal.hours_per_day;
    p.total = r1(days.reduce((a, d) => a + (m[d] || 0), 0));
    p.running = runningIds.has(p.id);
  }
  const projSpentAll = new Map(all(`SELECT project_id, SUM(hours) AS h FROM time_entries WHERE project_id IN (${ph}) GROUP BY project_id`, ...ids).map(x => [x.project_id, x.h]));
  const projEst = new Map(all(`SELECT project_id, SUM(COALESCE(estimated_hours, 0)) AS h FROM work_packages WHERE project_id IN (${ph}) GROUP BY project_id`, ...ids).map(x => [x.project_id, x.h]));
  for (const p of projects) {
    const m = projDay.get(p.id) || {};
    p.days = Object.fromEntries(days.map(d => [d, r1(m[d] || 0)]));
    p.total = r1(days.reduce((a, d) => a + (m[d] || 0), 0));
    p.spent_all = r1((projSpentAll.get(p.id) || 0) + running.filter(t => t.project_id === p.id).reduce((a, t) => a + runH(t), 0));
    p.estimated = r1(projEst.get(p.id) || 0);
  }
  // spent on each running sprint's tasks (all time, + running now)
  for (const sc of [...sprints.current, ...sprints.planned]) {
    const h = get(`SELECT COALESCE(SUM(te.hours), 0) AS h FROM time_entries te JOIN work_packages wp ON wp.id = te.wp_id WHERE wp.sprint_id = ? AND wp.project_id IN (${ph})`, sc.id, ...ids).h;
    const live = running.filter(t => get('SELECT sprint_id FROM work_packages WHERE id = ?', t.wp_id)?.sprint_id === sc.id).reduce((a, t) => a + runH(t), 0);
    sc.spent = r1(h + live);
  }
  // this week (Mon → today, IST): hours and team capacity (team members' working days less leave)
  const wkDay = (new Date(`${istToday}T00:00:00Z`).getUTCDay() + 6) % 7; const wk = back(istToday, wkDay);
  const weekHours = get(`SELECT COALESCE(SUM(hours), 0) AS h FROM time_entries WHERE project_id IN (${ph}) AND spent_on BETWEEN ? AND ?`, ...ids, wk, istToday).h
    + running.reduce((a, t) => a + runH(t), 0);
  const members = all('SELECT DISTINCT tm.user_id AS id, u.daily_hours FROM team_members tm JOIN users u ON u.id = tm.user_id WHERE u.status = \'active\'');
  const wkLeaves = leaveMap(wk, istToday, members.map(m => m.id));
  let weekCap = 0;
  for (let d = wk; d <= istToday; d = back(d, -1)) if (isWorkingDay(d, cal, hol)) for (const m of members) weekCap += capOf(m) * (1 - (wkLeaves.get(m.id)?.get(d) || 0));
  totals.week_hours = r1(weekHours); totals.week_capacity = r1(weekCap);
  totals.in_progress = all30.stages.develop || 0; totals.testing = all30.stages.testing || 0;
  const working = running.map(t => ({ user_id: t.user_id, user_name: t.user_name, wp_id: t.wp_id, wp_key: t.wp_key, subject: t.subject }));
  res.json({ columns, totals, stages: all30.stages, types, sprints, projects, people: peopleOut, teams, today, days, off_days: offDays, today_ist: istToday, range, grid_sprint: sprintForRange ? { id: sprintForRange.id, code: sprintForRange.code, name: sprintForRange.name } : null, working });
});

export default r;
