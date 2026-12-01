// Sign-off: the department-wise UAT sign-off sheets, project by project. Each row is one module checked by a
// department: what was found (subject), who reviewed it and when, and the HOD / authorised approver. The reviewer
// and the HOD each have a status: ok (tick) or pending (question mark).
// Everyone who can see a project sees its rows. Importing the Excel sheet and changing rows: administrators or
// people who can edit the project ("Edit project details").
import { Router } from 'express';
import { get, all, run, tx } from '../db.js';
import { fail, can, visibleProjectIds } from '../access.js';
import { reportXlsx } from '../xlsx.js';

const r = Router();

// Link sign-off rows to the tasks made from them: a task whose description names the sheet ("Sign-off sheet: <sheet> (")
// and the module ("Module: <module>"); the department's final comments go to its "Final comments" row. Only adds links.
export function linkSignoffTasks(projectId = null) {
  const items = all(`SELECT id, project_id, sheet, module, subject FROM signoff_items WHERE sheet IS NOT NULL ${projectId ? 'AND project_id = ?' : ''}`, ...(projectId ? [projectId] : []));
  let added = 0;
  const norm = (s) => String(s || '').replace(/[•\u2022]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  for (const it of items) {
    const final = /^final comments$/i.test(String(it.module || '').trim());
    let tasks = all(`SELECT id, description FROM work_packages WHERE project_id = ? AND instr(description, ?) = 1 AND instr(description, ?) > 0`,
      it.project_id, `Sign-off sheet: ${it.sheet} (`, final ? 'From the department final comments.' : `\nModule: ${it.module}\n`);
    // a final comment can have several points, one task each: link the tasks whose point is in this row
    if (final) {
      const mine = norm(it.subject);
      tasks = tasks.filter(t => { const m = String(t.description).split('Remarks / required changes:\n')[1]; const point = norm(m && m.split('\n\n---')[0]); return point && mine.includes(point); });
    }
    for (const t of tasks) added += run('INSERT OR IGNORE INTO signoff_links(item_id, wp_id) VALUES(?, ?)', it.id, t.id).changes || 0;
  }
  return added;
}
// "DSWL-66, DSWL-70" (or ids) -> task ids in that project
function taskIds(req, pid, value) {
  const parts = (Array.isArray(value) ? value : String(value || '').split(/[\s,;]+/)).map(x => String(x).trim()).filter(Boolean);
  return [...new Set(parts.map(p => {
    const m = p.match(/^([A-Za-z][A-Za-z0-9_]*)-(\d+)$/);
    const w = m ? get('SELECT w.id, w.project_id FROM work_packages w JOIN projects pr ON pr.id = w.project_id WHERE upper(pr.identifier) = upper(?) AND w.number = ?', m[1], Number(m[2]))
      : /^\d+$/.test(p) ? get('SELECT id, project_id FROM work_packages WHERE id = ?', Number(p)) : null;
    if (!w) fail(400, `Task ${p} was not found.`);
    if (!can(req, 'wp.view', w.project_id)) fail(400, `Task ${p} was not found.`);
    return w.id;
  }))];
}
const STATUS = new Set(['ok', 'pending']);
const canEdit = (req, pid) => !!req.user.is_admin || can(req, 'project.edit', pid);
const day = (v) => (v == null || v === '' ? null : /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? String(v) : fail(400, 'Dates must look like 2026-11-27.'));
const txt = (v, max) => (v == null ? null : String(v).trim().slice(0, max) || null);

// the rows the page shows, with its filters (and ?project_id= for one project)
function filtered(req) {
  const visible = visibleProjectIds(req, 'project.view');
  const q = req.query;
  const where = [`s.project_id IN (${visible.length ? visible.join(',') : 'NULL'})`]; const params = [];
  if (q.project_id) { where.push('s.project_id = ?'); params.push(Number(q.project_id)); }
  if (q.from) { where.push('s.review_date >= ?'); params.push(day(q.from)); }
  if (q.to) { where.push('s.review_date <= ?'); params.push(day(q.to)); }
  if (q.reviewer) { where.push("(',' || lower(replace(COALESCE(s.reviewed_by, ''), ', ', ',')) || ',') LIKE ?"); params.push(`%,${String(q.reviewer).toLowerCase()},%`); }
  if (q.status === 'ok' || q.status === 'pending') { where.push('s.reviewer_status = ?'); params.push(q.status); }
  if (q.status === 'hod_ok' || q.status === 'hod_pending') { where.push('s.hod_status = ?'); params.push(q.status.slice(4)); }
  if (q.status === 'done') where.push("s.reviewer_status = 'ok' AND s.hod_status = 'ok'");
  const rows = all(`SELECT s.*, p.name AS project_name, p.identifier AS project_identifier, p.color AS project_color FROM signoff_items s
                    JOIN projects p ON p.id = s.project_id WHERE ${where.join(' AND ')} ORDER BY p.name COLLATE NOCASE, s.department, s.position, s.id`, ...params)
    .map(x => ({ ...x, can_edit: canEdit(req, x.project_id) }));
  const links = rows.length ? all(`SELECT l.item_id, w.id, w.project_id, pr.identifier || '-' || w.number AS key, w.subject, st.name AS status_name, st.is_closed,
      w.sprint_id, sp.name AS sprint_name, sp.start_date AS sprint_start, sp.end_date AS sprint_end, sp.ended_at AS sprint_ended FROM signoff_links l JOIN work_packages w ON w.id = l.wp_id JOIN projects pr ON pr.id = w.project_id
      JOIN statuses st ON st.id = w.status_id LEFT JOIN sprints sp ON sp.id = w.sprint_id
      WHERE l.item_id IN (${rows.map(x => x.id).join(',')}) ORDER BY w.project_id, w.number`) : [];
  const seen = new Map();
  for (const l of links) {
    if (!seen.has(l.project_id)) seen.set(l.project_id, can(req, 'wp.view', l.project_id));
    if (!seen.get(l.project_id)) continue;
    const row = rows.find(x => x.id === l.item_id);
    const { item_id, ...t } = l;
    (row.tasks ||= []).push(t);
  }
  for (const x of rows) x.tasks ||= [];
  return { rows, visible };
}

r.get('/signoff', (req, res) => {
  const { rows, visible } = filtered(req);
  // tabs: every project that has rows (whatever the filters), with its count
  const tabs = all(`SELECT p.id, p.name, p.identifier, p.color, COUNT(s.id) AS total, COALESCE(SUM(s.reviewer_status = 'ok'), 0) AS reviewer_ok, COALESCE(SUM(s.hod_status = 'ok'), 0) AS hod_ok
                    FROM projects p LEFT JOIN signoff_items s ON s.project_id = p.id WHERE p.id IN (${visible.length ? visible.join(',') : 'NULL'})
                      AND (s.id IS NOT NULL OR EXISTS (SELECT 1 FROM signoff_departments d WHERE d.project_id = p.id))
                    GROUP BY p.id ORDER BY p.name COLLATE NOCASE`);
  const reviewers = [...new Set(all(`SELECT DISTINCT reviewed_by FROM signoff_items WHERE project_id IN (${visible.length ? visible.join(',') : 'NULL'})`)
    .flatMap(x => String(x.reviewed_by || '').split(',').map(s => s.trim()).filter(Boolean)))].sort((a, b) => a.localeCompare(b));
  // every department (section) of each project, whatever the filters, so empty sections still show
  const inVisible = `IN (${visible.length ? visible.join(',') : 'NULL'})`;
  const departments = all(`SELECT d.project_id, d.department, COALESCE(NULLIF(d.hod, ''), (SELECT hod FROM signoff_items x WHERE x.project_id = d.project_id AND x.department = d.department AND COALESCE(x.hod, '') <> '' LIMIT 1)) AS hod
                           FROM (SELECT project_id, department, hod, position FROM signoff_departments WHERE project_id ${inVisible}
                                 UNION ALL SELECT project_id, department, NULL, MIN(id) + 1000000 FROM signoff_items WHERE project_id ${inVisible}
                                   AND NOT EXISTS (SELECT 1 FROM signoff_departments sd WHERE sd.project_id = signoff_items.project_id AND sd.department = signoff_items.department)
                                   GROUP BY project_id, department) d
                           ORDER BY d.position`);
  res.json({ rows, tabs: tabs.map(t => ({ ...t, can_edit: canEdit(req, t.id) })), departments, reviewers, can_import: !!req.user.is_admin || visibleProjectIds(req, 'project.edit').length > 0 });
});

// Excel export: Project (merged down its rows, centred), Module, Subject, Review By (the HOD), Review Date,
// Status (Open / Closed, coloured). Status follows the review: OK = Closed, pending = Open.
r.get('/signoff/export.xlsx', (req, res) => {
  const { rows } = filtered(req);
  const dmy = (d) => (d ? `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}` : '');
  const out = []; const merges = [];
  let start = 0;
  rows.forEach((x, i) => {
    const closed = x.reviewer_status === 'ok';
    out.push([{ v: x.project_name, s: 'merge' }, { v: x.module || '' }, { v: x.subject || '' }, { v: x.hod || '' }, { v: dmy(x.review_date), s: 'center' }, { v: closed ? 'Closed' : 'Open', s: closed ? 'ok' : 'bad' }]);
    const last = i === rows.length - 1 || rows[i + 1].project_id !== x.project_id;
    if (last) { if (i > start) merges.push(`A${start + 2}:A${i + 2}`); start = i + 1; }
  });
  const file = reportXlsx({ sheetName: 'Sign-off', merges, rows: out, columns: [
    { title: 'Project', width: 20 }, { title: 'Module', width: 26 }, { title: 'Subject', width: 70 },
    { title: 'Review By', width: 18 }, { title: 'Review Date', width: 14 }, { title: 'Status', width: 11 }] });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="signoff-${new Date().toISOString().slice(0, 10)}.xlsx"`);
  res.send(file);
});

// Import the parsed sheets (the page reads the Excel file): each project + department is replaced by the new rows.
r.post('/signoff/import', (req, res) => {
  const sheets = Array.isArray(req.body?.sheets) ? req.body.sheets : fail(400, 'Nothing to import.');
  if (!sheets.length) fail(400, 'Nothing to import.');
  let added = 0;
  tx(() => {
    for (const s of sheets) {
      const pid = Number(s.project_id);
      if (!get('SELECT id FROM projects WHERE id = ?', pid)) fail(400, `Choose a project for ${s.sheet || 'each sheet'}.`);
      if (!canEdit(req, pid)) fail(403, `You cannot change sign-offs in ${get('SELECT name FROM projects WHERE id = ?', pid).name}.`);
      const dept = txt(s.department, 80) || txt(s.sheet, 80) || 'General';
      run('DELETE FROM signoff_items WHERE project_id = ? AND department = ?', pid, dept);
      const dpos = get('SELECT position FROM signoff_departments WHERE project_id = ? AND department = ?', pid, dept)?.position
        ?? (get('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM signoff_departments WHERE project_id = ?', pid).p);
      run(`INSERT INTO signoff_departments(project_id, department, hod, sheet, position) VALUES(?,?,?,?,?)
           ON CONFLICT(project_id, department) DO UPDATE SET hod = excluded.hod, sheet = excluded.sheet`, pid, dept, txt(s.hod, 200), txt(s.sheet, 120), dpos);
      (s.rows || []).slice(0, 500).forEach((row, i) => {
        run(`INSERT INTO signoff_items(project_id, department, module, subject, review_date, reviewed_by, reviewer_status, hod, hod_status, sheet, position, created_by, created_at, updated_at)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'),datetime('now'))`,
          pid, dept, txt(row.module, 200), txt(row.subject, 4000), day(row.review_date), txt(row.reviewed_by, 300),
          STATUS.has(row.reviewer_status) ? row.reviewer_status : 'pending', txt(row.hod ?? s.hod, 200), STATUS.has(row.hod_status) ? row.hod_status : 'pending',
          txt(s.sheet, 120), i, req.user.id);
        added++;
      });
    }
  });
  for (const pid of new Set(sheets.map(s => Number(s.project_id)))) linkSignoffTasks(pid);
  res.json({ ok: true, added });
});

