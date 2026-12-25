// Too many hours on the timesheet: finds timers left running past the day cut-off (from before that rule existed),
// and days where one person has more hours than a day allows. Each row carries a suggested number of hours; an admin
// checks them, changes them if needed and saves the ticked ones. The old values go to the audit log.
import { all, get, run, tx } from './db.js';
import { cutoffFor } from './timers.js';
import { calendar } from './calendar.js';

export const CUT_COMMENT = 'Work timer (cut at the day cut-off)';
export const CHECKED_COMMENT = 'Work timer (hours corrected by an admin)';
const DAY = 86400000; const HOUR = 3600000; const NEAR = 120000; // 2 minutes
const IST = 330 * 60000;
const r2 = (n) => Math.round(n * 100) / 100;
const at0 = (day, off) => Date.parse(`${day}T00:00:00Z`) - off; // midnight of that day on a clock `off` ahead of UTC
const nextDay = (day) => new Date(Date.parse(`${day}T00:00:00Z`) + DAY).toISOString().slice(0, 10);
const logged = (e) => Date.parse(`${e.created_at.replace(' ', 'T')}Z`);
const isTimer = (e) => String(e.comment || '').startsWith('Work timer');
const RAW = new Set(['Work timer', 'Work timer (task closed)', 'Work timer (task reassigned)']); // as the timer wrote it

// new total spread over the entries, earliest first (what is left over drops off the end)
const spread = (entries, hours) => { let left = hours; return entries.map(e => { const h = r2(Math.min(e.hours, Math.max(0, left))); left = r2(left - h); return h; }); };

// The timer an entry was logged by: the latest one on that task and person that had started by then.
function timerOf(timers, e, end) { return (timers.get(`${e.user_id}|${e.wp_id}`) || []).find(t => Date.parse(t.started_at) <= end + 5000) || null; }

// The versions of the app wrote hours differently: until 15 Dec 2026 the whole total on the start day (in pieces of at
// most 24 h), then one entry per day split at the server's midnight, and since 18 Dec split at Indian midnight.
function readStretch(entries, end, t) {
  const total = entries.reduce((s, e) => s + e.hours, 0); const start = end - total * HOUR;
  const first = entries[0]; const last = entries.at(-1);
  const wholeTimer = t?.stopped_at && Math.abs(Date.parse(t.stopped_at) - end) <= 5000 && Math.abs(t.seconds - total * 3600) < 120;
  if (wholeTimer && Math.abs(Date.parse(t.started_at) - start) > NEAR) return { total, start: Date.parse(t.started_at), sure: false }; // it was paused in between: when is not known
  const sure = [IST, 0].some(off => {
    if (start < at0(first.spent_on, off) - NEAR || start >= at0(first.spent_on, off) + DAY + NEAR) return false;
    return entries.length === 1 || last.spent_on === first.spent_on || Math.abs(end - (at0(last.spent_on, off) + last.hours * HOUR)) < NEAR;
  });
  return { total, start, sure };
}

