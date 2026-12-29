import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { get, all, run, tx, hashPassword, getSetting, setSetting, backupNow, BACKUP_DIR, maxUploadMb, UPLOAD_LIMIT_FROM_ENV } from '../db.js';
import { need, fail, parseList, guardAdminRoles } from '../access.js';
import { GLOBAL_PERMISSIONS, PROJECT_PERMISSIONS, TICKET_PERMISSIONS, TICKET_BOARD_KEYS, ALL_GLOBAL_KEYS, ALL_PROJECT_KEYS, ALL_TICKET_KEYS } from '../permissions.js';
import { requireText, updateSet } from '../util.js';
import { calendar, saveCalendar } from '../calendar.js';
import { sendResetLink, isRealEmail, canEmailResets } from '../passwordReset.js';

const r = Router();

// ---------- reference data used across the app ----------
r.get('/meta', (_req, res) => {
  res.json({
    types: all('SELECT * FROM types ORDER BY position, id'),
    statuses: all('SELECT * FROM statuses ORDER BY position, id'),
    due_dates: getSetting('task_due_dates', '1') === '1',
    priorities: (() => { const pd = calendar().priority_days; return all('SELECT * FROM priorities ORDER BY position, id').map(p => ({ ...p, tat_days: p.no_timeline ? null : pd[p.id] ?? null })); })(),
    criticalities: all('SELECT * FROM criticalities ORDER BY position, id'),
    roles: all("SELECT id, name, scope, description, builtin FROM roles WHERE scope = 'project' ORDER BY position, id"),
    activities: parseList(getSetting('time_activities')),
    appName: getSetting('app_name', 'Project Tracker'),
    maxUploadMb: maxUploadMb(),
    maxUploadFromEnv: UPLOAD_LIMIT_FROM_ENV,
  });
});

// ---------- users ----------
r.get('/admin/users', (req, res) => {
  need(req, 'admin.users');
  const names = new Map(all("SELECT id, name FROM roles WHERE scope = 'project'").map(r => [r.id, r.name]));
  res.json(all(`
    SELECT u.id, u.name, u.email, u.job_title, u.is_admin, u.status, u.role_ids, u.all_projects, u.ticket_access, u.created_at, u.last_login_at, (u.password_hash <> '') AS has_password,
           (SELECT COUNT(*) FROM project_members pm WHERE pm.user_id = u.id) AS project_count,
           (SELECT GROUP_CONCAT(t.name, ', ') FROM team_members tm JOIN teams t ON t.id = tm.team_id WHERE tm.user_id = u.id) AS teams
    FROM users u
    ORDER BY u.status = 'locked', u.name`).map(u => {
      const ids = parseList(u.role_ids).map(Number);
      return { ...u, can_email_reset: u.status === 'active' && canEmailResets() && isRealEmail(u.email), role_ids: ids, role_names: ids.map(id => names.get(id)).filter(Boolean) };
    }));
});

function checkTicketRole(id) {
  if (id == null || id === '') return null;
  const role = get("SELECT id FROM roles WHERE id = ? AND scope = 'ticket'", id);
  if (!role) fail(400, 'Choose a valid ticket role.');
  return role.id;
}

const checkTicketAccess = (v) => (v === '' || v == null ? null : ['work', 'lead'].includes(v) ? v : fail(400, 'Ticket Board access must be off, work or lead.'));

// A person's roles, from the role list (Administration → Roles)
export function checkRoleIds(v) {
  if (v === undefined) return undefined;
  if (!Array.isArray(v)) fail(400, 'Roles must be a list.');
  const ids = [...new Set(v.map(Number).filter(Boolean))];
  for (const id of ids) if (!get("SELECT id FROM roles WHERE id = ? AND scope = 'project'", id)) fail(400, 'Choose roles from the list.');
  return JSON.stringify(ids);
}