r.post('/signoff', (req, res) => {
  const b = req.body || {};
  const pid = Number(b.project_id);
  if (!get('SELECT id FROM projects WHERE id = ?', pid)) fail(400, 'Choose the project.');
  if (!canEdit(req, pid)) fail(403, 'You cannot change sign-offs in this project.');
  run(`INSERT OR IGNORE INTO signoff_departments(project_id, department, hod, position)
       VALUES(?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM signoff_departments WHERE project_id = ?))`, pid, txt(b.department, 80) || 'General', txt(b.hod, 200), pid);
  const { id } = run(`INSERT INTO signoff_items(project_id, department, module, subject, review_date, reviewed_by, reviewer_status, hod, hod_status, position, created_by, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,999,?,datetime('now'),datetime('now'))`,
    pid, txt(b.department, 80) || 'General', txt(b.module, 200) || fail(400, 'Module is required.'), txt(b.subject, 4000), day(b.review_date), txt(b.reviewed_by, 300),
    STATUS.has(b.reviewer_status) ? b.reviewer_status : 'pending', txt(b.hod, 200), STATUS.has(b.hod_status) ? b.hod_status : 'pending', req.user.id);
  if (b.task_keys) for (const wid of taskIds(req, pid, b.task_keys)) run('INSERT OR IGNORE INTO signoff_links(item_id, wp_id) VALUES(?, ?)', id, wid);
  res.status(201).json({ id });
});

