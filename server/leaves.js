// Leave days and per-person capacity: working days (week off days and holidays left out) minus leave, × daily hours.
import { all, run } from './db.js';
import { todayISO } from './util.js';
import { calendar, isWorkingDay, holidaySet } from './calendar.js';

export const LEAVE_TYPES = ['Casual', 'Sick', 'Planned', 'Other'];
const next = (iso) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };

export function workingDayList(a, b, cal = calendar(), hol = holidaySet()) {
  const out = [];
  if (!a || !b || b < a) return out;
  for (let d = a; d <= b; d = next(d)) if (isWorkingDay(d, cal, hol)) out.push(d);
  return out;
}

// user id → Map(day → portion), for leave between a and b
export function leaveMap(a, b, userIds = null) {
  const m = new Map();
  if (!a || !b || b < a) return m;
  const rows = userIds
    ? (userIds.length ? all(`SELECT user_id, day, portion FROM leaves WHERE day BETWEEN ? AND ? AND user_id IN (${userIds.map(() => '?').join(',')})`, a, b, ...userIds) : [])
    : all('SELECT user_id, day, portion FROM leaves WHERE day BETWEEN ? AND ?', a, b);
  for (const x of rows) { if (!m.has(x.user_id)) m.set(x.user_id, new Map()); m.get(x.user_id).set(x.day, x.portion); }
  return m;
}

// leave days (sum of portions) a person has on working days between a and b
export function leaveDays(map, userId, a, b, cal = calendar(), hol = holidaySet()) {
  const days = map.get(userId);
  if (!days) return 0;
  let n = 0;
  for (const [d, p] of days) if (d >= a && d <= b && isWorkingDay(d, cal, hol)) n += p;
  return n;
}

// Present: the first request a signed-in person makes on a day marks them present for that whole day
// (remembered in memory, so the database is touched about once a day per person; last seen every 10 minutes).
const seen = new Map(); // user id → { day, at }
export function markPresent(req, _res, next) {
  try {
    const uid = req.user?.id;
    if (uid) {
      const day = todayISO(); const now = Date.now(); const s = seen.get(uid);
      if (!s || s.day !== day || now - s.at > 10 * 60 * 1000) {
        const at = new Date().toISOString();
        run(`INSERT INTO attendance(user_id, day, first_at, last_at) VALUES(?,?,?,?)
          ON CONFLICT(user_id, day) DO UPDATE SET last_at = excluded.last_at`, uid, day, at, at);
        seen.set(uid, { day, at: now });
      }
    }
  } catch { /* never block a request over attendance */ }
  next();
}