r.post('/admin/users', (req, res) => {
  need(req, 'admin.users');
  const name = requireText(req.body.name, 'Name');
  const email = requireText(req.body.email, 'Email').toLowerCase();
  if (!/^\S+@\S+$/.test(email)) fail(400, 'Enter a valid email address.');
  if (get('SELECT id FROM users WHERE email = ?', email)) fail(400, 'A user with this email already exists.');
  // the password can be left empty and set later: until then the person cannot sign in (but can be assigned work)
  const pw = String(req.body.password || '');
  if (pw && pw.length < 8) fail(400, 'Password must be at least 8 characters.');
  if (req.body.is_admin && !req.user.is_admin) fail(403, 'Only administrators can create administrators.');
  guardAdminRoles(req, checkRoleIds(req.body.role_ids));
  const { id } = run(`INSERT INTO users(name, email, password_hash, is_admin, role_ids, all_projects, ticket_access, job_title, must_change_password)
                      VALUES(?,?,?,?,?,?,?,?,1)`,
    name, email, pw ? hashPassword(pw) : '', req.body.is_admin ? 1 : 0, checkRoleIds(req.body.role_ids) ?? '[]', req.body.all_projects ? 1 : 0,
    checkTicketAccess(req.body.ticket_access), req.body.job_title || null);
  if (Array.isArray(req.body.team_ids)) for (const t of req.body.team_ids) run(`INSERT OR IGNORE INTO team_members(team_id, user_id, position)
    VALUES(?, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM team_members WHERE team_id = ?))`, t, id, t);
  res.status(201).json({ id });
});

r.patch('/admin/users/:id', (req, res) => {
  need(req, 'admin.users');
  const user = get('SELECT * FROM users WHERE id = ?', req.params.id) || fail(404, 'User not found.');
  const b = req.body;
  if ((b.is_admin !== undefined || user.is_admin) && !req.user.is_admin) fail(403, 'Only administrators can change administrator accounts.');
  if (user.id === req.user.id && (b.status === 'locked' || b.is_admin === false || b.is_admin === 0)) fail(400, 'You cannot lock yourself or remove your own administrator rights.');
  const fields = {
    name: b.name !== undefined ? requireText(b.name, 'Name') : undefined,
    email: b.email !== undefined ? requireText(b.email, 'Email').toLowerCase() : undefined,
    job_title: b.job_title,
    status: b.status !== undefined ? (['active', 'locked'].includes(b.status) ? b.status : fail(400, 'Invalid status.')) : undefined,
    is_admin: b.is_admin !== undefined ? (b.is_admin ? 1 : 0) : undefined,
    role_ids: checkRoleIds(b.role_ids),
    all_projects: b.all_projects !== undefined ? (b.all_projects ? 1 : 0) : undefined,
    ticket_access: b.ticket_access !== undefined ? checkTicketAccess(b.ticket_access) : undefined,
  };
  guardAdminRoles(req, fields.role_ids, user.role_ids);
  if (fields.email && get('SELECT id FROM users WHERE email = ? AND id <> ?', fields.email, user.id)) fail(400, 'Another user already has this email.');
  if (b.password) {
    if (String(b.password).length < 8) fail(400, 'Password must be at least 8 characters.');
    fields.password_hash = hashPassword(String(b.password));
    fields.must_change_password = 1;
  }
  tx(() => {
    const { sql, values } = updateSet(fields);
    if (sql) run(`UPDATE users SET ${sql} WHERE id = ?`, ...values, user.id);
    if (fields.status === 'locked' || b.password) run('DELETE FROM sessions WHERE user_id = ?', user.id);
    if (Array.isArray(b.team_ids)) {
      // keep the person's place and roles in teams they stay in
      const want = b.team_ids.map(Number);
      for (const t of all('SELECT team_id FROM team_members WHERE user_id = ?', user.id)) {
        if (!want.includes(t.team_id)) run('DELETE FROM team_members WHERE team_id = ? AND user_id = ?', t.team_id, user.id);
      }
      for (const t of want) {
        run(`INSERT OR IGNORE INTO team_members(team_id, user_id, position)
             VALUES(?, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM team_members WHERE team_id = ?))`, t, user.id, t);
      }
    }
  });
  res.json({ ok: true });
});