// a new section (department) in a project's tab; a project without sign-off yet becomes a new tab
r.post('/signoff/sections', (req, res) => {
  const b = req.body || {};
  const pid = Number(b.project_id);
  if (!get('SELECT id FROM projects WHERE id = ?', pid)) fail(400, 'Choose the tab (project).');
  if (!canEdit(req, pid)) fail(403, 'You cannot change sign-offs in this project.');
  const name = txt(b.department, 80) || fail(400, 'Enter the section name.');
  if (get('SELECT 1 AS x FROM signoff_departments WHERE project_id = ? AND lower(department) = lower(?)', pid, name)
    || get('SELECT 1 AS x FROM signoff_items WHERE project_id = ? AND lower(department) = lower(?)', pid, name)) fail(400, `This tab already has a section called ${name}.`);
  run(`INSERT INTO signoff_departments(project_id, department, hod, position)
       VALUES(?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM signoff_departments WHERE project_id = ?))`, pid, name, txt(b.hod, 200), pid);
  res.status(201).json({ ok: true });
});

// set a section's HOD (also fills rows of that section that have no HOD yet)
r.patch('/signoff/sections', (req, res) => {
  const b = req.body || {};
  const pid = Number(b.project_id);
  if (!get('SELECT id FROM projects WHERE id = ?', pid)) fail(400, 'Choose the tab (project).');
  if (!canEdit(req, pid)) fail(403, 'You cannot change sign-offs in this project.');
  const dept = txt(b.department, 80) || fail(400, 'Which section?');
  const hod = txt(b.hod, 200) || fail(400, 'Choose the HOD.');
  tx(() => {
    run(`INSERT INTO signoff_departments(project_id, department, hod, position)
         VALUES(?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM signoff_departments WHERE project_id = ?))
         ON CONFLICT(project_id, department) DO UPDATE SET hod = excluded.hod`, pid, dept, hod, pid);
    run("UPDATE signoff_items SET hod = ?, updated_at = datetime('now') WHERE project_id = ? AND department = ? AND COALESCE(hod, '') = ''", hod, pid, dept);
  });
  res.json({ ok: true });
});

