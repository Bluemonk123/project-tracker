// Forgotten passwords: a link by email, good for 30 minutes and for one use. Only a hash of the link's code is stored.
import crypto from 'node:crypto';
import { get, run, tx, hashPassword, getSetting } from './db.js';
import { mailEnabled, sendMail, sendMailLater, isEmail } from './mailer.js';
import { resetSiteUrl } from './notifymail.js';

export const RESET_MINUTES = 30;
const MAX_PER_ACCOUNT = 3; // links asked for on the sign-in page, per account in 15 minutes
const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

// Addresses that were only filled in so an account could be created
export const isRealEmail = (e) => isEmail(e) && !/(\.(local|test|invalid|localhost)|@domain\.com)$/i.test(String(e).trim());
export const canEmailResets = () => mailEnabled() && !!resetSiteUrl();

const audit = (actor, action, u, ip) => run('INSERT INTO audit_log(actor_id, action, entity_type, entity_id, details, ip) VALUES(?,?,?,?,?,?)',
  actor, action, 'user', u.id, JSON.stringify({ email: u.email }), ip || null);

// byAdmin: the administrator who asked for it (null: the person, on the sign-in page). Returns { ok } or { ok: false, error }.
export async function sendResetLink(u, { byAdmin = null, ip = '' } = {}) {
  if (!canEmailResets()) return { ok: false, error: 'Email is not set up.' };
  if (!isRealEmail(u.email)) return { ok: false, error: `${u.email} is not a real email address.` };
  run("DELETE FROM password_resets WHERE created_at < datetime('now', '-1 day')");
  if (!byAdmin && get("SELECT COUNT(*) AS n FROM password_resets WHERE user_id = ? AND by_admin = 0 AND created_at > datetime('now', '-15 minutes')", u.id).n >= MAX_PER_ACCOUNT) return { ok: false, error: 'Too many links.' };
  const token = crypto.randomBytes(32).toString('base64url');
  tx(() => {
    run('UPDATE password_resets SET used = 1 WHERE user_id = ?', u.id); // only the newest link works
    run(`INSERT INTO password_resets(token_hash, user_id, by_admin, expires_at) VALUES(?, ?, ?, datetime('now', '+${RESET_MINUTES} minutes'))`, hash(token), u.id, byAdmin ? 1 : 0);
    audit(byAdmin, 'PASSWORD_RESET_LINK_SENT', u, ip);
  });
  const appName = getSetting('app_name', 'Project Tracker');
  // the code is after "#", so it is never sent to a server or written to its logs when the page opens
  return sendMail({ to: u.email, subject: 'Reset your password', text: `Hello ${String(u.name).split(' ')[0]},\n\n`
    + `${byAdmin ? 'An administrator sent you this link' : 'Someone (hopefully you) asked for a link'} to set a new password for ${appName}. Open it to choose one:\n\n`
    + `${resetSiteUrl()}/reset-password#${token}\n\nThe link works once, for ${RESET_MINUTES} minutes.\n\n`
    + 'If you did not expect this, ignore this email: your password stays as it is.' });
}

export const resetUser = (token) => (typeof token === 'string' && token ? get(`SELECT u.* FROM password_resets p JOIN users u ON u.id = p.user_id
  WHERE p.token_hash = ? AND p.used = 0 AND p.expires_at > datetime('now') AND u.status = 'active'`, hash(token)) : null);

export function usePasswordReset(u, password, ip) {
  tx(() => {
    run('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?', hashPassword(password), u.id);
    run('UPDATE password_resets SET used = 1 WHERE user_id = ?', u.id);
    run('DELETE FROM sessions WHERE user_id = ?', u.id); // signed out everywhere
    audit(u.id, 'PASSWORD_RESET', u, ip);
  });
  sendMailLater({ to: u.email, subject: 'Your password was changed', text: `Hello ${String(u.name).split(' ')[0]},\n\nYour password was just changed with a link sent to this address, and you were signed out on all devices.\n\nIf this was not you, tell your administrator right away.` });
}
