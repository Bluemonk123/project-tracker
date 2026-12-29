import { useState } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { api } from '../api.js';
import { useApp, useLoad } from '../context.jsx';
import Icon from '../components/Icon.jsx';
import { Loading, ErrorBox, Empty, Modal, Field, Person, useAsync, confirmDialog, MoreMenu, ColorPicker, Pill } from '../components/ui.jsx';
import { timeAgo, fmtSize, fmtDateTime } from '../lib/format.js';
import AdminTickets, { EmailSetup } from './tickets/AdminTickets.jsx';

const BOARD_COLUMN_NAMES = { new: 'New', design: 'Picked', develop: 'In-Progress', testing: 'Testing', closed: 'Close', rejected: 'Reject' };

// ---------------- users ----------------
function UserModal({ user, onClose, onSaved }) {
  const { meta, isAdmin } = useApp();
  const teams = useLoad(() => api.get('/teams'), []);
  const roleList = meta.roles.filter(r => r.scope === 'project');
  const [f, setF] = useState({
    name: user?.name || '', email: user?.email || '', job_title: user?.job_title || '', password: '',
    role_ids: user?.role_ids || [], all_projects: !!user?.all_projects, is_admin: !!user?.is_admin,
    ticket_access: user?.ticket_access || '',
    team_ids: null,
  });
  const [busy, run] = useAsync();
  const set = (k, v) => setF(s => ({ ...s, [k]: v }));
  const currentTeams = f.team_ids ?? (teams.data || []).filter(t => user && t.members.some(m => m.id === user.id)).map(t => t.id);
  const gen = () => set('password', Math.random().toString(36).slice(2, 8) + Math.random().toString(36).slice(2, 6).toUpperCase());
  const save = async () => {
    const body = { ...f, team_ids: f.team_ids ?? undefined, password: f.password || undefined, ticket_access: f.ticket_access || null };
    const r = await run(() => (user ? api.patch(`/admin/users/${user.id}`, body) : api.post('/admin/users', body)), user ? 'User saved' : 'User created');
    if (r) { onSaved(); onClose(); }
  };
  return (
    <Modal title={user ? `Edit ${user.name}` : 'New user'} wide onClose={onClose} onSubmit={save} footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy}>{user ? 'Save' : 'Create user'}</button></>}>
      <div className="form-grid">
        <Field label="Full name"><input type="text" value={f.name} onChange={(e) => set('name', e.target.value)} required /></Field>
        <Field label="Email" hint="Used to sign in."><input type="email" value={f.email} onChange={(e) => set('email', e.target.value)} required /></Field>
        <Field label="Job title"><input type="text" value={f.job_title} onChange={(e) => set('job_title', e.target.value)} placeholder="e.g. QA engineer" /></Field>
        <Field label="Enable Ticket Board" hint="For this person only, on top of their role. To be assigned tickets they also need to be in the Support Team (Teams page).">
          <select value={f.ticket_access} onChange={(e) => set('ticket_access', e.target.value)}>
            <option value="">Off (as their role allows)</option>
            <option value="work">On: work on tickets</option>
            <option value="lead">On: Ticket lead (can also assign tickets)</option>
          </select>
        </Field>

        <Field label="Roles" className="span-2" hint="Their own roles (also the Current role on the Teams page). They decide what this person can do; a project can give them another role. Roles and permissions: Administration → Roles.">
          <div className="row wrap">
            {roleList.map(r => (
              <label key={r.id} className="check small" style={{ padding: '4px 8px', border: '1px solid var(--line)', borderRadius: 6 }}>
                <input type="checkbox" checked={f.role_ids.includes(r.id)} onChange={(e) => set('role_ids', e.target.checked ? [...f.role_ids, r.id] : f.role_ids.filter(x => x !== r.id))} />{r.name}
              </label>
            ))}
          </div>
        </Field>
        <Field label={user ? 'Set a new password' : 'Password'} hint={user ? (user.has_password ? 'Leave empty to keep the current password. If you set one, tell it to them: they sign in with it once, then choose their own.' : 'No password yet: set one so they can sign in.') : 'At least 8 characters, or leave empty and set it later (they cannot sign in until then).'}>
          <div className="row"><input type="text" value={f.password} onChange={(e) => set('password', e.target.value)} minLength={8} autoComplete="off" /><button type="button" className="btn" onClick={gen}>Generate</button></div>
        </Field>
        {isAdmin && <Field label="Administrator"><label className="check"><input type="checkbox" checked={f.is_admin} onChange={(e) => set('is_admin', e.target.checked)} />Full access to everything, including this page</label></Field>}
        <Field label="Teams" className="span-2">
          <div className="row wrap">
            {(teams.data || []).map(t => (
              <label key={t.id} className="check small" style={{ padding: '4px 8px', border: '1px solid var(--line)', borderRadius: 6 }}>
                <input type="checkbox" checked={currentTeams.includes(t.id)} onChange={(e) => set('team_ids', e.target.checked ? [...currentTeams, t.id] : currentTeams.filter(x => x !== t.id))} />{t.name}
              </label>
            ))}
            {!teams.data?.length && <span className="small muted">No teams yet.</span>}
          </div>
        </Field>
      </div>
    </Modal>
  );
}

