// Bulk upload of tasks (Sprint Planning -> Upload tasks). The browser reads the CSV or Excel file and sends its rows;
// names (project, type, priority, assignee, location) are matched here. First a check (dry_run) that reports each
// row's problems, then the import, which creates the rows without problems. New tasks are not in any sprint.
import { dueDatesOn } from '../calendar.js';
import { Router } from 'express';
import { get, all, tx } from '../db.js';
import { fail, can, visibleProjectIds } from '../access.js';
import { createWp } from './workpackages.js';
import { templateXlsx } from '../xlsx.js';

const r = Router();
const MAX_ROWS = 1000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const LOCATIONS = { local: ['local', 'on local'], staging: ['staging', 'on staging'], production: ['production', 'prod', 'live', 'on production'], external: ['external', 'on external'] };
// Task Board stages (each maps to the first status of that board column)
const STAGES = [['new', 'New'], ['design', 'Picked'], ['develop', 'In-Progress'], ['testing', 'Testing'], ['closed', 'Close'], ['rejected', 'Reject']];
const norm = (v) => String(v ?? '').trim();
const low = (v) => norm(v).toLowerCase();

// Dates: YYYY-MM-DD, DD/MM/YYYY or DD-MM-YYYY (Indian order), or a spreadsheet date sent as YYYY-MM-DD.
function readDay(v) {
  const s = norm(v);
  if (!s) return { day: null };
  if (DAY.test(s)) return { day: s };
  const m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/);
  if (m) {
    const y = m[3].length === 2 ? `20${m[3]}` : m[3];
    const d = `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    if (!Number.isNaN(Date.parse(d)) && Number(m[2]) <= 12 && Number(m[1]) <= 31) return { day: d };
  }
  return { error: `"${s}" is not a date (use YYYY-MM-DD or DD/MM/YYYY)` };
}

function lookups(req) {
  // projects the person may upload to: "Upload tasks in bulk" (wp.import) together with "Create tasks"
  const create = new Set(visibleProjectIds(req, 'wp.create'));
  const ids = visibleProjectIds(req, 'wp.import').filter(id => create.has(id));
  const projects = ids.length ? all(`SELECT id, name, identifier, archived FROM projects WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids).filter(p => !p.archived) : [];
  return {
    projects,
    types: all('SELECT id, name FROM types ORDER BY position'),
    priorities: all('SELECT id, name, position FROM priorities ORDER BY position'),
    users: all("SELECT id, name, email FROM users WHERE status = 'active'"),
    statuses: all('SELECT id, name, board_column FROM statuses ORDER BY position, id'),
  };
}

