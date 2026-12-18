// Work timers on tasks: Start → Pause / Resume → Stop. Each person has their own timer per task, and can run
// timers on several tasks at the same time (starting or resuming one leaves the others running). Stopping (or the task reaching a closed status) records the start and stop time
// and the worked hours. Each running stretch is logged as time spent on the day(s) it ran, when it is paused or stopped
// (so Spent, the User Board and Timelines put the hours on the right days).
import { get, all, run } from './db.js';

const nowIso = () => new Date().toISOString();
// Work days are Indian Standard Time (UTC+05:30, no daylight saving), whatever the server's own time zone is.
const IST_MS = 330 * 60000;
export const istDay = (ms) => new Date(ms + IST_MS).toISOString().slice(0, 10);
const istMidnightAfter = (ms) => { const d = new Date(ms + IST_MS); d.setUTCHours(24, 0, 0, 0); return d.getTime() - IST_MS; };
// Day cut-off (IST): a timer running at 10:00 PM is paused at 10:00 PM (hours counted up to then). Resumed after
// 10:00 PM it runs until 2:00 AM at most; resumed after 2:00 AM it works as usual until the next 10:00 PM.
// TIMER_CUTOFF_HOUR (1-24, default 22) moves the evening cut-off; 'off' turns cut-offs off (tests).
export const cutoffHour = () => { const h = Number(process.env.TIMER_CUTOFF_HOUR); return Number.isFinite(h) && h > 0 && h <= 24 ? h : 22; };
export const LATE_CUTOFF_HOUR = 2; // the late-night limit after resuming past the evening cut-off
const istAt = (ms, hour, dayOffset = 0) => { const d = new Date(ms + IST_MS); d.setUTCHours(hour, 0, 0, 0); return d.getTime() - IST_MS + dayOffset * 86400000; };
export function cutoffFor(runStartMs) {
  if (/^off$/i.test(String(process.env.TIMER_CUTOFF_HOUR || ''))) return Infinity;
  const late = istAt(runStartMs, LATE_CUTOFF_HOUR);  // 2:00 AM of the start's IST day
  if (runStartMs < late) return late;                  // resumed between midnight and 2 AM
  const evening = istAt(runStartMs, cutoffHour());     // 10:00 PM of the start's IST day
  if (runStartMs < evening) return evening;            // usual day: pause at 10 PM
  return istAt(runStartMs, LATE_CUTOFF_HOUR, 1);       // resumed after 10 PM: until 2 AM
}
const runEnd = (t, at = Date.now()) => Math.min(at, cutoffFor(Date.parse(t.run_started_at)));
// seconds worked so far: the finished segments plus the running one (never past the day cut-off)
export const elapsed = (t, at = Date.now()) => t.seconds + (t.state === 'running' && t.run_started_at ? Math.max(0, Math.round((runEnd(t, at) - Date.parse(t.run_started_at)) / 1000)) : 0);

export const activeTimer = (wpId, userId) => get("SELECT * FROM wp_timers WHERE wp_id = ? AND user_id = ? AND state IN ('running','paused') ORDER BY id DESC LIMIT 1", wpId, userId);
// the last finished timer, shown when no timer is running (its start / stop dates and hours)
export const lastTimer = (wpId, userId) => get("SELECT * FROM wp_timers WHERE wp_id = ? AND user_id = ? AND state = 'stopped' ORDER BY id DESC LIMIT 1", wpId, userId);

// seconds = finished stretches; run_seconds = the running stretch so far, worked out on the server's clock, so the
// page counts on from there with its own timer and never reads a person's computer clock (which may be off).
export const runSeconds = (t, at = Date.now()) => (t.state === 'running' && t.run_started_at ? Math.max(0, Math.round((runEnd(t, at) - Date.parse(t.run_started_at)) / 1000)) : 0);
// how long the running stretch may still grow before the cut-off (the page stops counting there)
const runLimit = (t) => {
  if (t.state !== 'running' || !t.run_started_at) return null;
  const cut = cutoffFor(Date.parse(t.run_started_at));
  return Number.isFinite(cut) ? Math.max(0, Math.round((cut - Date.parse(t.run_started_at)) / 1000)) : null;
};
export const timerView = (t) => (t ? { id: t.id, user_id: t.user_id, user_name: t.user_name ?? get('SELECT name FROM users WHERE id = ?', t.user_id)?.name ?? null, state: t.state, started_at: t.started_at, stopped_at: t.stopped_at, seconds: t.seconds, run_seconds: runSeconds(t), run_limit: runLimit(t), run_started_at: t.state === 'running' ? t.run_started_at : null, auto_paused_at: t.state === 'paused' ? t.auto_paused_at || null : null } : null);

