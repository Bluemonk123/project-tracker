// Trash: a deleted task is kept for 30 days and can be restored with everything on it (comments, history, files,
// timers, watchers, links, sign-off lines). The task really leaves work_packages, so no list, count or report has to
// know about the Trash; its rows are kept here as a copy. Which tables belong to a task is read from the database's own
// foreign keys, so a table added later is covered too. File rows (attachments) have no foreign key and stay in place.
import fs from 'node:fs';
import path from 'node:path';
import { get, all, run, tx, UPLOAD_DIR } from './db.js';
import { fail } from './access.js';
import { stopTimersForTask, reopenTimersForTask } from './timers.js';

export const TRASH_DAYS = 30;
const q = (n) => `"${String(n).replace(/"/g, '""')}"`;
const columns = (t) => all(`PRAGMA table_info(${q(t)})`);
const fks = (t) => all(`PRAGMA foreign_key_list(${q(t)})`);

// every table column that points at a task: { table, col, cascade }
function taskRefs() {
  const out = [];
  for (const { name } of all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")) {
    for (const f of fks(name)) if (f.table === 'work_packages') out.push({ table: name, col: f.from, cascade: f.on_delete === 'CASCADE' });
  }
  return out;
}

// Move a task to the Trash. key: DEVIT-12 etc.
export function trashTask(wp, userId) {
  return tx(() => {
    stopTimersForTask(wp.id); // a running timer's hours are recorded first
    const data = { wp: get('SELECT * FROM work_packages WHERE id = ?', wp.id), rows: {}, relink: [] };
    for (const { table, col, cascade } of taskRefs()) {
      if (cascade) {
        const seen = new Set((data.rows[table] || []).map(r => JSON.stringify(r)));
        const rows = all(`SELECT * FROM ${q(table)} WHERE ${q(col)} = ?`, wp.id).filter(r => !seen.has(JSON.stringify(r)));
        if (rows.length) data.rows[table] = [...(data.rows[table] || []), ...rows];
      } else {
        const ids = all(`SELECT rowid AS id FROM ${q(table)} WHERE ${q(col)} = ?`, wp.id).map(r => r.id);
        if (ids.length) data.relink.push({ table, col, ids });
      }
    }
    const id = run('INSERT INTO trash(wp_id, project_id, key, subject, status_name, assignee_name, deleted_by, data) VALUES(?,?,?,?,?,?,?,?)',
      wp.id, wp.project_id, wp.key, wp.subject, wp.status_name || null, wp.assignee_name || null, userId, JSON.stringify(data)).id;
    run('DELETE FROM work_packages WHERE id = ?', wp.id);
    return id;
  });
}

// Put a kept row back. What it pointed at may be gone by now: an optional reference is cleared, a required one skips the row.
function insertRow(table, row, defaults = {}) {
  const cols = columns(table);
  const out = {};
  for (const c of cols) if (c.name in row) out[c.name] = row[c.name];
  for (const f of fks(table)) {
    const v = out[f.from];
    if (v == null) continue;
    if (get(`SELECT 1 AS x FROM ${q(f.table)} WHERE ${q(f.to || 'id')} = ?`, v)) continue;
    if (defaults[f.from] != null) out[f.from] = defaults[f.from];
    else if (cols.find(c => c.name === f.from)?.notnull) return false;
    else out[f.from] = null;
  }
  const keys = Object.keys(out);
  return run(`INSERT OR IGNORE INTO ${q(table)}(${keys.map(q).join(',')}) VALUES(${keys.map(() => '?').join(',')})`, ...keys.map(k => out[k])).changes > 0;
}

export function restoreTask(id, userId) {
  const t = get('SELECT * FROM trash WHERE id = ?', id) || fail(404, 'This task is no longer in the Trash.');
  const data = JSON.parse(t.data);
  return tx(() => {
    const first = (table) => (get(`SELECT id FROM ${table} WHERE is_default = 1`) || get(`SELECT id FROM ${table} ORDER BY position LIMIT 1`))?.id;
    const ok = insertRow('work_packages', data.wp, {
      status_id: first('statuses'), priority_id: first('priorities'), type_id: get('SELECT id FROM types ORDER BY position LIMIT 1')?.id,
    });
    if (!ok) fail(400, `${t.key} could not be restored: its project or its number is no longer available.`);
    for (const [table, rows] of Object.entries(data.rows)) {
      for (const row of rows) insertRow(table, table === 'notifications' && row.email_state === 'pending' ? { ...row, email_state: 'skipped' } : row);
    }
    // hours, tickets, child tasks and meeting items that pointed at it, unless they were linked to another task since
    for (const { table, col, ids } of data.relink) for (const rid of ids) run(`UPDATE ${q(table)} SET ${q(col)} = ? WHERE rowid = ? AND ${q(col)} IS NULL`, t.wp_id, rid);
    if (!get('SELECT s.is_closed FROM work_packages w JOIN statuses s ON s.id = w.status_id WHERE w.id = ?', t.wp_id)?.is_closed) reopenTimersForTask(t.wp_id);
    run('INSERT INTO journals(wp_id, user_id, changes) VALUES(?,?,?)', t.wp_id, userId, JSON.stringify({ restored: [null, true] }));
    run('DELETE FROM trash WHERE id = ?', id);
    return { id: t.wp_id, key: t.key };
  });
}

// Delete for good: the kept copy and the task's files (a file a ticket or another item still uses stays).
export function purgeTask(id) {
  const t = get('SELECT id, wp_id FROM trash WHERE id = ?', id);
  if (!t) return;
  const files = all("SELECT stored_name FROM attachments WHERE container_type = 'wp' AND container_id = ?", t.wp_id).map(a => a.stored_name);
  tx(() => {
    run("DELETE FROM attachments WHERE container_type = 'wp' AND container_id = ?", t.wp_id);
    run('DELETE FROM trash WHERE id = ?', id);
  });
  for (const f of new Set(files)) {
    if (get('SELECT 1 AS x FROM attachments WHERE stored_name = ?', f) || get('SELECT 1 AS x FROM ticket_attachments WHERE stored_name = ?', f)) continue;
    fs.rmSync(path.join(UPLOAD_DIR, path.basename(f)), { force: true });
  }
}

export function purgeExpired() {
  const old = all(`SELECT id FROM trash WHERE deleted_at < datetime('now', '-${TRASH_DAYS} days')`);
  for (const t of old) purgeTask(t.id);
  return { removed: old.length };
}