// Email the person a link to set a new password (their current one keeps working until they use it)
r.post('/admin/users/:id/reset-link', async (req, res) => {
  need(req, 'admin.users');
  const user = get('SELECT * FROM users WHERE id = ?', req.params.id) || fail(404, 'User not found.');
  if (user.is_admin && !req.user.is_admin) fail(403, 'Only administrators can change administrator accounts.');
  if (user.status !== 'active') fail(400, 'This account is locked. Unlock it first.');
  const x = await sendResetLink(user, { byAdmin: req.user.id, ip: req.ip });
  if (!x.ok) fail(400, `The link was not sent. ${x.error}`);
  res.json({ ok: true, to: user.email });
});

r.delete('/admin/users/:id', (req, res) => {
  need(req, 'admin.users');
  if (Number(req.params.id) === req.user.id) fail(400, 'You cannot delete your own account.');
  const user = get('SELECT * FROM users WHERE id = ?', req.params.id) || fail(404, 'User not found.');
  if (user.is_admin && !req.user.is_admin) fail(403, 'Only administrators can delete administrators.');
  run('DELETE FROM users WHERE id = ?', user.id);
  res.json({ ok: true });
});

// ---------- roles ----------
r.get('/admin/permissions', (req, res) => {
  need(req, 'admin.roles');
  res.json({ global: GLOBAL_PERMISSIONS, project: PROJECT_PERMISSIONS, ticket: TICKET_PERMISSIONS });
});

r.get('/admin/roles', (req, res) => {
  need(req, 'admin.roles');
  const people = all("SELECT role_ids FROM users WHERE status = 'active'").map(u => parseList(u.role_ids).map(Number));
  res.json(all(`SELECT r.*, (SELECT COUNT(*) FROM project_members pm WHERE pm.role_id = r.id) AS member_count
    FROM roles r WHERE r.scope = 'project' ORDER BY position, id`)
    .map(x => ({ ...x, permissions: parseList(x.permissions), user_count: people.filter(l => l.includes(x.id)).length })));
});

function cleanPerms(scope, perms) {
  const allowed = scope === 'ticket' ? ALL_TICKET_KEYS : [...ALL_GLOBAL_KEYS, ...ALL_PROJECT_KEYS]; // one list: any permission
  return [...new Set((perms || []).filter(p => allowed.includes(p)))];
}

r.post('/admin/roles', (req, res) => {
  need(req, 'admin.roles');
  const scope = 'project'; // one role list
  const name = requireText(req.body.name, 'Role name');
  if (get('SELECT id FROM roles WHERE name = ? AND scope = ?', name, scope)) fail(400, 'A role with this name already exists.');
  const pos = get('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM roles').p;
  const { id } = run('INSERT INTO roles(name, scope, description, permissions, position) VALUES(?,?,?,?,?)',
    name, scope, req.body.description || null, JSON.stringify(cleanPerms(scope, req.body.permissions)), pos);
  res.status(201).json({ id });
});

// New order of the role list (the ↑ ↓ buttons). Roles left out keep their place after the listed ones.
r.put('/admin/roles/order', (req, res) => {
  need(req, 'admin.roles');
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number) : fail(400, 'Send the roles in their new order.');
  const all_ = all("SELECT id FROM roles WHERE scope = 'project' ORDER BY position, id").map(r => r.id);
  if (ids.some(id => !all_.includes(id))) fail(400, 'Unknown role in the order.');
  const order = [...ids, ...all_.filter(id => !ids.includes(id))];
  tx(() => order.forEach((id, i) => run('UPDATE roles SET position = ? WHERE id = ?', i, id)));
  res.json({ ok: true });
});

