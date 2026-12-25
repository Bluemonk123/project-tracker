// Old timers left running overnight, from before the 10 PM day cut-off: find the logged stretches that ran past the
// cut-off and cut them to it. Nothing changes until an admin ticks them; the old values go to the audit log.
import { all, get, run, tx } from './db.js';
import { cutoffFor, istDay } from './timers.js';

const LOGGED = ['Work timer', 'Work timer (task closed)', 'Work timer (task reassigned)']; // written by the timer itself
export const CUT_COMMENT = 'Work timer (cut at the day cut-off)';
const DAY = 86400000; const HOUR = 3600000; const IST = 330 * 60000;
const midnight = (day) => Date.parse(`${day}T00:00:00Z`) - IST; // 00:00 IST of that day
const nextDay = (day) => new Date(Date.parse(`${day}T00:00:00Z`) + DAY).toISOString().slice(0, 10);
const r2 = (n) => Math.round(n * 100) / 100;

// A stretch was logged when it ended, one entry per day it ran on, so: end = when it was logged, start = end − hours.
export function findOvernight() {
  const rows = all(`SELECT te.*, u.name AS user_name, wp.subject, p.identifier || '-' || wp.number AS wp_key
                    FROM time_entries te JOIN users u ON u.id = te.user_id JOIN work_packages wp ON wp.id = te.wp_id JOIN projects p ON p.id = wp.project_id
                    WHERE te.comment IN (${LOGGED.map(() => '?').join(',')}) ORDER BY te.id`, ...LOGGED);
  const groups = []; const last = new Map();
  for (const e of rows) {
    const k = `${e.user_id}|${e.wp_id}`; const at = Date.parse(`${e.created_at.replace(' ', 'T')}Z`);
    const g = last.get(k); const prev = g?.entries.at(-1);
    if (g && Math.abs(at - g.end) <= 2000 && e.spent_on === nextDay(prev.spent_on)) { g.entries.push(e); g.end = at; } else { const n = { entries: [e], end: at }; last.set(k, n); groups.push(n); }
  }
  const out = [];
  for (const { entries, end } of groups) {
    const first = entries[0]; const hours = entries.reduce((s, e) => s + e.hours, 0); const start = end - hours * HOUR;
    const lastDay = entries.at(-1).spent_on;
    // the days must fit the hours (within 2 minutes); if not, someone edited the entry by hand and it is left alone
    const fits = start >= midnight(first.spent_on) - 120000 && start < midnight(first.spent_on) + DAY + 120000
      && (entries.length === 1 || Math.abs(end - (midnight(lastDay) + entries.at(-1).hours * HOUR)) < 120000);
    if (!fits) continue;
    const cut = cutoffFor(start);
    if (!Number.isFinite(cut) || end <= cut + 60000) continue;
    out.push({
      id: first.id, entry_ids: entries.map(e => e.id), user_id: first.user_id, user_name: first.user_name, wp_id: first.wp_id, wp_key: first.wp_key, subject: first.subject,
      started_at: new Date(start).toISOString(), ended_at: new Date(end).toISOString(), cut_at: new Date(cut).toISOString(),
      hours: r2(hours), new_hours: Math.max(0.01, r2((cut - start) / HOUR)),
      overnight: end >= midnight(istDay(cut - 1)) + (istDay(cut - 1) === istDay(start) ? DAY : 0) + 2 * HOUR, // still running after 2 AM
    });
  }
  return out.sort((a, b) => b.started_at.localeCompare(a.started_at));
}

export function cutOvernight(ids, actorId, ip) {
  const want = new Set(ids.map(Number));
  return tx(() => {
    const items = findOvernight().filter(x => want.has(x.id));
    for (const x of items) {
      const old = x.entry_ids.map(id => get('SELECT * FROM time_entries WHERE id = ?', id));
      const start = Date.parse(x.started_at); const cut = Date.parse(x.cut_at); const end = Date.parse(x.ended_at);
      // the timer this stretch belongs to: its total drops by the same hours
      const t = all('SELECT * FROM wp_timers WHERE wp_id = ? AND user_id = ? ORDER BY id DESC', x.wp_id, x.user_id)
        .find(w => Date.parse(w.started_at) <= start + 60000 && (!w.stopped_at || Date.parse(w.stopped_at) >= end - 5000));
      run('INSERT INTO audit_log(actor_id, action, entity_type, entity_id, details, ip) VALUES(?,?,?,?,?,?)', actorId, 'OVERNIGHT_TIME_CUT', 'work_package', x.wp_id,
        JSON.stringify({ started_at: x.started_at, ended_at: x.ended_at, cut_at: x.cut_at, hours: x.hours, new_hours: x.new_hours, entries: old, timer: t || null }), ip || null);
      for (const e of old) {
        const from = Math.max(start, midnight(e.spent_on)); const to = Math.min(cut, midnight(e.spent_on) + DAY);
        const h = e.id === x.id ? Math.max(0.01, r2((to - from) / HOUR)) : r2((to - from) / HOUR);
        if (h >= 0.01) run('UPDATE time_entries SET hours = ?, comment = ? WHERE id = ?', h, CUT_COMMENT, e.id);
        else run('DELETE FROM time_entries WHERE id = ?', e.id); // a day wholly after the cut-off
      }
      if (t) {
        const secs = Math.max(0, t.seconds - Math.round((end - cut) / 1000));
        const endedHere = t.stopped_at && Math.abs(Date.parse(t.stopped_at) - end) <= 5000;
        run('UPDATE wp_timers SET seconds = ?, hours = ?, stopped_at = ?, time_entry_id = ? WHERE id = ?', secs, t.hours == null ? null : r2(secs / 3600),
          endedHere ? x.cut_at : t.stopped_at, x.entry_ids.includes(t.time_entry_id) ? x.id : t.time_entry_id, t.id);
      }
    }
    return { fixed: items.length, removed_hours: r2(items.reduce((s, x) => s + x.hours - x.new_hours, 0)) };
  });
}
