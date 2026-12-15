// Leave calendar: who is away when. Everyone signed in can see it; people add and remove their own leave;
// administrators and people who manage users or see workload reports can do it for anyone.
// GET /leaves?from&to&user_id   POST /leaves { user_id?, from, to?, portion: 'full'|'half', type, note }   DELETE /leaves/:id
import { Router } from 'express';
import { get, all, run, tx } from '../db.js';
import { can, fail } from '../access.js';
import { todayISO } from '../util.js';
import { LEAVE_TYPES, workingDayList } from '../leaves.js';

const r = Router();
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const forOthers = (req) => !!(req.user.is_admin || can(req, 'admin.users') || can(req, 'reports.view'));

r.get('/leaves', (req, res) => {
  const t = todayISO();
  const from = DAY.test(req.query.from || '') ? req.query.from : `${t.slice(0, 8)}01`;
  const to = DAY.test(req.query.to || '') ? req.query.to : `${t.slice(0, 8)}31`;
  const where = ['l.day BETWEEN ? AND ?']; const args = [from, to];
  if (/^\d+$/.test(req.query.user_id || '')) { where.push('l.user_id = ?'); args.push(Number(req.query.user_id)); }
  const leaves = all(`SELECT l.id, l.user_id, u.name AS user_name, l.day, l.portion, l.type, l.note, l.created_by, c.name AS created_by_name
    FROM leaves l JOIN users u ON u.id = l.user_id LEFT JOIN users c ON c.id = l.created_by WHERE ${where.join(' AND ')} ORDER BY l.day, u.name`, ...args);
  // the product teams and their members: the calendar's rows
  const teams = all('SELECT id, name FROM teams ORDER BY name COLLATE NOCASE').map(t => ({
    ...t, members: all(`SELECT u.id, u.name FROM team_members tm JOIN users u ON u.id = tm.user_id
      WHERE tm.team_id = ? AND u.status = 'active' ORDER BY tm.position IS NULL, tm.position, u.name COLLATE NOCASE`, t.id),
  }));
  const present = all('SELECT user_id, day, first_at, last_at FROM attendance WHERE day BETWEEN ? AND ?', from, to);
  res.json({ from, to, leaves, present, teams, types: LEAVE_TYPES, can_manage_others: forOthers(req), me: req.user.id });
});

r.post('/leaves', (req, res) => {
  const b = req.body || {};
  const userId = b.user_id ? Number(b.user_id) : req.user.id;
  if (userId !== req.user.id && !forOthers(req)) fail(403, 'You can only add your own leave.');
  if (!get("SELECT id FROM users WHERE id = ? AND status = 'active'", userId)) fail(404, 'Person not found.');
  if (!get('SELECT 1 FROM team_members WHERE user_id = ?', userId)) fail(400, 'Leave is kept for product team members only. Add the person to a team on the Teams page first.');
  const from = String(b.from || ''); const to = String(b.to || b.from || '');
  if (!DAY.test(from) || !DAY.test(to) || to < from) fail(400, 'Choose the leave dates (From, and To on or after it).');
  const days = workingDayList(from, to);
  if (days.length > 120) fail(400, 'Add at most 120 working days at a time.');
  if (!days.length) fail(400, 'Those dates are all week off days or holidays.');
  const portion = b.portion === 'half' ? 0.5 : 1;
  const type = LEAVE_TYPES.includes(b.type) ? b.type : 'Casual';
  const note = String(b.note || '').trim().slice(0, 300) || null;
  tx(() => {
    for (const d of days) {
      run(`INSERT INTO leaves(user_id, day, portion, type, note, created_by) VALUES(?,?,?,?,?,?)
        ON CONFLICT(user_id, day) DO UPDATE SET portion = excluded.portion, type = excluded.type, note = excluded.note, created_by = excluded.created_by`,
      userId, d, portion, type, note, req.user.id);
    }
  });
  res.status(201).json({ days: days.length });
});

r.delete('/leaves/:id', (req, res) => {
  const l = get('SELECT * FROM leaves WHERE id = ?', req.params.id) || fail(404, 'Leave not found.');
  if (l.user_id !== req.user.id && !forOthers(req)) fail(403, 'You can only remove your own leave.');
  run('DELETE FROM leaves WHERE id = ?', l.id);
  res.json({ ok: true });
});

export default r;