// Log one running stretch (run_started_at → end, never past the day cut-off) as time spent, split at IST midnight
// so each day gets its own hours.
function logStretch(t, comment = 'Work timer', endMs = Date.now()) { // eslint-disable-line default-param-last
  if (t.state !== 'running' || !t.run_started_at) return null;
  let start = Date.parse(t.run_started_at); const end = runEnd(t, endMs);
  let id = null;
  while (start < end) {
    const stop = Math.min(istMidnightAfter(start), end);
    const h = Math.round(((stop - start) / 3600000) * 100) / 100;
    if (h >= 0.01) id = run('INSERT INTO time_entries(project_id, wp_id, user_id, spent_on, hours, activity, comment) VALUES(?,?,?,?,?,?,?)',
      t.project_id, t.wp_id, t.user_id, istDay(start), Math.min(24, h), 'Development', comment).id;
    start = stop;
  }
  return id;
}

function pause(t, { auto = false, at = Date.now() } = {}) {
  if (t.state !== 'running') return;
  logStretch(t, auto ? 'Work timer (paused at the cut-off)' : 'Work timer', at);
  run("UPDATE wp_timers SET state = 'paused', seconds = ?, run_started_at = NULL, auto_paused_at = ? WHERE id = ?", elapsed(t, at), auto ? new Date(cutoffFor(Date.parse(t.run_started_at))).toISOString() : null, t.id);
}

// Pause every timer that ran past its day cut-off (10:00 PM IST), counting its hours only up to the cut-off.
// Runs every minute, from the host's cron job and before timers are shown, so a late check never adds time.
let lastCut = 0;
export function autoCutoff(at = Date.now(), { force = false } = {}) {
  if (!force && at - lastCut < 15000) return 0; // checked at most every 15 s (hours are capped at the cut-off anyway)
  lastCut = at;
  let n = 0;
  for (const t of all("SELECT * FROM wp_timers WHERE state = 'running' AND run_started_at IS NOT NULL")) {
    if (at >= cutoffFor(Date.parse(t.run_started_at))) { pause(t, { auto: true, at }); n++; }
  }
  return n;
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
  run("UPDATE wp_timers SET state = 'running', run_started_at = ?, auto_paused_at = NULL WHERE id = ?", nowIso(), t.id);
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

// The task was reassigned: anyone else's running / paused timer on it is stopped and its hours recorded (only the
// assignee works the task's timer; the new assignee starts their own).
export function stopTimersOfOthers(wpId, keepUserId) {
  for (const t of all("SELECT * FROM wp_timers WHERE wp_id = ? AND state IN ('running','paused') AND user_id IS NOT ?", wpId, keepUserId ?? null)) finishTimer(t, 'Work timer (task reassigned)');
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
// The task's timer, the same for everyone who opens it: the current assignee's running / paused timer, else their
// last finished one. Only the assignee controls it (on an unassigned task anyone may start it and becomes the assignee).
export function taskTimer(wp) {
  if (!wp.assignee_id) return null;
  return timerView(activeTimer(wp.id, wp.assignee_id) || lastTimer(wp.id, wp.assignee_id) || null);
}

// Board cards: each task's running / paused timer: the current assignee's.
export function cardTimers(rows) {
  const out = new Map();
  if (!rows.length) return out;
  const byWp = new Map();
  for (const t of all(`SELECT t.*, u.name AS user_name FROM wp_timers t JOIN users u ON u.id = t.user_id
                       WHERE t.state IN ('running','paused') AND t.wp_id IN (${rows.map(() => '?').join(',')}) ORDER BY t.id`, ...rows.map(w => w.id))) {
    if (!byWp.has(t.wp_id)) byWp.set(t.wp_id, []);
    byWp.get(t.wp_id).push(t);
  }
  for (const w of rows) {
    const list = byWp.get(w.id) || [];
    const t = w.assignee_id && list.find(x => x.user_id === w.assignee_id);
    if (t) out.set(w.id, timerView(t));
  }
  return out;
}