// administrators: link rows to the tasks made from the sheets (also done after every import)
r.post('/signoff/link-tasks', (req, res) => {
  if (!req.user.is_admin) fail(403, 'Only administrators can do this.');
  res.json({ added: linkSignoffTasks() });
});

r.patch('/signoff/:id', (req, res) => {
  const row = get('SELECT * FROM signoff_items WHERE id = ?', Number(req.params.id)) || fail(404, 'Not found.');
  if (!canEdit(req, row.project_id)) fail(403, 'You cannot change sign-offs in this project.');
  const b = req.body || {}; const f = {};
  if (b.reviewer_status !== undefined) f.reviewer_status = STATUS.has(b.reviewer_status) ? b.reviewer_status : fail(400, 'Status must be ok or pending.');
  if (b.hod_status !== undefined) f.hod_status = STATUS.has(b.hod_status) ? b.hod_status : fail(400, 'Status must be ok or pending.');
  for (const [k, max] of [['module', 200], ['subject', 4000], ['reviewed_by', 300], ['hod', 200], ['department', 80]]) if (b[k] !== undefined) f[k] = txt(b[k], max);
  if (b.review_date !== undefined) f.review_date = day(b.review_date);
  if (b.task_keys !== undefined) {
    const ids = taskIds(req, row.project_id, b.task_keys);
    tx(() => { run('DELETE FROM signoff_links WHERE item_id = ?', row.id); for (const id of ids) run('INSERT OR IGNORE INTO signoff_links(item_id, wp_id) VALUES(?, ?)', row.id, id); });
  }
  const keys = Object.keys(f);
  if (keys.length) run(`UPDATE signoff_items SET ${keys.map(k => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`, ...keys.map(k => f[k]), row.id);
  res.json({ ok: true });
});

r.delete('/signoff/:id', (req, res) => {
  const row = get('SELECT * FROM signoff_items WHERE id = ?', Number(req.params.id)) || fail(404, 'Not found.');
  if (!canEdit(req, row.project_id)) fail(403, 'You cannot change sign-offs in this project.');
  run('DELETE FROM signoff_items WHERE id = ?', row.id);
  res.json({ ok: true });
});

export default r;