// Forgotten password: email a link (the person chooses the password), or set a temporary one
function ResetPasswordModal({ user, onClose, onSaved }) {
  const [pw, setPw] = useState('');
  const [busy, run] = useAsync();
  const gen = () => { const a = crypto.getRandomValues(new Uint32Array(10)); const c = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'; setPw([...a].map(x => c[x % c.length]).join('')); };
  const link = async () => { if (await run(() => api.post(`/admin/users/${user.id}/reset-link`, {}), `Link sent to ${user.email}`)) onClose(); };
  const save = async () => { if (await run(() => api.patch(`/admin/users/${user.id}`, { password: pw }), 'Temporary password set. Tell it to them.')) { onSaved(); onClose(); } };
  return (
    <Modal title={`Reset password: ${user.name}`} onClose={onClose} onSubmit={save} footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button className={`btn${user.can_email_reset ? '' : ' primary'}`} disabled={busy || pw.length < 8}>Set this password</button></>}>
      {user.can_email_reset ? (
        <div className="pw-reset-opt">
          <b>Email a link (recommended)</b>
          <p className="small soft">{user.name} gets a link at <b>{user.email}</b> and chooses a new password. It works once, for 30 minutes.</p>
          <button type="button" className="btn primary" disabled={busy} onClick={link}><Icon name="mail" size={15} />Email reset link</button>
        </div>
      ) : <p className="small soft" style={{ marginTop: 0 }}>A link cannot be emailed to {user.email}, so set a temporary password.</p>}
      <Field label={user.can_email_reset ? 'Or set a temporary password' : 'Temporary password'} hint="At least 8 characters. They are signed out now. Tell them this password by phone or chat: they sign in with it once, then choose their own.">
        <div className="row"><input type="text" value={pw} onChange={(e) => setPw(e.target.value)} minLength={8} autoComplete="off" /><button type="button" className="btn" onClick={gen}>Generate</button></div>
      </Field>
    </Modal>
  );
}

