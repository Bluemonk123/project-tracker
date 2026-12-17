// Work timers on tasks: Start → Pause / Resume → Stop. Each person has their own timer per task, and can run
// timers on several tasks at the same time (starting or resuming one leaves the others running). Stopping (or the task reaching a closed status) records the start and stop time
// and the worked hours. Each running stretch is logged as time spent on the day(s) it ran, when it is paused or stopped
// (so Spent, the User Board and Timelines put the hours on the right days).
import { get, all, run } from './db.js';

const nowIso = () => new Date().toISOString();
const localDay = (iso) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
// seconds worked so far: the finished segments plus the running one
export const elapsed = (t, at = Date.now()) => t.seconds + (t.state === 'running' && t.run_started_at ? Math.max(0, Math.round((at - Date.parse(t.run_started_at)) / 1000)) : 0);

export const activeTimer = (wpId, userId) => get("SELECT * FROM wp_timers WHERE wp_id = ? AND user_id = ? AND state IN ('running','paused') ORDER BY id DESC LIMIT 1", wpId, userId);
// the last finished timer, shown when no timer is running (its start / stop dates and hours)
export const lastTimer = (wpId, userId) => get("SELECT * FROM wp_timers WHERE wp_id = ? AND user_id = ? AND state = 'stopped' ORDER BY id DESC LIMIT 1", wpId, userId);

// seconds = finished stretches; run_seconds = the running stretch so far, worked out on the server's clock, so the
// page counts on from there with its own timer and never reads a person's computer clock (which may be off).
export const runSeconds = (t, at = Date.now()) => (t.state === 'running' && t.run_started_at ? Math.max(0, Math.round((at - Date.parse(t.run_started_at)) / 1000)) : 0);
export const timerView = (t) => (t ? { id: t.id, state: t.state, started_at: t.started_at, stopped_at: t.stopped_at, seconds: t.seconds, run_seconds: runSeconds(t), run_started_at: t.state === 'running' ? t.run_started_at : null } : null);

// Log one running stretch (run_started_at → now) as time spent, split at midnight so each day gets its own hours.
function logStretch(t, comment = 'Work timer') {
  if (t.state !== 'running' || !t.run_started_at) return null;
  let start = new Date(t.run_started_at); const end = new Date();
  let id = null;
  while (start < end) {
    const midnight = new Date(start); midnight.setHours(24, 0, 0, 0);
    const stop = midnight < end ? midnight : end;
    const h = Math.round(((stop - start) / 3600000) * 100) / 100;
    if (h >= 0.01) id = run('INSERT INTO time_entries(project_id, wp_id, user_id, spent_on, hours, activity, comment) VALUES(?,?,?,?,?,?,?)',
      t.project_id, t.wp_id, t.user_id, localDay(start.toISOString()), Math.min(24, h), 'Development', comment).id;
    start = stop;
  }
  return id;
}

function pause(t) {
  if (t.state !== 'running') return;
  logStretch(t);
  run("UPDATE wp_timers SET state = 'paused', seconds = ?, run_started_at = NULL WHERE id = ?", elapsed(t), t.id);
}

export function startTimer(wp, userId) {
  if (activeTimer(wp.id, userId)) return resumeTimer(wp, userId);
  const at = nowIso();
  run("INSERT INTO wp_timers(wp_id, user_id, project_id, state, started_at, run_started_at, seconds) VALUES(?,?,?,'running',?,?,0)", wp.id, userId, wp.project_id, at, at);
}

export function pauseTimer(wp, userId) {
  const t = activeTimer(wp.id, userId);
  if (t) pause(t);
}

export function resumeTimer(wp, userId) {
  const t = activeTimer(wp.id, userId);
  if (!t || t.state === 'running') return;
  run("UPDATE wp_timers SET state = 'running', run_started_at = ? WHERE id = ?", nowIso(), t.id);
}

// Finish a timer: the last running stretch is logged (earlier stretches were logged at each pause), and the
// timer records its stop time and total hours.
export function finishTimer(t, comment = 'Work timer', byClose = false) {
  const secs = elapsed(t);
  const entryId = logStretch(t, comment);
  const hours = Math.round((secs / 3600) * 100) / 100;
  run("UPDATE wp_timers SET state = 'stopped', seconds = ?, run_started_at = NULL, stopped_at = ?, hours = ?, time_entry_id = COALESCE(?, time_entry_id), closed_stop = ? WHERE id = ?", secs, new Date().toISOString(), hours, entryId, byClose ? 1 : 0, t.id);
}

export function stopTimer(wp, userId) {
  const t = activeTimer(wp.id, userId);
  if (t) finishTimer(t);
}

// The task reached a closed status: every running or paused timer on it stops and is recorded.
export function stopTimersForTask(wpId) {
  for (const t of all("SELECT * FROM wp_timers WHERE wp_id = ? AND state IN ('running','paused')", wpId)) finishTimer(t, 'Work timer (task closed)', true);
}

// The task was reopened (moved out of Closed / Rejected): each timer the closing stopped goes back to Paused with its
// hours kept, so the person can Resume where they left off. Hours already logged stay logged.
export function reopenTimersForTask(wpId) {
  for (const t of all("SELECT * FROM wp_timers WHERE wp_id = ? AND state = 'stopped' AND closed_stop = 1 ORDER BY id DESC", wpId)) {
    if (activeTimer(wpId, t.user_id)) continue;
    run("UPDATE wp_timers SET state = 'paused', stopped_at = NULL, hours = NULL, closed_stop = 0, run_started_at = NULL WHERE id = ?", t.id);
  }
  run("UPDATE wp_timers SET closed_stop = 0 WHERE wp_id = ? AND closed_stop = 1", wpId);
}

// The signed-in person's timer on each of these tasks (running or paused), for the board cards.
// Everyone else's running / paused timers on each of these tasks, with their names, so anyone can see who is
// working on a task right now (read only: each person controls only their own timer).
export function otherTimers(wpIds, userId) {
  const out = new Map();
  if (!wpIds.length) return out;
  for (const t of all(`SELECT t.*, u.name AS user_name FROM wp_timers t JOIN users u ON u.id = t.user_id
                       WHERE t.user_id <> ? AND t.state IN ('running','paused') AND t.wp_id IN (${wpIds.map(() => '?').join(',')})
                       ORDER BY t.state = 'running' DESC, t.id`, userId, ...wpIds)) {
    if (!out.has(t.wp_id)) out.set(t.wp_id, []);
    out.get(t.wp_id).push({ ...timerView(t), user_id: t.user_id, user_name: t.user_name });
  }
  return out;
}

export function myTimers(wpIds, userId) {
  if (!wpIds.length) return new Map();
  return new Map(all(`SELECT * FROM wp_timers WHERE user_id = ? AND state IN ('running','paused') AND wp_id IN (${wpIds.map(() => '?').join(',')}) ORDER BY id`, userId, ...wpIds).map(t => [t.wp_id, timerView(t)]));
}