r.patch('/admin/roles/:id', (req, res) => {
  need(req, 'admin.roles');
  const role = get('SELECT * FROM roles WHERE id = ?', req.params.id) || fail(404, 'Role not found.');
  const name = req.body.name !== undefined ? requireText(req.body.name, 'Role name') : role.name;
  if (get('SELECT id FROM roles WHERE name = ? AND scope = ? AND id <> ?', name, role.scope, role.id)) fail(400, 'A role with this name already exists.');
  run('UPDATE roles SET name = ?, description = ?, permissions = ? WHERE id = ?',
    name, req.body.description ?? role.description,
    req.body.permissions ? JSON.stringify(cleanPerms(role.scope, req.body.permissions)) : role.permissions, role.id);
  res.json({ ok: true });
});

r.delete('/admin/roles/:id', (req, res) => {
  need(req, 'admin.roles');
  const role = get('SELECT * FROM roles WHERE id = ?', req.params.id) || fail(404, 'Role not found.');
  if (role.builtin) fail(400, 'Built-in roles cannot be deleted. You can still change their permissions.');
  const used = get('SELECT COUNT(*) AS n FROM project_members WHERE role_id = ?', role.id).n;
  if (used) fail(400, `This role is used by ${used} project membership(s). Change those members to another role first.`);
  tx(() => {
    for (const u of all('SELECT id, role_ids FROM users')) {
      const l = parseList(u.role_ids).map(Number);
      if (l.includes(role.id)) run('UPDATE users SET role_ids = ? WHERE id = ?', JSON.stringify(l.filter(x => x !== role.id)), u.id);
    }
    run('DELETE FROM roles WHERE id = ?', role.id);
  });
  res.json({ ok: true });
});

// ---------- types / statuses / priorities ----------
// TAT of a priority: whole working days (1–365) or empty; stored in the working calendar
const checkTat = (v) => {
  if (v === null || v === '' || v === undefined) return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 365) fail(400, 'TAT: enter whole working days from 1 to 365, or leave it empty.');
  return n;
};
function saveTat(priorityId, v) {
  const c = calendar();
  saveCalendar({ off_days: c.off_days, hours_per_day: c.hours_per_day, priority_days: { ...c.priority_days, [priorityId]: v } });
}
const ENUMS = {
  types: ['name', 'color', 'is_milestone', 'position'],
  statuses: ['name', 'color', 'is_closed', 'is_default', 'done_ratio', 'board_column', 'position'],
  priorities: ['name', 'color', 'is_default', 'position', 'no_timeline'],
  criticalities: ['name', 'color', 'is_default', 'position'],
};
const BOARD_COLUMNS = ['new', 'design', 'develop', 'testing', 'closed', 'rejected'];
const USAGE_COL = { types: 'type_id', statuses: 'status_id', priorities: 'priority_id', criticalities: 'criticality_id' };