function Users() {
  const { user: me, reloadMeta } = useApp();
  const { data, error, loading, reload } = useLoad(() => api.get('/admin/users'), []);
  const [modal, setModal] = useState(null);
  const [resetFor, setResetFor] = useState(null);
  const [q, setQ] = useState('');
  const [, run] = useAsync();
  const refresh = () => { reload(); reloadMeta(); };
  const rows = (data || []).filter(u => !q || `${u.name} ${u.email} ${u.job_title || ''} ${u.teams || ''}`.toLowerCase().includes(q.toLowerCase()));
  if (loading && !data) return <Loading />;
  return (
    <>
      <div className="filterbar">
        <input type="search" placeholder="Filter people" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="small muted">{data.filter(u => u.status === 'active').length} active, {data.filter(u => u.status === 'locked').length} locked</span>
        <span className="spacer" />
        <button className="btn primary" onClick={() => setModal({})}><Icon name="plus" />New user</button>
      </div>
      <ErrorBox error={error} />
      <div className="panel table-wrap">
        <table className="table">
          <thead><tr><th>Name</th><th className="hide-sm">Job title</th><th>Roles</th><th className="hide-sm">Teams</th><th className="num">Projects</th><th className="hide-sm">Last sign-in</th><th>Status</th><th /></tr></thead>
          <tbody>
            {rows.map(u => (
              <tr key={u.id}>
                <td><Person id={u.id} name={u.name} /><div className="xs muted" style={{ paddingLeft: 29 }}>{u.email}</div></td>
                <td className="hide-sm soft">{u.job_title || '—'}</td>
                <td>{u.role_names?.length ? u.role_names.join(', ') : <span className="muted">None</span>}{u.all_projects ? <span className="tag" style={{ marginLeft: 6 }}>All projects</span> : null}{u.is_admin ? <span className="tag accent" style={{ marginLeft: 6 }}>Admin</span> : null}{u.ticket_access ? <span className="tag" style={{ marginLeft: 6 }}>{u.ticket_access === 'lead' ? 'Ticket lead' : 'Tickets'}</span> : null}</td>
                <td className="hide-sm small soft">{u.teams || '—'}</td>
                <td className="num">{u.project_count}</td>
                <td className="hide-sm small muted">{u.last_login_at ? timeAgo(u.last_login_at) : 'Never'}</td>
                <td>{u.status === 'locked' ? <span className="tag danger">Locked</span> : <span className="tag ok">Active</span>}{!u.has_password && <span className="tag signal" style={{ marginLeft: 6 }} title="Set a password so they can sign in">No password yet</span>}</td>
                <td className="num">
                  <MoreMenu>
                    <button className="menu-item" onClick={() => setModal({ user: u })}><Icon name="edit" size={16} />Edit</button>
                    {u.id !== me.id && <button className="menu-item" onClick={() => setResetFor(u)}><Icon name="key" size={16} />Reset password</button>}
                    {u.id !== me.id && <button className="menu-item" onClick={async () => { await run(() => api.patch(`/admin/users/${u.id}`, { status: u.status === 'locked' ? 'active' : 'locked' }), u.status === 'locked' ? 'User unlocked' : 'User locked and signed out'); refresh(); }}>
                      <Icon name="shield" size={16} />{u.status === 'locked' ? 'Unlock' : 'Lock (block sign-in)'}</button>}
                    {u.id !== me.id && <button className="menu-item danger" onClick={async () => {
                      if (await confirmDialog({ message: `Delete ${u.name}? Their comments and history stay, shown without a name. Locking is usually better.`, confirmLabel: 'Delete user', danger: true })) { await run(() => api.del(`/admin/users/${u.id}`), 'User deleted'); refresh(); }
                    }}><Icon name="trash" size={16} />Delete</button>}
                  </MoreMenu>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {resetFor && <ResetPasswordModal user={resetFor} onClose={() => setResetFor(null)} onSaved={refresh} />}
      {modal && <UserModal user={modal.user} onClose={() => setModal(null)} onSaved={refresh} />}
    </>
  );
}

// ---------------- roles ----------------
// The permission window is laid out here (short names, hints, groups); the server's catalogue is still the list of
// what exists, so anything not placed below shows up under "Other" rather than being lost.
const PERM_LAYOUT = [
  { scope: 'project', title: 'In projects', sub: 'Applies in every project for everyone with this role, whether or not they are a member of the project.', groups: [
    { name: 'Project', items: [
      ['project.view', 'View project', 'Needed for everything else in a project'],
      ['board.view', 'Project Details'],
      ['project.edit', 'Edit details and status'],
      ['project.brief', 'Edit brief and customer'],
      ['project.documents', 'Upload documents'],
      ['project.members', 'Manage members'],
      ['project.versions', 'Versions and categories'],
      ['news.manage', 'Post announcements'],
      ['project.archive', 'Archive and delete project', null, true],
    ] },
    { name: 'Tasks', items: [
      ['wp.view', 'View tasks'],
      ['wp.create', 'Create tasks'],
      ['wp.edit_own', 'Edit own tasks', 'Tasks assigned to them'],
      ['wp.edit', 'Edit any task'],
      ['wp.assign', 'Assign to people'],
      ['wp.comment', 'Comment'],
      ['wp.import', 'Bulk upload', 'Excel / CSV'],
      ['modules.manage', 'Manage modules', 'Add, rename, merge, remove'],
      ['wp.delete', 'Delete tasks', null, true],
    ] },
    { name: 'Sprints & time', items: [
      ['sprint.manage', 'Plan sprints', 'Create, start, end, move tasks'],
      ['time.log', 'Log own time'],
      ['time.view_all', "See everyone's time"],
      ['time.edit_all', "Edit everyone's time"],
    ] },
    { name: 'Meetings, wiki & files', items: [
      ['meetings.view', 'View meetings'],
      ['meetings.manage', 'Create and run meetings'],
      ['wiki.view', 'View wiki'],
      ['wiki.edit', 'Edit wiki'],
      ['files.upload', 'Upload files'],
    ] },
    { name: 'Tech stack & security', items: [
      ['tech.manage', 'Manage technologies'],
      ['tech.version', 'Update versions used'],
      ['security.manage', 'Update data security checks'],
    ] },
  ] },
  { scope: 'global', title: 'Across the whole app', sub: 'Applies everywhere, for everyone who has this role.', groups: [
    { name: 'Pages', items: [
      ['teams.view', 'Teams page'],
      ['research.view', 'Research page', 'Add requirements and notes'],
      ['reports.view', 'Reports', 'Portfolio and workload'],
      ['board.tickets', 'Tickets column on Sprint Board'],
    ] },
    { name: 'Ticket Board', items: [
      ['tickets.view', 'Open Ticket Board', 'See all tickets'],
      ['tickets.create', 'Create tickets'],
      ['tickets.edit', 'Work on tickets', 'Reply, notes, fields, take'],
      ['tickets.assign', 'Ticket lead', 'Assign to other engineers'],
    ] },
    { name: 'Administration', items: [
      ['projects.create', 'Create projects'],
      ['teams.manage', 'Manage teams'],
      ['admin.users', 'Manage users', null, true],
      ['admin.roles', 'Manage roles and permissions', null, true],
      ['admin.settings', 'Types, statuses, priorities, settings', null, true],
    ] },
  ] },
];
// ticking one of these also ticks what it needs; unticking the need unticks them
const PERM_NEEDS = {
  'board.view': 'project.view', 'project.edit': 'project.view', 'project.brief': 'project.view', 'project.documents': 'project.view',
  'project.members': 'project.view', 'project.versions': 'project.view', 'news.manage': 'project.view', 'project.archive': 'project.view',
  'wp.view': 'project.view', 'wp.create': 'wp.view', 'wp.edit_own': 'wp.view', 'wp.edit': 'wp.view', 'wp.assign': 'wp.view', 'wp.comment': 'wp.view',
  'wp.import': 'wp.create', 'modules.manage': 'wp.view', 'wp.delete': 'wp.view', 'sprint.manage': 'wp.view',
  'time.view_all': 'time.log', 'time.edit_all': 'time.view_all', 'meetings.manage': 'meetings.view', 'wiki.edit': 'wiki.view',
  'tickets.create': 'tickets.view', 'tickets.edit': 'tickets.view', 'tickets.assign': 'tickets.edit',
};
const needsOf = (k) => { const out = []; let n = PERM_NEEDS[k]; while (n && !out.includes(n)) { out.push(n); n = PERM_NEEDS[n]; } return out; };
const dependentsOf = (k) => Object.keys(PERM_NEEDS).filter(x => needsOf(x).includes(k));

function RoleModal({ role, roles = [], scope, catalogue, onClose, onSaved }) {
  // Switch between roles from the window itself (the role-name dropdown); changes are saved per role.
  const formOf = (r) => ({ name: r?.name || '', description: r?.description || '', permissions: r?.permissions || [], scope: r?.scope || scope });
  const [roleId, setRoleId] = useState(role?.id || null);
  const [saved, setSaved] = useState({}); // what this window saved, so switching back shows it before the list reloads
  const loadOf = (id) => saved[id] || formOf(roles.find(r => r.id === id) || (id === role?.id ? role : null));
  const [f, setF] = useState(() => formOf(role));
  const [orig, setOrig] = useState(() => formOf(role));
  const [renaming, setRenaming] = useState(!role);
  const [q, setQ] = useState('');
  const [busy, run] = useAsync();
  const known = new Map([...catalogue.project, ...catalogue.global].map(p => [p.key, p]));
  const placed = new Set(PERM_LAYOUT.flatMap(s => s.groups.flatMap(g => g.items.map(i => i[0]))));
  const extra = [...known.values()].filter(p => !placed.has(p.key)).map(p => [p.key, p.label]);
  const layout = PERM_LAYOUT.map((s, i) => ({ ...s, groups: [...s.groups.map(g => ({ ...g, items: g.items.filter(it => known.has(it[0])) })),
    ...(i === PERM_LAYOUT.length - 1 && extra.length ? [{ name: 'Other', items: extra }] : [])] }));
  const has = new Set(f.permissions);
  const setPerms = (next) => setF(s => ({ ...s, permissions: [...next].filter(k => known.has(k)) }));
  const toggle = (k) => {
    const next = new Set(has);
    if (next.has(k)) { next.delete(k); dependentsOf(k).forEach(d => next.delete(d)); } else { next.add(k); needsOf(k).forEach(n => next.add(n)); }
    setPerms(next);
  };
  const setGroup = (items, on) => {
    const next = new Set(has);
    items.forEach(([k]) => { if (on) { next.add(k); needsOf(k).forEach(n => next.add(n)); } else { next.delete(k); dependentsOf(k).forEach(d => next.delete(d)); } });
    setPerms(next);
  };
  const needle = q.trim().toLowerCase();
  const match = (it) => !needle || `${it[1]} ${it[2] || ''} ${it[0]}`.toLowerCase().includes(needle);
  const copyFrom = (id) => { const r = roles.find(x => x.id === Number(id)); if (r) setPerms(new Set(r.permissions)); };
  const dirty = f.name.trim() !== orig.name.trim() || [...f.permissions].sort().join() !== [...orig.permissions].sort().join();
  const persist = async () => {
    if (!f.name.trim()) { await run(async () => { throw new Error('Name the role.'); }); return false; }
    const r = await run(() => (roleId ? api.patch(`/admin/roles/${roleId}`, f) : api.post('/admin/roles', f)), roleId ? `${f.name} saved` : 'Role created');
    if (!r) return false;
    const id = roleId || r.id;
    if (id) { setSaved(m => ({ ...m, [id]: f })); setRoleId(id); }
    setOrig(f); onSaved();
    return true;
  };
  const save = async () => { if (await persist()) onClose(); };
  const switchTo = async (id) => {
    if (!id || id === roleId) return;
    if (dirty) {
      const keep = await confirmDialog({ title: 'Unsaved changes', message: `Save the changes to ${f.name || 'this role'} before switching?`, confirmLabel: 'Save', cancelLabel: "Don't save" });
      if (keep && !(await persist())) return;
    }
    const next = loadOf(id);
    setRoleId(id); setF(next); setOrig(next); setRenaming(false); setQ('');
  };
  const total = known.size;
  return (
    <Modal title={roleId ? 'Role permissions' : 'New role'} wide="xl" onClose={onClose} onSubmit={save}
      footer={<><span className="small muted rm-count">{has.size} of {total} permissions{dirty ? ' · unsaved changes' : ''}</span><span className="spacer" /><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy}>Save role</button></>}>
      <div className="rm-tools">
        {renaming || !roleId ? (
          <input type="text" className="rm-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required placeholder="Role name, e.g. Business analyst" aria-label="Role name" autoFocus={!!roleId} />
        ) : (
          <select className="rm-name" value={roleId} onChange={(e) => switchTo(Number(e.target.value))} aria-label="Role">
            {roles.map(r => <option key={r.id} value={r.id}>{r.id === roleId ? f.name : (saved[r.id]?.name || r.name)}</option>)}
          </select>
        )}
        {roleId && <button type="button" className="icon-btn sm" onClick={() => setRenaming(v => !v)} title={renaming ? 'Done renaming' : 'Rename this role'} aria-label={renaming ? 'Done renaming' : 'Rename this role'}><Icon name={renaming ? 'check' : 'edit'} size={15} /></button>}
        <label className="rm-search"><Icon name="search" size={15} /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a permission" aria-label="Find a permission" /></label>
        <select value="" onChange={(e) => copyFrom(e.target.value)} aria-label="Copy permissions from another role">
          <option value="">Copy from role…</option>
          {roles.filter(r => r.id !== role?.id).map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
        <button type="button" className="btn sm ghost" onClick={() => setPerms(new Set())} disabled={!has.size}>Clear all</button>
      </div>
      <p className="xs muted" style={{ margin: '6px 0 0' }}>A person's roles apply in <b>every</b> project. Someone with several roles gets every permission that <b>any</b> of them allows; unticking here doesn't take away what another of their roles gives.</p>
      {layout.map(sec => {
        const groups = sec.groups.map(g => ({ ...g, shown: g.items.filter(match) })).filter(g => g.shown.length);
        if (!groups.length) return null;
        return (
          <section key={sec.scope} className="rm-section">
            <div className="rm-sec-head"><h3>{sec.title}</h3><p className="xs muted">{sec.sub}</p></div>
            <div className="rm-groups">
              {groups.map(g => {
                const on = g.items.filter(it => has.has(it[0])).length;
                const all = on === g.items.length;
                return (
                  <div key={g.name} className="rm-group">
                    <div className="rm-group-head">
                      <h4>{g.name}</h4>
                      <span className={`rm-pill${on ? ' on' : ''}`}>{on}/{g.items.length}</span>
                      <span className="spacer" />
                      <button type="button" className="rm-all" onClick={() => setGroup(g.items, !all)}>{all ? 'None' : 'All'}</button>
                    </div>
                    {g.shown.map(([k, label, hint, danger]) => (
                      <label key={k} className={`rm-item${has.has(k) ? ' on' : ''}`} title={known.get(k)?.label}>
                        <input type="checkbox" checked={has.has(k)} onChange={() => toggle(k)} />
                        <span className="rm-text"><span className="rm-label">{label}{danger && <span className="rm-danger">Sensitive</span>}</span>{hint && <span className="rm-hint">{hint}</span>}</span>
                      </label>
                    ))}
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
      {needle && !layout.some(s => s.groups.some(g => g.items.some(match))) && <Empty small title="No permission matches">Try another word.</Empty>}
    </Modal>
  );
}

function Roles() {
  const { reloadMeta, reload: reloadMe } = useApp();
  const { data, error, loading, reload } = useLoad(() => Promise.all([api.get('/admin/roles'), api.get('/admin/permissions')]), []);
  const [modal, setModal] = useState(null);
  const [, run] = useAsync();
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  const [roles, catalogue] = data;
  const refresh = () => { reload(); reloadMeta(); reloadMe(); };
  const move = async (list, i, d) => {
    const ids = list.map(x => x.id);
    [ids[i], ids[i + d]] = [ids[i + d], ids[i]];
    if (await run(() => api.put('/admin/roles/order', { ids }))) refresh();
  };
  const section = (scope, title, help) => (
    <section className="panel" style={{ marginBottom: 20 }}>
      <div className="panel-head"><h3>{title}</h3><span className="small muted hide-sm">{help}</span>
        <div className="actions"><button className="btn sm" onClick={() => setModal({ scope })}><Icon name="plus" />New role</button></div>
      </div>
      <ul className="list">
        {roles.filter(r => r.scope === scope).map((r, i, list) => (
          <li key={r.id}>
            <div className="role-move">
              <button type="button" className="icon-btn sm" aria-label={`Move ${r.name} up`} disabled={i === 0} onClick={() => move(list, i, -1)}>↑</button>
              <button type="button" className="icon-btn sm" aria-label={`Move ${r.name} down`} disabled={i === list.length - 1} onClick={() => move(list, i, 1)}>↓</button>
            </div>
            <div className="grow" style={{ minWidth: 0 }}>
              <b>{r.name}</b>{r.builtin ? <span className="tag" style={{ marginLeft: 6 }}>Built in</span> : null}
              <div className="small soft">{r.description || ' '}</div>
              <div className="xs muted">{r.permissions.length} permissions · {r.user_count} {r.user_count === 1 ? 'person' : 'people'} · {r.member_count} project memberships</div>
            </div>
            <button className="btn sm" onClick={() => setModal({ role: r })}>Edit permissions</button>
            {!r.builtin && <button className="icon-btn" aria-label={`Delete ${r.name}`} onClick={async () => {
              if (await confirmDialog({ message: `Delete the role ${r.name}?`, confirmLabel: 'Delete role', danger: true })) { await run(() => api.del(`/admin/roles/${r.id}`), 'Role deleted'); refresh(); }
            }}><Icon name="trash" /></button>}
          </li>
        ))}
      </ul>
    </section>
  );
  return (
    <>
      {section('project', 'Roles', 'The one role list: each person has their own roles (Users, or Current role on the Teams page), and each project member has one of them in that project.')}

      {modal && <RoleModal role={modal.role} roles={roles} scope={modal.scope} catalogue={catalogue} onClose={() => setModal(null)} onSaved={refresh} />}
    </>
  );
}

// ---------------- types / statuses / priorities ----------------
function EnumEditor({ table, title, help, extra }) {
  const { meta, reloadMeta } = useApp();
  const rows = meta[table];
  const [modal, setModal] = useState(null);
  const [, run] = useAsync();
  const move = async (r, dir) => {
    const i = rows.findIndex(x => x.id === r.id), j = i + dir;
    if (j < 0 || j >= rows.length) return;
    await run(() => Promise.all([api.patch(`/admin/${table}/${r.id}`, { position: rows[j].position }), api.patch(`/admin/${table}/${rows[j].id}`, { position: r.position })]));
    reloadMeta();
  };
  return (
    <section className="panel" style={{ marginBottom: 20 }}>
      <div className="panel-head"><h3>{title}</h3><span className="small muted hide-sm">{help}</span>
        <div className="actions"><button className="btn sm" onClick={() => setModal({ row: null })}><Icon name="plus" />Add</button></div>
      </div>
      <ul className="list">
        {rows.map((r, i) => (
          <li key={r.id}>
            <Pill color={r.color}>{r.name}</Pill>
            <span className="small muted grow">{extra(r)}</span>
            <button className="icon-btn" disabled={i === 0} onClick={() => move(r, -1)} aria-label="Move up" style={{ transform: 'rotate(180deg)' }}><Icon name="chevronDown" /></button>
            <button className="icon-btn" disabled={i === rows.length - 1} onClick={() => move(r, 1)} aria-label="Move down"><Icon name="chevronDown" /></button>
            <button className="btn sm ghost" onClick={() => setModal({ row: r })}>Edit</button>
            <button className="icon-btn" aria-label={`Delete ${r.name}`} onClick={async () => {
              if (await confirmDialog({ message: `Delete “${r.name}”?`, confirmLabel: 'Delete', danger: true })) { if (await run(() => api.del(`/admin/${table}/${r.id}`), 'Deleted')) reloadMeta(); }
            }}><Icon name="trash" /></button>
          </li>
        ))}
      </ul>
      {modal && <EnumModal table={table} row={modal.row} onClose={() => setModal(null)} onSaved={reloadMeta} />}
    </section>
  );
}

function EnumModal({ table, row, onClose, onSaved }) {
  const [f, setF] = useState({ tat_days: row?.tat_days ?? '', no_timeline: !!row?.no_timeline, name: row?.name || '', color: row?.color || '#5B6B85', is_closed: !!row?.is_closed, is_default: !!row?.is_default, is_milestone: !!row?.is_milestone, done_ratio: row?.done_ratio ?? '', board_column: row?.board_column || '' });
  const [busy, run] = useAsync();
  const save = async () => {
    const body = { name: f.name, color: f.color };
    if (table === 'statuses') Object.assign(body, { is_closed: f.is_closed, is_default: f.is_default, done_ratio: f.done_ratio === '' ? null : Number(f.done_ratio), board_column: f.board_column || undefined });
    if (table === 'priorities' || table === 'criticalities') body.is_default = f.is_default;
    if (table === 'priorities') Object.assign(body, { no_timeline: f.no_timeline, tat_days: f.no_timeline || f.tat_days === '' ? null : Number(f.tat_days) });
    if (table === 'types') body.is_milestone = f.is_milestone;
    const r = await run(() => (row ? api.patch(`/admin/${table}/${row.id}`, body) : api.post(`/admin/${table}`, body)), 'Saved');
    if (r) { onSaved(); onClose(); }
  };
  return (
    <Modal title={row ? `Edit ${row.name}` : 'Add'} onClose={onClose} onSubmit={save} footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy}>Save</button></>}>
      <Field label="Name"><input type="text" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></Field>
      <Field label="Colour"><ColorPicker value={f.color} onChange={(v) => setF({ ...f, color: v })} /></Field>
      {table === 'statuses' && <>
        <label className="check"><input type="checkbox" checked={f.is_closed} onChange={(e) => setF({ ...f, is_closed: e.target.checked })} />Counts as closed (finished or rejected)</label>
        <label className="check"><input type="checkbox" checked={f.is_default} onChange={(e) => setF({ ...f, is_default: e.target.checked })} />Default for new tasks</label>
        <Field label="Sprint Board column" hint="Which column of the Sprint Board shows work in this status. Dragging a card into a column sets it to the first status of that column.">
          <select value={f.board_column || (f.is_closed ? 'closed' : 'develop')} onChange={(e) => setF({ ...f, board_column: e.target.value })}>
            {Object.entries(BOARD_COLUMN_NAMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </Field>
        <Field label="Set % done to" hint="Optional. When a task moves into this status its % done is set to this value."><input type="number" min="0" max="100" value={f.done_ratio} onChange={(e) => setF({ ...f, done_ratio: e.target.value })} /></Field>
      </>}
      {table === 'priorities' && <>
        <label className="check"><input type="checkbox" checked={f.no_timeline} onChange={(e) => setF({ ...f, no_timeline: e.target.checked })} />No timeline (exception): no TAT and no due date is set</label>
        {!f.no_timeline && (
          <Field label="TAT (working days)" hint="The due date is set to this many working days from the start date (weekends and holidays from Time → Working calendar are skipped). Empty: no automatic due date.">
            <input type="number" min="1" max="365" value={f.tat_days} onChange={(e) => setF({ ...f, tat_days: e.target.value })} placeholder="e.g. 3" style={{ maxWidth: 140 }} />
          </Field>
        )}
      </>}
      {(table === 'priorities' || table === 'criticalities') && <label className="check"><input type="checkbox" checked={f.is_default} onChange={(e) => setF({ ...f, is_default: e.target.checked })} />Default for new tasks</label>}
      {table === 'types' && <label className="check"><input type="checkbox" checked={f.is_milestone} onChange={(e) => setF({ ...f, is_milestone: e.target.checked })} />Milestone (a single date, shown as a diamond in Gantt)</label>}
    </Modal>
  );
}

// ---------------- general ----------------
function General() {
  const { meta, appName, reload, reloadMeta } = useApp();
  const [name, setName] = useState(appName);
  const [acts, setActs] = useState(meta.activities.join('\n'));
  const [maxMb, setMaxMb] = useState(meta.maxUploadMb || 25);
  const [dueOn, setDueOn] = useState(meta.due_dates !== false);
  const [busy, run] = useAsync();
  const save = async (e) => {
    e.preventDefault();
    if (await run(() => api.patch('/admin/settings', { app_name: name, time_activities: acts.split('\n'), task_due_dates: dueOn, ...(meta.maxUploadFromEnv ? {} : { max_upload_mb: Number(maxMb) }) }), 'Settings saved')) { reload(); reloadMeta(); }
  };
  return (
    <form className="panel" onSubmit={save} style={{ maxWidth: 640 }}>
      <div className="panel-head"><h3>General</h3></div>
      <div className="panel-body stack">
        <Field label="Application name" hint="Shown in the sidebar, sign-in page and browser tab."><input type="text" value={name} onChange={(e) => setName(e.target.value)} required /></Field>
        <Field label="Largest file people can upload (MB)" hint={meta.maxUploadFromEnv
          ? `Set to ${meta.maxUploadMb} MB by the MAX_UPLOAD_MB setting on this computer, so it cannot be changed here.`
          : 'Applies to task attachments, project documents, wiki and meeting files. Default 25 MB. Bigger files take more disk space on this computer.'}>
          <input type="number" min={1} max={2048} step={1} value={maxMb} disabled={meta.maxUploadFromEnv} onChange={(e) => setMaxMb(e.target.value)} style={{ maxWidth: 140 }} required />
        </Field>
 <label className="row" style={{ gap: 8, alignItems: 'flex-start' }}>
          <input type="checkbox" checked={dueOn} onChange={(e) => setDueOn(e.target.checked)} style={{ marginTop: 3 }} />
          <span><b>Due dates on tasks</b><span className="xs muted" style={{ display: 'block' }}>When on, new tasks get a due date from their priority (working days) and boards show due dates and overdue work. Off: no due dates anywhere.</span></span>
        </label>
        <Field label="Time tracking activities" hint="One per line. People pick one when logging time."><textarea rows={8} value={acts} onChange={(e) => setActs(e.target.value)} /></Field>
      </div>
      <div className="modal-foot"><button className="btn primary" disabled={busy}>Save settings</button></div>
    </form>
  );
}

const HOURS = [1, 2, 4, 6, 12, 24];
const KEEP = [7, 14, 30, 60, 90, 365];

// Copies into a folder on this computer: a OneDrive / Google Drive / Dropbox folder syncs them to other computers.
// Copy live data to staging: a key for Project Tracker.bat (Copy live data) on the office computer
function SyncKey() {
  const { data, reload } = useLoad(() => api.get('/admin/sync-key'), []);
  const env = useLoad(() => api.get('/health'), []).data?.env;
  const [key, setKey] = useState(null);
  const [busy, run] = useAsync();
  if (!data) return null;
  const create = async () => {
    if (data.on && !await confirmDialog({ message: 'Create a new sync key? The old one stops working, so the office computer will ask for the new one.', confirmLabel: 'Create new key' })) return;
    const r = await run(() => api.post('/admin/sync-key'), 'Sync key created');
    if (r) { setKey(r.key); reload(); }
  };
  const off = async () => { if (await confirmDialog({ message: 'Switch off copying the live data? The key stops working.', confirmLabel: 'Switch off', danger: true }) && await run(() => api.del('/admin/sync-key'), 'Switched off')) { setKey(null); reload(); } };
  return (
    <section className="panel">
      <div className="panel-head"><h3>Copy live data to staging</h3><span className="xs muted">Lets Project Tracker.bat (option 2, Copy live data) on the office computer copy this site's data (database and files) into the staging copy.</span></div>
      <div className="panel-body stack">
        {env === 'staging' && <div className="info-box">This is the staging copy: create the key on the <b>live site</b>, then open <code>Project Tracker.bat</code> on this computer and choose 2 (Copy live data).</div>}
        <p className="small" style={{ margin: 0 }}>{data.on ? <>On, key created {fmtDateTime(data.created_at)}{data.last_used ? `, last used ${fmtDateTime(data.last_used)}` : ', not used yet'}.</> : 'Off: no key yet.'}</p>
        {key && (
          <div className="info-box">
            <div className="small" style={{ marginBottom: 6 }}>Copy this key now: it is shown only once. Paste it when Project Tracker.bat (Copy live data) asks for it. Keep it private: it can download all the data.</div>
            <div className="row" style={{ gap: 8 }}><code style={{ wordBreak: 'break-all' }}>{key}</code><button type="button" className="btn sm" onClick={() => navigator.clipboard?.writeText(key)}>Copy</button></div>
          </div>
        )}
        <div className="row" style={{ gap: 8 }}>
          <button type="button" className="btn" disabled={busy} onClick={create}>{data.on ? 'Create new sync key' : 'Create sync key'}</button>
          {data.on && <button type="button" className="btn ghost" disabled={busy} onClick={off}>Switch off</button>}
        </div>
      </div>
    </section>
  );
}

function BackupCopy() {
  const { data, error, loading, reload } = useLoad(() => api.get('/admin/backup-copy'), []);
  const [f, setF] = useState(null);
  const [busy, run] = useAsync();
  if (loading && !data) return <section className="panel" style={{ maxWidth: 820 }}><Loading /></section>;
  const v = f || { dir: data?.dir || '', hours: data?.hours || 4, keep_days: data?.keep_days || 30 };
  const set = (k, x) => setF({ ...v, [k]: x });
  const changed = !!f && (f.dir !== (data?.dir || '') || f.hours !== data?.hours || f.keep_days !== data?.keep_days);
  const last = data?.last;
  const win = data?.platform === 'win32';
  const save = async () => {
    const r = await run(() => api.put('/admin/backup-copy', v));
    if (r) { setF(null); reload(); }
  };
  return (
    <section className="panel" style={{ maxWidth: 820 }}>
      <div className="panel-head"><h3>Copy backups to a folder</h3>
        <div className="actions">{data?.dir && <button className="btn sm" disabled={busy} onClick={async () => { await run(() => api.post('/admin/backup-copy/run')); reload(); }}><Icon name="database" />{busy ? 'Copying…' : 'Copy now'}</button>}</div>
      </div>
      <ErrorBox error={error} />
      <div className="panel-body stack">
        <p className="small soft" style={{ margin: 0 }}>Every few hours the app saves a copy of the database and the uploaded files into a folder. By default that is the <b>Backup copies</b> folder inside the app's own folder (next to Project Tracker.bat); you can choose another. A folder on a <b>second drive or a USB drive</b> is safest, because the copies survive if this computer's own disk fails.</p>
        <div className="form-grid three">
          <Field label="Folder on this computer" className="span-2" hint={win ? 'Full path, e.g. D:\\Project Tracker Backups. The folder is created if needed.' : 'Full path, e.g. /Volumes/USB/Project Tracker Backups. The folder is created if needed.'}>
            <input type="text" list="pt-copy-dirs" value={v.dir} placeholder="Full path of the folder; leave empty to turn off" onChange={(e) => set('dir', e.target.value)} />
            <datalist id="pt-copy-dirs">{(data?.suggestions || []).map(d => <option key={d} value={d} />)}</datalist>
          </Field>
          <span />
          <Field label="Copy every">
            <select value={v.hours} onChange={(e) => set('hours', Number(e.target.value))}>{HOURS.map(h => <option key={h} value={h}>{h === 24 ? 'day' : `${h} hour${h > 1 ? 's' : ''}`}</option>)}</select>
          </Field>
          <Field label="Keep copies for">
            <select value={v.keep_days} onChange={(e) => set('keep_days', Number(e.target.value))}>{KEEP.map(d => <option key={d} value={d}>{d === 365 ? '1 year' : `${d} days`}</option>)}</select>
          </Field>
          <Field label="&nbsp;"><button type="button" className="btn primary" disabled={busy || !changed} onClick={save}>{v.dir ? 'Save and copy now' : 'Save'}</button></Field>
        </div>
        {data?.default_dir && v.dir !== data.default_dir && (
          <div className="row wrap small"><button type="button" className="btn sm" onClick={() => set('dir', data.default_dir)}><Icon name="folder" />Use the app's own folder</button><span className="muted">{data.default_dir}</span></div>
        )}
        {data?.suggestions?.length > 0 && !v.dir && (
          <div className="row wrap small">Suggestions:
            {data.suggestions.map(d => <button key={d} type="button" className="btn sm ghost" onClick={() => set('dir', d)}>{d}</button>)}
          </div>
        )}
        {data?.dir && (
          <div className="small">
            <b>Last copy: </b>
            {!last ? <span className="muted">not yet</span>
              : last.ok ? <>{timeAgo(last.at.replace('T', ' ').slice(0, 19))}, {last.file} ({fmtSize(last.size)}){last.uploads_copied ? `, ${last.uploads_copied} new uploaded file${last.uploads_copied > 1 ? 's' : ''}` : ''}</>
              : <span className="text-danger">failed {timeAgo(last.at.replace('T', ' ').slice(0, 19))}: {last.error}</span>}
            <div className="xs muted" style={{ marginTop: 4 }}>Copies are made while the app is running. The folder also holds a “HOW TO RESTORE” note.</div>
          </div>
        )}
      </div>
    </section>
  );
}

function Backups() {
  const { data, error, loading, reload } = useLoad(() => api.get('/admin/backups'), []);
  const [busy, run] = useAsync();
  return (
    <section className="panel" style={{ maxWidth: 820 }}>
      <div className="panel-head"><h3>Backups</h3>
        <div className="actions"><a className="btn sm" href="/api/admin/full-backup.zip" title="The database and all uploaded files in one zip: keep it safe, or load it on a new server"><Icon name="download" />Download full backup</a><button className="btn primary sm" disabled={busy} onClick={async () => { if (await run(() => api.post('/admin/backups'), 'Backup created')) reload(); }}><Icon name="database" />Back up now</button></div>
      </div>
      <div className="panel-body stack tight">
        <p className="small soft" style={{ margin: 0 }}>A copy of the database is made automatically once a day while the app is running, and the last 14 daily copies are kept in the <code>data/backups</code> folder. Download a copy now and then and keep it somewhere else, such as a USB drive or shared drive.</p>
        <p className="small soft" style={{ margin: 0 }}><b>Download full backup</b> gives one zip with the database and every uploaded file. Keep it safe: it holds all your data. To move to a new server, open the new, empty app and choose <b>Load backup</b> on its first page.</p>
        <p className="small soft" style={{ margin: 0 }}>To restore on this computer, stop the app, replace <code>data/tracker.db</code> with a backup file renamed to <code>tracker.db</code>, and start the app again. Uploaded files live in <code>data/uploads</code>; copy that folder too when moving computers.</p>
      </div>
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : !data?.length ? <Empty small>No backups yet. The first automatic one is made a few seconds after start-up.</Empty> : (
        <ul className="list">
          {data.map(b => (
            <li key={b.name}>
              <Icon name="database" size={16} />
              <span className="grow ellipsis">{b.name}<div className="xs muted">{fmtDateTime(b.created_at.replace('T', ' ').slice(0, 19))}, {fmtSize(b.size)}</div></span>
              <a className="btn sm" href={`/api/admin/backups/${encodeURIComponent(b.name)}`}><Icon name="download" />Download</a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default function Admin() {
  const { can, isAdmin } = useApp();
  const tabs = [
    ['users', 'Users', can('admin.users')],
    ['roles', 'Roles and permissions', can('admin.roles')],
    ['work', 'Types, statuses, priorities', can('admin.settings')],
    ['general', 'General', can('admin.settings')],
    ['tickets', 'Ticket Board', can('admin.settings')],
    ['email', 'Email Setup', isAdmin],
    ['backups', 'Backups', isAdmin],
  ].filter(t => t[2]);
  if (!tabs.length) return <div className="content"><Empty title="Administrators only">You do not have access to administration.</Empty></div>;
  return (
    <div className="content">
      <div className="page-head"><div className="grow"><h1>Administration</h1><p>People, roles, workflow settings and backups.</p></div></div>
      <nav className="tabs" style={{ marginTop: -8, marginBottom: 18, borderBottom: '1px solid var(--line)' }}>
        {tabs.map(([p, l]) => <NavLink key={p} to={`/admin/${p}`}>{l}</NavLink>)}
      </nav>
      <Routes>
        <Route index element={<Navigate to={tabs[0][0]} replace />} />
        <Route path="users" element={<Users />} />
        <Route path="roles" element={<Roles />} />
        <Route path="work" element={<>
          <EnumEditor table="types" title="Task types" help="What kinds of work you track." extra={(r) => (r.is_milestone ? 'Milestone' : '')} />
          <EnumEditor table="statuses" title="Statuses" help="The steps work moves through, and the Kanban column each one appears in." extra={(r) => [BOARD_COLUMN_NAMES[r.board_column] ? `Board: ${BOARD_COLUMN_NAMES[r.board_column]}` : null, r.is_closed ? 'Closed' : 'Open', r.is_default ? 'Default' : null, r.done_ratio != null ? `sets ${r.done_ratio}% done` : null].filter(Boolean).join(', ')} />
          <EnumEditor table="priorities" title="Priorities" help="How soon the work is needed, and its TAT (working days) that sets the due date. Lowest first (P1 is the highest)."
            extra={(r) => [r.no_timeline ? 'No timeline (no due date)' : r.tat_days ? `TAT ${r.tat_days} working day${r.tat_days === 1 ? '' : 's'}` : 'No TAT', r.is_default ? 'Default' : ''].filter(Boolean).join(' · ')} />
        </>} />
        <Route path="general" element={<General />} />
        <Route path="tickets" element={<AdminTickets />} />
        <Route path="email" element={<EmailSetup />} />
        <Route path="backups" element={<div className="stack"><Backups /><BackupCopy /><SyncKey /></div>} />
      </Routes>
    </div>
  );
}