export function findOvernight({ limit = 10 } = {}) {
  const rows = all(`SELECT te.*, u.name AS user_name, u.daily_hours, wp.subject, p.identifier || '-' || wp.number AS wp_key
                    FROM time_entries te JOIN users u ON u.id = te.user_id LEFT JOIN work_packages wp ON wp.id = te.wp_id LEFT JOIN projects p ON p.id = wp.project_id ORDER BY te.id`);
  const timers = new Map();
  for (const t of all('SELECT * FROM wp_timers ORDER BY id DESC')) { const k = `${t.user_id}|${t.wp_id}`; if (!timers.has(k)) timers.set(k, []); timers.get(k).push(t); }
  const base = (e) => ({ key: `e${e.id}`, user_id: e.user_id, user_name: e.user_name, wp_id: e.wp_id, wp_key: e.wp_key, subject: e.subject || e.comment || '' });
  const out = []; const taken = new Map(); // entry id → hours after the suggestion

  // 1. timers that ran past the cut-off
  const groups = []; const open = new Map();
  for (const e of rows) {
    if (!RAW.has(e.comment) || !e.wp_id) continue;
    const k = `${e.user_id}|${e.wp_id}`; const g = open.get(k); const prev = g?.entries.at(-1);
    if (g && Math.abs(logged(e) - g.end) <= 2000 && (e.spent_on === nextDay(prev.spent_on) || (e.spent_on === prev.spent_on && prev.hours === 24))) g.entries.push(e);
    else { const n = { entries: [e], end: logged(e) }; open.set(k, n); groups.push(n); }
  }
  for (const { entries, end } of groups) {
    const t = timerOf(timers, entries[0], end);
    const { total, start, sure } = readStretch(entries, end, t);
    const cut = cutoffFor(start);
    if (!Number.isFinite(cut) || end <= cut + 60000 || (!sure && total <= limit)) continue;
    const suggested = Math.min(r2(total), Math.max(0.01, r2((cut - start) / HOUR)));
    if (suggested >= r2(total)) continue;
    entries.forEach((e, i) => taken.set(e.id, spread(entries, suggested)[i]));
    // ticked when it is certain: ran without a pause, and past 2 AM
    const late = cutoffFor(cut + 60000);
    out.push({ ...base(entries[0]), kind: sure ? 'overnight' : 'paused', entry_ids: entries.map(e => e.id), day: entries[0].spent_on,
      started_at: new Date(start).toISOString(), ended_at: new Date(end).toISOString(), cut_at: new Date(cut).toISOString(), timer_id: t?.id || null,
      hours: r2(total), suggested, tick: sure && end >= Math.min(late, cut + 4 * HOUR) });
  }

  // 2. days with more than `limit` hours for one person (several timers at once, or a wrong entry), after the cuts above
  const days = new Map();
  for (const e of rows) { const k = `${e.user_id}|${e.spent_on}`; if (!days.has(k)) days.set(k, []); days.get(k).push(e); }
  const perDay = calendar().hours_per_day;
  for (const list of days.values()) {
    const sum = list.reduce((s, e) => s + (taken.get(e.id) ?? e.hours), 0);
    if (sum <= limit + 0.005) continue;
    const target = list[0].daily_hours ?? perDay;
    for (const e of list) {
      if (taken.has(e.id) || e.comment === CHECKED_COMMENT) continue;
      out.push({ ...base(e), kind: 'day', entry_ids: [e.id], day: e.spent_on, day_total: r2(sum), by_hand: !isTimer(e), timer_id: isTimer(e) ? timerOf(timers, e, logged(e))?.id || null : null,
        hours: e.hours, suggested: Math.min(e.hours, Math.max(0.01, r2(e.hours * target / sum))), tick: false });
    }
  }
  return out.sort((a, b) => a.user_name.localeCompare(b.user_name) || b.day.localeCompare(a.day) || b.hours - a.hours);
}

// items = [{ key, hours }]: the hours each ticked row should have (less than now; 0 removes it)
export function cutOvernight(items, { limit, actorId, ip } = {}) {
  const want = new Map(items.map(i => [String(i.key), Number(i.hours)]));
  return tx(() => {
    let fixed = 0; let removed = 0;
    for (const x of findOvernight({ limit })) {
      const hours = want.get(x.key);
      if (hours == null || !Number.isFinite(hours) || hours < 0 || r2(hours) >= x.hours) continue;
      const old = x.entry_ids.map(id => get('SELECT * FROM time_entries WHERE id = ?', id));
      const t = x.timer_id ? get('SELECT * FROM wp_timers WHERE id = ?', x.timer_id) : null;
      run('INSERT INTO audit_log(actor_id, action, entity_type, entity_id, details, ip) VALUES(?,?,?,?,?,?)', actorId || null, 'OVERNIGHT_TIME_CUT', 'work_package', x.wp_id,
        JSON.stringify({ kind: x.kind, started_at: x.started_at, ended_at: x.ended_at, hours: x.hours, new_hours: r2(hours), entries: old, timer: t }), ip || null);
      const next = spread(old, r2(hours)); const comment = x.kind === 'day' ? CHECKED_COMMENT : CUT_COMMENT;
      old.forEach((e, i) => {
        if (next[i] >= 0.01) run('UPDATE time_entries SET hours = ?, comment = ? WHERE id = ?', next[i], isTimer(e) ? comment : e.comment, e.id);
        else run('DELETE FROM time_entries WHERE id = ?', e.id);
      });
      if (t) { // the timer's own total drops by the same hours
        const secs = Math.max(0, t.seconds - Math.round((x.hours - hours) * 3600));
        const endedHere = x.kind === 'overnight' && t.stopped_at && Math.abs(Date.parse(t.stopped_at) - Date.parse(x.ended_at)) <= 5000;
        run('UPDATE wp_timers SET seconds = ?, hours = ?, stopped_at = ?, time_entry_id = ? WHERE id = ?', secs, t.hours == null ? null : r2(secs / 3600),
          endedHere ? x.cut_at : t.stopped_at, x.entry_ids.includes(t.time_entry_id) ? (next[0] >= 0.01 ? x.entry_ids[0] : null) : t.time_entry_id, t.id);
      }
      fixed += 1; removed += x.hours - hours;
    }
    return { fixed, removed_hours: r2(removed) };
  });
}