for (const [table, cols] of Object.entries(ENUMS)) {
  r.post(`/admin/${table}`, (req, res) => {
    need(req, 'admin.settings');
    const name = requireText(req.body.name, 'Name');
    if (get(`SELECT id FROM ${table} WHERE name = ?`, name)) fail(400, 'That name is already used.');
    const pos = get(`SELECT COALESCE(MAX(position), 0) + 1 AS p FROM ${table}`).p;
    const vals = { name, color: req.body.color || '#5B6472', position: pos };
    for (const c of cols) if (!(c in vals) && req.body[c] !== undefined) vals[c] = typeof req.body[c] === 'boolean' ? (req.body[c] ? 1 : 0) : req.body[c];

    if (table === 'statuses') {
      if (vals.board_column && !BOARD_COLUMNS.includes(vals.board_column)) fail(400, 'Unknown board column.');
      vals.board_column ||= vals.is_closed ? 'closed' : 'develop';
    }
    const keys = Object.keys(vals);
    tx(() => {
      if (vals.is_default) run(`UPDATE ${table} SET is_default = 0`);
      const { id } = run(`INSERT INTO ${table}(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`, ...keys.map(k => vals[k]));
      if (table === 'priorities' && req.body.tat_days !== undefined) saveTat(id, vals.no_timeline ? null : checkTat(req.body.tat_days));
      res.status(201).json({ id });
    });
  });
  r.patch(`/admin/${table}/:id`, (req, res) => {
    need(req, 'admin.settings');
    const row = get(`SELECT * FROM ${table} WHERE id = ?`, req.params.id) || fail(404, 'Not found.');
    const fields = {};
    for (const c of cols) if (req.body[c] !== undefined) fields[c] = typeof req.body[c] === 'boolean' ? (req.body[c] ? 1 : 0) : req.body[c];
    if (fields.name !== undefined) fields.name = requireText(fields.name, 'Name');
    if (fields.board_column !== undefined && !BOARD_COLUMNS.includes(fields.board_column)) fail(400, 'Unknown board column.');
    tx(() => {
      if (fields.is_default) run(`UPDATE ${table} SET is_default = 0`);
      const { sql, values } = updateSet(fields);
      if (sql) run(`UPDATE ${table} SET ${sql} WHERE id = ?`, ...values, row.id);
      if (table === 'priorities' && (req.body.tat_days !== undefined || fields.no_timeline)) {
        const noTimeline = fields.no_timeline ?? row.no_timeline;
        saveTat(row.id, noTimeline ? null : checkTat(req.body.tat_days ?? calendar().priority_days[row.id]));
      }
    });
    res.json({ ok: true });
  });
  r.delete(`/admin/${table}/:id`, (req, res) => {
    need(req, 'admin.settings');
    const row = get(`SELECT * FROM ${table} WHERE id = ?`, req.params.id) || fail(404, 'Not found.');
    const used = get(`SELECT COUNT(*) AS n FROM work_packages WHERE ${USAGE_COL[table]} = ?`, row.id).n;
    if (used) fail(400, `${used} task(s) still use “${row.name}”. Change them first.`);
    if (get(`SELECT COUNT(*) AS n FROM ${table}`).n <= 1) fail(400, 'At least one entry is required.');
    run(`DELETE FROM ${table} WHERE id = ?`, row.id);
    res.json({ ok: true });
  });
}

// ---------- settings ----------
r.patch('/admin/settings', (req, res) => {
  need(req, 'admin.settings');
  if (req.body.app_name !== undefined) setSetting('app_name', requireText(req.body.app_name, 'Application name'));
  if (req.body.task_due_dates !== undefined) setSetting('task_due_dates', req.body.task_due_dates ? '1' : '0');
  if (req.body.max_upload_mb !== undefined) {
    const n = Number(req.body.max_upload_mb);
    if (!Number.isInteger(n) || n < 1 || n > 2048) fail(400, 'The upload limit must be a whole number of MB between 1 and 2048.');
    setSetting('max_upload_mb', String(n));
  }
  if (Array.isArray(req.body.time_activities)) {
    const list = req.body.time_activities.map(s => String(s).trim()).filter(Boolean);
    if (!list.length) fail(400, 'Keep at least one time activity.');
    setSetting('time_activities', JSON.stringify([...new Set(list)]));
  }
  res.json({ ok: true });
});

// ---------- backups ----------
r.get('/admin/backups', (req, res) => {
  if (!req.user.is_admin) fail(403, 'Only administrators can manage backups.');
  const files = fs.readdirSync(BACKUP_DIR).filter(f => f.endsWith('.db')).map(f => {
    const st = fs.statSync(path.join(BACKUP_DIR, f));
    return { name: f, size: st.size, created_at: st.mtime.toISOString() };
  }).sort((a, b) => b.created_at.localeCompare(a.created_at));
  res.json(files);
});

r.post('/admin/backups', (req, res) => {
  if (!req.user.is_admin) fail(403, 'Only administrators can manage backups.');
  const file = backupNow('manual');
  res.status(201).json({ name: path.basename(file) });
});

r.get('/admin/backups/:name', (req, res) => {
  if (!req.user.is_admin) fail(403, 'Only administrators can manage backups.');
  const name = path.basename(req.params.name);
  const file = path.join(BACKUP_DIR, name);
  if (!name.endsWith('.db') || !fs.existsSync(file)) fail(404, 'Backup not found.');
  res.download(file, name);
});

export default r;