function checkRow(req, raw, i, L, defaultProject) {
  const errors = [];
  const out = { row: raw.ref ?? i + 2 };
  // project: from the row, else the one chosen in the upload form
  let project = defaultProject;
  if (norm(raw.project)) {
    const v = low(raw.project);
    project = L.projects.find(p => String(p.id) === v || p.identifier.toLowerCase() === v || p.name.toLowerCase() === v) || null;
    if (!project) errors.push(`project "${norm(raw.project)}" not found, or you cannot add tasks to it`);
  } else if (!project) errors.push('no project: add a Project column or choose one');
  out.project_id = project?.id ?? null;
  out.project = project?.name ?? norm(raw.project);

  const description = norm(raw.description).slice(0, 20000);
  let subject = norm(raw.subject);
  if (!subject && description) subject = description.replace(/\s+/g, ' ').slice(0, 60).trim(); // like the earlier imports: start of the description
  if (!subject) errors.push('subject is empty');
  out.subject = subject.slice(0, 255);
  out.description = description || null;
  out.solution = norm(raw.solution).slice(0, 20000) || null;
  out.module = norm(raw.module).slice(0, 80) || null;
  out.requested_by = norm(raw.requested_by).slice(0, 100) || null;

  if (norm(raw.type)) {
    const t = L.types.find(x => x.name.toLowerCase() === low(raw.type));
    if (t) { out.type_id = t.id; out.type = t.name; } else errors.push(`type "${norm(raw.type)}" not found (${L.types.map(x => x.name).join(', ')})`);
  }
  if (norm(raw.priority)) {
    const v = low(raw.priority);
    // "P2", "P2 - High", "High"
    const code = v.match(/^p\s*(\d)\b/);
    const p = L.priorities.find(x => x.name.toLowerCase() === v)
      || (code && L.priorities.find(x => x.name.toLowerCase().startsWith(`p${code[1]}`)))
      || L.priorities.find(x => x.name.toLowerCase().replace(/^p\d\s*-\s*/, '') === v.replace(/^p\d\s*-\s*/, ''));
    if (p) { out.priority_id = p.id; out.priority = p.name; } else errors.push(`priority "${norm(raw.priority)}" not found`);
  }
  if (norm(raw.stage)) {
    const v = low(raw.stage).replace(/^in\s+/, '');
    // the stage names, their keys, and the older names (In Design, In Develop, In Testing) still work
    const OLD_NAMES = { 'in design': 'design', design: 'design', 'in develop': 'develop', develop: 'develop', 'in progress': 'develop', inprogress: 'develop', 'in testing': 'testing', closed: 'closed', done: 'closed', rejected: 'rejected' };
    const st = STAGES.find(([k, label]) => k === v || label.toLowerCase() === low(raw.stage) || label.toLowerCase().replace(/^in /, '') === v || OLD_NAMES[low(raw.stage)] === k);
    const status = st && L.statuses.find(x => x.board_column === st[0]);
    if (status) { out.status_id = status.id; out.stage = st[1]; } else errors.push(`stage "${norm(raw.stage)}" not known (${STAGES.map(x => x[1]).join(', ')})`);
  }
  if (norm(raw.location)) {
    const v = low(raw.location);
    const k = Object.keys(LOCATIONS).find(key => key === v || LOCATIONS[key].includes(v));
    if (k) out.location = k; else errors.push(`location "${norm(raw.location)}" not known (Local, Staging, Production, External)`);
  }
  if (norm(raw.assignee)) {
    const v = low(raw.assignee);
    const u = L.users.find(x => x.email?.toLowerCase() === v || x.name.toLowerCase() === v)
      || (L.users.filter(x => x.name.toLowerCase().split(/\s+/)[0] === v.split(/\s+/)[0]).length === 1 ? L.users.find(x => x.name.toLowerCase().split(/\s+/)[0] === v.split(/\s+/)[0]) : null);
    if (!u) errors.push(`assignee "${norm(raw.assignee)}" not found`);
    else {
      out.assignee_id = u.id; out.assignee = u.name;
      if (project && u.id !== req.user.id && !can(req, 'wp.assign', project.id) && !can(req, 'wp.edit', project.id)) errors.push('you can only assign tasks to yourself in this project');
    }
  }
  if (norm(raw.estimated_hours)) {
    const h = Number(String(raw.estimated_hours).replace(/h(rs?|ours?)?$/i, '').trim());
    if (Number.isFinite(h) && h >= 0 && h <= 10000) out.estimated_hours = h; else errors.push(`estimated hours "${norm(raw.estimated_hours)}" is not a number`);
  }
  for (const k of ['start_date', 'due_date']) {
    const d = readDay(raw[k]);
    if (d.error) errors.push(`${k === 'start_date' ? 'start' : 'due'} date: ${d.error}`); else if (d.day) out[k] = d.day;
  }
  if (out.start_date && out.due_date && out.due_date < out.start_date) errors.push('due date is before the start date');
  return { ...out, errors, ok: !errors.length };
}

r.post('/work-packages/import', (req, res) => {
  const b = req.body || {};
  const rows = Array.isArray(b.rows) ? b.rows : [];
  if (!rows.length) fail(400, 'The file has no task rows.');
  if (rows.length > MAX_ROWS) fail(400, `Upload at most ${MAX_ROWS} tasks at a time (this file has ${rows.length}).`);
  const L = lookups(req);
  if (!L.projects.length) fail(403, 'You cannot upload tasks to any project (needs "Upload tasks in bulk").');
  let defaultProject = null;
  if (b.project_id) defaultProject = L.projects.find(p => String(p.id) === String(b.project_id)) || fail(403, 'You cannot add tasks to that project.');
  const checked = rows.map((x, i) => checkRow(req, x || {}, i, L, defaultProject));
  const valid = checked.filter(x => x.ok);
  if (b.dry_run) return res.json({ rows: checked, valid: valid.length, invalid: checked.length - valid.length });
  if (!valid.length) fail(400, 'None of the rows can be imported; fix the problems shown and upload again.');
  const fileNote = norm(b.file_name).slice(0, 120);
  const created = tx(() => valid.map(x => {
    const wp = createWp(req, x.project_id, {
      subject: x.subject, description: x.description, solution: x.solution, module: x.module, requested_by: x.requested_by,
      type_id: x.type_id, priority_id: x.priority_id, status_id: x.status_id, location: x.location, assignee_id: x.assignee_id,
      estimated_hours: x.estimated_hours, start_date: x.start_date, due_date: dueDatesOn() ? x.due_date : null, source: 'project',
    }, { journalNote: fileNote ? `Uploaded from ${fileNote} (row ${x.row})` : `Uploaded (row ${x.row})` });
    return { row: x.row, id: wp.id, key: wp.key };
  }));
  res.status(201).json({ created: created.length, skipped: checked.length - valid.length, items: created });
});

// Excel template with dropdowns filled from this app: projects, types, priorities, people and locations.
r.get('/work-packages/import/template.xlsx', (req, res) => {
  const L = lookups(req);
  const people = L.users.map(u => u.name).sort((a, b) => a.localeCompare(b));
  const columns = [
    { title: 'Subject', width: 42, note: 'Required (or fill Problem: its start becomes the subject)' },
    { title: 'Project', width: 24, list: L.projects.map(p => p.name), note: 'Leave empty to use the project chosen when uploading' },
    { title: 'Type', width: 14, list: L.types.map(t => t.name) },
    { title: 'Priority', width: 16, list: L.priorities.map(p => p.name), note: 'Empty: the default priority' },
    { title: 'Module', width: 18, note: 'Free text, e.g. Login' },
    { title: 'Problem', width: 48, note: 'What is wrong or what is needed' },
    { title: 'Solution', width: 36 },
    { title: 'Stage', width: 14, list: STAGES.map(x => x[1]), note: 'Sprint Board column. Empty: New' },
    { title: 'Location', width: 16, list: ['On Local', 'On Staging', 'On Production', 'On External'] },
    { title: 'Requested by', width: 20, list: people, strict: false, note: 'Choose a person, or type another name' },
    { title: 'Assignee', width: 20, list: people },
    { title: 'Estimated hours', width: 15, note: 'A number, e.g. 4' },
    { title: 'Start date', width: 14, note: 'YYYY-MM-DD or DD/MM/YYYY. Empty: the upload day' },
    { title: 'Due date', width: 14, note: 'YYYY-MM-DD or DD/MM/YYYY. Empty: set from the priority' },
  ];
  const pr = L.priorities.find(p => /^p2\b/i.test(p.name)) || L.priorities[0];
  const example = ['Login page shows error 500', '', L.types.find(t => t.name === 'Bug')?.name || L.types[0]?.name || '', pr?.name || '', 'Login',
    'Users see an error after entering the password', '', 'New', 'On Staging', req.user.name, '', 4, '', ''];
  const buf = templateXlsx({ columns, example });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="task-upload-template.xlsx"');
  res.setHeader('Cache-Control', 'no-store');
  res.send(buf);
});

// The names in "Requested by" across the tasks the person can see (Task Board -> Requestor filter).
r.get('/work-packages-requesters', (req, res) => {
  const ids = visibleProjectIds(req, 'wp.view');
  if (!ids.length) return res.json([]);
  const rows = all(`SELECT TRIM(requested_by) AS name, COUNT(*) AS n FROM work_packages
                    WHERE project_id IN (${ids.map(() => '?').join(',')}) AND TRIM(COALESCE(requested_by, '')) <> ''
                    GROUP BY LOWER(TRIM(requested_by)) ORDER BY LOWER(TRIM(requested_by))`, ...ids);
  res.json(rows);
});

export default r;
