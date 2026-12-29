// End-to-end API test. Runs against a throwaway database.
process.env.TIMER_CUTOFF_HOUR = 'off'; // the 10 PM day cut-off has its own test with fixed times
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-test-'));
process.env.DATA_DIR = tmp;
const { createApp } = await import('../index.js');

let server, base;
before(async () => {
  server = createApp().listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

function client() {
  const jar = {};
  const cookie = () => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
  const call = async (method, url, body) => {
    if (method !== 'GET' && !jar.pt_csrf) await call('GET', '/health'); // picks up the CSRF cookie
    const isForm = body instanceof FormData;
    const headers = { cookie: cookie(), 'x-csrf-token': jar.pt_csrf || '' };
    if (!isForm) headers['Content-Type'] = 'application/json';
    const res = await fetch(base + url, { method, headers, body: isForm ? body : body ? JSON.stringify(body) : undefined });
    for (const sc of res.headers.getSetCookie()) {
      const [kv] = sc.split(';'); const i = kv.indexOf('=');
      const k = kv.slice(0, i), v = kv.slice(i + 1);
      if (v) jar[k] = v; else delete jar[k];
    }
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('json') ? await res.json() : await res.text();
    return { status: res.status, data, headers: res.headers };
  };
  return { jar, cookie, get: u => call('GET', u), post: (u, b) => call('POST', u, b), patch: (u, b) => call('PATCH', u, b), put: (u, b) => call('PUT', u, b), del: (u, b) => call('DELETE', u, b) };
}

const admin = client();
const dev = client();
const outsider = client();
const ids = {};

test('first-run setup creates the administrator', async () => {
  assert.equal((await admin.get('/setup-status')).data.needsSetup, true);
  const r = await admin.post('/setup', { name: 'Asha Admin', email: 'admin@office.local', password: 'secret123' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await admin.post('/setup', { name: 'x', email: 'x@x', password: 'secret123' })).status, 400);
  const me = await admin.get('/auth/me');
  assert.equal(me.data.user.is_admin, 1);
});

test('admin creates users, roles and a team', async () => {
  const meta = (await admin.get('/meta')).data;
  ids.devRole = meta.roles.find(r => r.name === 'Backend Developer').id;
  ids.pmRole = meta.roles.find(r => r.name === 'Product Manager').id;
  ids.employee = undefined;
  let r = await admin.post('/admin/users', { name: 'Dev One', email: 'dev@office.local', password: 'password1', role_ids: [ids.employee].filter(Boolean) });
  assert.equal(r.status, 201, JSON.stringify(r.data)); ids.dev = r.data.id;
  r = await admin.post('/admin/users', { name: 'Out Sider', email: 'out@office.local', password: 'password1', role_ids: [ids.employee].filter(Boolean) });
  ids.out = r.data.id;
  r = await admin.post('/admin/roles', { name: 'Designer', scope: 'project', permissions: ['project.view', 'wp.view', 'bogus.perm'] });
  assert.equal(r.status, 201);
  const roles = (await admin.get('/admin/roles')).data;
  assert.deepEqual(roles.find(x => x.name === 'Designer').permissions, ['project.view', 'wp.view']);
  r = await admin.post('/teams', { name: 'Mobile', member_ids: [ids.dev] });
  assert.equal(r.status, 201); ids.team = r.data.id;
  assert.equal((await dev.post('/auth/login', { email: 'dev@office.local', password: 'password1' })).status, 200);
  assert.equal((await outsider.post('/auth/login', { email: 'out@office.local', password: 'password1' })).status, 200);
  assert.equal((await dev.post('/auth/login', { email: 'dev@office.local', password: 'nope' })).status, 401);
});

test('projects, members and visibility', async () => {
  let r = await admin.post('/projects', { name: 'Customer Portal', identifier: 'crm', description: 'Main CRM' });
  assert.equal(r.status, 201, JSON.stringify(r.data)); ids.project = r.data.id;
  assert.equal(r.data.identifier, 'CRM');
  assert.equal((await admin.post('/projects', { name: 'Dup', identifier: 'CRM' })).status, 400);
  assert.equal((await dev.post('/projects', { name: 'Nope', identifier: 'NOPE' })).status, 403);
  r = await admin.post(`/projects/${ids.project}/members`, { team_id: ids.team, role_id: ids.devRole });
  assert.equal(r.data.added, 1);
  assert.equal((await dev.get('/projects')).data.filter(p => p.identifier !== 'GEN').length, 1); // (+ General)
  assert.equal((await outsider.get('/projects')).data.length, 0);
  assert.equal((await outsider.get(`/projects/${ids.project}`)).status, 403);
  r = await dev.get('/projects/CRM');
  assert.equal(r.status, 200);
  assert.ok(r.data.permissions.includes('wp.create'));
  assert.ok(!r.data.permissions.includes('wp.delete'));
  r = await admin.post(`/projects/${ids.project}/versions`, { name: 'v1.0', due_date: '2030-01-01' });
  assert.equal(r.status, 201); ids.version = r.data.id;
});

test('work packages: create, edit rules, journal, relations', async () => {
  assert.equal((await admin.get('/meta')).data.due_dates, false, 'due dates start switched off');
  await admin.patch('/admin/settings', { task_due_dates: true }); // the due-date tests below need them on
  const meta = (await admin.get('/meta')).data;
  const inProgress = meta.statuses.find(s => s.name === 'In-Progress').id;
  const done = meta.statuses.find(s => s.name === 'Close').id;
  const req = meta.types.find(t => t.name === 'Requirement').id;
  let r = await admin.post('/work-packages', { project_id: ids.project, subject: 'Login requirement', type_id: req, version_id: ids.version });
  assert.equal(r.status, 201, JSON.stringify(r.data)); ids.reqWp = r.data.id;
  assert.equal(r.data.key, 'CRM-1');
  r = await admin.post('/work-packages', { project_id: ids.project, subject: 'Build login form', parent_id: ids.reqWp, assignee_id: ids.dev,
    start_date: '2026-01-01', due_date: '2026-01-05', estimated_hours: 6 });
  assert.equal(r.status, 201); ids.task = r.data.id;
  r = await admin.post('/work-packages', { project_id: ids.project, subject: 'Bad dates', start_date: '2026-02-02', due_date: '2026-01-01' });
  assert.equal(r.status, 400);
  // developer can edit own assigned task but not others
  r = await dev.patch(`/work-packages/${ids.task}`, { status_id: inProgress, notes: 'Started @[Asha Admin](user:1)' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await dev.patch(`/work-packages/${ids.reqWp}`, { subject: 'hack' })).status, 403);
  assert.equal((await dev.post('/work-packages', { project_id: ids.project, subject: 'x', assignee_id: 1 })).status, 403);
  r = await dev.post('/work-packages', { project_id: ids.project, subject: 'My own bug', assignee_id: ids.dev });
  assert.equal(r.status, 201); ids.bug = r.data.id;
  assert.equal((await outsider.get(`/work-packages/${ids.task}`)).status, 403);
  // cycles are rejected
  assert.equal((await admin.patch(`/work-packages/${ids.reqWp}`, { parent_id: ids.task })).status, 400);
  // relations
  r = await admin.post(`/work-packages/${ids.task}/relations`, { to_id: ids.bug, type: 'precedes' });
  assert.equal(r.status, 201);
  r = await admin.get(`/work-packages/${ids.task}`);
  assert.equal(r.data.relations.length, 1);
  assert.ok(r.data.journals.some(j => j.notes?.startsWith('Started')));
  assert.equal(r.data.ancestors[0].key, 'CRM-1');
  // closing sets 100%
  r = await admin.patch(`/work-packages/${ids.task}`, { status_id: done });
  assert.equal(r.data.done_ratio, 100);
  // admin got a mention notification
  const n = await admin.get('/notifications?unread=1');
  assert.ok(n.data.some(x => x.reason === 'mentioned'), JSON.stringify(n.data));
  // filtering
  r = await admin.get(`/work-packages?project_id=CRM&status=all&sort=key:asc`);
  assert.equal(r.data.total, 3);
  r = await admin.get(`/work-packages?q=CRM-2&status=all`);
  assert.equal(r.data.rows[0].id, ids.task);
  r = await dev.get('/work-packages?assignee_id=me');
  assert.equal(r.data.total, 1);
  r = await admin.get('/work-packages/export.csv?status=all');
  assert.ok(r.data.includes('Build login form'));
  r = await admin.patch('/work-packages-bulk', { ids: [ids.reqWp, ids.bug], changes: { priority_id: meta.priorities[2].id } });
  assert.equal(r.data.updated, 2);
  r = await dev.post(`/work-packages/${ids.reqWp}/comments`, { notes: 'Looks good' });
  assert.equal(r.status, 201);
});

test('time tracking with visibility rules', async () => {
  let r = await dev.post('/time-entries', { wp_id: ids.bug, hours: 2.5, activity: 'Development', spent_on: '2026-01-02' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal((await dev.post('/time-entries', { wp_id: ids.bug, hours: 30 })).status, 400);
  assert.equal((await outsider.post('/time-entries', { wp_id: ids.bug, hours: 1 })).status, 403);
  await admin.post('/time-entries', { project_id: ids.project, hours: 1 });
  assert.equal((await dev.get('/time-entries')).data.rows.length, 1);
  assert.equal((await admin.get('/time-entries')).data.rows.length, 2);
  r = await admin.get('/time-entries/report?rows=user&cols=activity');
  assert.ok(r.data.length >= 2);
});

test('meetings: recurring daily stand-up, agenda, actions, stand-up updates', async () => {
  let r = await admin.post('/meetings', {
    project_id: ids.project, title: 'Daily stand-up', kind: 'daily', starts_at: '2026-11-02T10:00', duration_minutes: 15,
    include_members: true, recurrence: { frequency: 'weekdays', until: '2026-11-13' }, agenda: [{ title: 'Blockers' }],
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.ids.length, 10);
  ids.meeting = r.data.id;
  r = await dev.get(`/meetings/${ids.meeting}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.participants.length, 2);
  assert.equal(r.data.agenda.length, 1);
  assert.equal(r.data.series.count, 10);
  assert.equal(r.data.can.manage, false);
  r = await dev.put(`/meetings/${ids.meeting}/standup`, { yesterday: 'Login form', today: 'Bug', blockers: 'Need API keys' });
  assert.equal(r.status, 200);
  r = await dev.post(`/meetings/${ids.meeting}/agenda`, { wp_id: ids.bug });
  assert.equal(r.status, 201);
  r = await admin.post(`/meetings/${ids.meeting}/actions`, { subject: 'Get API keys', assignee_id: ids.dev, due_date: '2026-11-04' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  r = await admin.get(`/meetings/${ids.meeting}`);
  assert.equal(r.data.actions.length, 1);
  assert.equal(r.data.standups[0].blockers, 'Need API keys');
  assert.equal((await dev.patch(`/meetings/${ids.meeting}`, { minutes: 'x' })).status, 403);
  r = await admin.patch(`/meetings/${ids.meeting}`, { minutes: 'All good', status: 'closed' });
  assert.equal(r.status, 200);
  r = await admin.post(`/meetings/${ids.meeting}/copy`, { starts_at: '2026-11-20 10:00' });
  assert.equal(r.status, 201);
  r = await admin.get(`/meetings/${ids.meeting}/summary`);
  assert.equal(r.status, 200);
  r = await dev.get(`/meetings/${ids.meeting}/standup-suggestions`);
  assert.equal(r.status, 200);
  assert.ok(r.data.doing.length >= 1);
  r = await admin.get('/meetings?project_id=CRM');
  assert.equal(r.data.length, 11);
  r = await admin.del(`/meetings/${ids.meeting}?scope=future`);
  assert.equal((await admin.get('/meetings?project_id=CRM')).data.length, 0); // copy joined the series too
  // weekly meeting without a project (manager only)
  assert.equal((await dev.post('/meetings', { title: 'All hands', starts_at: '2026-11-06 16:00' })).status, 403);
  r = await admin.post('/meetings', { title: 'Weekly managers', kind: 'weekly', starts_at: '2026-11-06 16:00', participant_ids: [ids.dev], recurrence: { frequency: 'weekly', count: 4 } });
  assert.equal(r.data.ids.length, 4);
  assert.equal((await dev.get(`/meetings/${r.data.id}`)).status, 200);
  assert.equal((await outsider.get(`/meetings/${r.data.id}`)).status, 403);
});

test('wiki, dashboard, reports, search, backups', async () => {
  let r = await dev.post(`/projects/${ids.project}/wiki`, { title: 'Requirements', content: '# Login\nMust support SSO' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  r = await dev.patch(`/wiki/${r.data.id}`, { content: '# Login\nMust support SSO and OTP' });
  assert.equal(r.status, 200);
  r = await dev.get('/dashboard');
  assert.equal(r.status, 200);
  assert.ok(r.data.myWork.length >= 1);
  r = await admin.get('/reports/portfolio');
  assert.equal(r.data.projects.filter(p => p.identifier !== 'GEN').length, 1);
  r = await admin.get('/reports/workload');
  assert.ok(r.data.find(x => x.name === 'Dev One').open_count >= 1);
  r = await admin.get('/search?q=login');
  assert.ok(r.data.workPackages.length >= 1 && r.data.wiki.length === 1);
  assert.equal((await outsider.get('/search?q=login')).data.workPackages.length, 0);
  r = await admin.post('/admin/backups');
  assert.equal(r.status, 201);
  assert.equal((await dev.get('/admin/backups')).status, 403);
  assert.equal((await dev.get('/admin/users')).status, 403);
});

test('locking a user ends their session', async () => {
  await admin.patch(`/admin/users/${ids.out}`, { status: 'locked' });
  assert.equal((await outsider.get('/auth/me')).status, 401);
  assert.equal((await admin.patch(`/admin/users/1`, { status: 'locked' })).status, 400);
});

test('key people: active, broken and unmapped links', async () => {
  let r = await admin.post('/projects', { name: 'Billing', identifier: 'BILL', manager_id: 1 });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const pid = r.data.id;
  let pos = (await admin.get(`/projects/${pid}`)).data.positions;
  assert.equal(pos.PM.status, 'active');
  assert.equal(pos.AM.status, 'unmapped');
  assert.equal(pos.BA.status, 'unmapped');
  assert.equal(pos.DT.status, 'unmapped');
  // single positions refuse two people; DT accepts many
  assert.equal((await admin.put(`/projects/${pid}/positions/AM`, { user_ids: [1, ids.dev] })).status, 400);
  r = await admin.put(`/projects/${pid}/positions/DT`, { user_ids: [ids.dev, 1] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.DT.active.length, 2);
  // mapping makes the person a project member, so the developer can now see it
  assert.ok((await dev.get('/projects')).data.some(p => p.id === pid));
  // developers cannot change key people
  assert.equal((await dev.put(`/projects/${pid}/positions/BA`, { user_ids: [ids.dev] })).status, 403);
  // map then unmap the BA -> broken
  await admin.put(`/projects/${pid}/positions/BA`, { user_ids: [ids.dev] });
  r = await admin.put(`/projects/${pid}/positions/BA`, { user_ids: [] });
  assert.equal(r.data.BA.status, 'broken');
  assert.equal(r.data.BA.removed[0].name, 'Dev One');
  // removing someone from the project breaks their links; DT stays active through the other person
  const members = (await admin.get(`/projects/${pid}/members`)).data;
  const devMember = members.find(m => m.user_id === ids.dev);
  await admin.del(`/projects/${pid}/members/${devMember.id}`);
  pos = (await admin.get(`/projects/${pid}`)).data.positions;
  assert.equal(pos.DT.status, 'active');
  assert.equal(pos.DT.active.length, 1);
  assert.equal(pos.DT.removed[0].reason, 'Removed from project');
  // PM follows the project manager field
  await admin.patch(`/projects/${pid}`, { manager_id: '' });
  pos = (await admin.get(`/projects/${pid}`)).data.positions;
  assert.equal(pos.PM.status, 'broken');
  // list and portfolio include positions
  const list = (await admin.get('/projects')).data.find(p => p.id === pid);
  assert.equal(list.positions.PM.status, 'broken');
  const port = (await admin.get('/reports/portfolio')).data;
  assert.ok(port.totals.team_gaps >= 1);
});

test('short key is generated from the project name when not given', async () => {
  let r = await admin.post('/projects', { name: 'Customer Portal' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.identifier, 'CP');
  r = await admin.post('/projects', { name: 'Customer Portal' });
  assert.equal(r.data.identifier, 'CP2');
  r = await admin.post('/projects', { name: 'Inventory' });
  assert.equal(r.data.identifier, 'INVENT');
  r = await admin.post('/projects', { name: '3D Viewer' });
  assert.match(r.data.identifier, /^[A-Z][A-Z0-9]{1,9}$/);
  r = await admin.post('/projects', { name: 'X' });
  assert.match(r.data.identifier, /^[A-Z][A-Z0-9]{1,9}$/);
});

test('kanban board: columns, date range, employee and project filters', async () => {
  const meta = (await admin.get('/meta')).data;
  const byName = (n) => meta.statuses.find(s => s.name === n);
  assert.ok(byName('Picked') && byName('Testing'), 'new statuses exist');
  assert.equal(byName('Picked').board_column, 'design');
  assert.equal(byName('Testing').board_column, 'testing');
  assert.equal(byName('Close').board_column, 'closed');
  const p = (await admin.post('/projects', { name: 'Board Test', identifier: 'BRD' })).data;
  await admin.post(`/projects/${p.id}/members`, { user_id: ids.dev, role_id: ids.devRole });
  const mk = (b) => admin.post('/work-packages', { project_id: p.id, ...b }).then(r => r.data);
  const inWeek = await mk({ subject: 'In week', start_date: '2026-09-07', due_date: '2026-09-09', assignee_id: ids.dev, status_id: byName('Picked').id });
  const nextWeek = await mk({ subject: 'Next week', start_date: '2026-09-15', due_date: '2026-09-16' });
  const spanning = await mk({ subject: 'Spans the week', start_date: '2026-08-01', due_date: '2026-10-30' });
  const undated = await mk({ subject: 'No dates' });
  assert.ok(undated.start_date, 'new tasks start the day they are created');
  await admin.patch(`/work-packages/${undated.id}`, { start_date: null, due_date: null });
  const q = `/board?from=2026-09-07&to=2026-09-11&project_id=${p.id}`;
  let r = await admin.get(q);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.columns.map(c => c.name), ['New', 'Picked', 'In-Progress', 'Testing', 'Close', 'Reject']);
  assert.ok(r.data.columns[5].statuses.some(st => st.name === 'Reject'), 'Rejected status in the Rejected column');
  const ids2 = r.data.rows.map(x => x.id);
  assert.ok(ids2.includes(inWeek.id) && ids2.includes(spanning.id) && ids2.includes(undated.id));
  assert.ok(!ids2.includes(nextWeek.id));
  assert.equal(r.data.rows.find(x => x.id === inWeek.id).board_column, 'design');
  r = await admin.get(q + '&undated=0');
  assert.ok(!r.data.rows.some(x => x.id === undated.id));
  r = await admin.get(q + `&assignee_id=${ids.dev}`);
  assert.deepEqual(r.data.rows.map(x => x.id), [inWeek.id]);
  r = await dev.get(q + '&assignee_id=me');
  assert.equal(r.data.rows[0].can_edit, true);
  assert.equal((await admin.get('/board?from=2026-10-23&to=2026-10-19')).status, 400);
  assert.equal((await admin.get('/board')).status, 400);
});

test('task links, attachment limits and assigning a non-member', async () => {
  const p = (await admin.post('/projects', { name: 'Attach Test', identifier: 'ATT' })).data;
  // dev is not a member yet; assigning adds them
  let r = await admin.post('/work-packages', { project_id: p.id, subject: 'With links', assignee_id: ids.dev,
    links: ['figma.com/file/abc', { url: 'https://docs.example.com/spec', title: 'Spec' }] });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const wp = r.data;
  assert.ok((await dev.get('/projects')).data.some(x => x.id === p.id), 'assignee became a member');
  r = await admin.get(`/work-packages/${wp.id}`);
  assert.deepEqual(r.data.links.map(l => l.url), ['https://figma.com/file/abc', 'https://docs.example.com/spec']);
  assert.equal(r.data.links[1].title, 'Spec');
  assert.equal((await admin.post('/work-packages', { project_id: p.id, subject: 'Bad', links: ['javascript:alert(1)'] })).status, 400);
  r = await admin.post(`/work-packages/${wp.id}/links`, { url: 'http://test.local/build' });
  assert.equal(r.status, 201);
  assert.equal((await admin.del(`/links/${r.data.id}`)).status, 200);
  // uploads: only photo/pdf/zip, at most 5
  const up = async (name) => {
    const fd = new FormData();
    fd.append('container_type', 'wp'); fd.append('container_id', String(wp.id));
    fd.append('file', new Blob(['x']), name);
    const res = await fetch(base + '/attachments', { method: 'POST', body: fd, headers: { cookie: admin.cookie(), 'x-csrf-token': admin.jar.pt_csrf } });
    return res.status;
  };
  assert.equal(await up('notes.exe'), 400);
  for (const n of ['a.png', 'b.JPG', 'c.pdf', 'd.zip', 'e.webp']) assert.equal(await up(n), 201, n);
  assert.equal(await up('f.png'), 400);
});

test('project technologies: add, edit, list, permissions', async () => {
  const p = (await admin.post('/projects', { name: 'Tech Test', identifier: 'TECH' })).data;
  const cat = (await admin.get('/tech/catalog')).data;
  assert.ok(cat.catalog.some(c => c.name === 'React' && c.source === 'npm'));
  let r = await admin.post(`/projects/${p.id}/technologies`, { name: 'Internal SDK', category: 'Backend', version_used: '2.1', source: 'none', notes: 'Our own library' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const id = r.data.id;
  assert.equal((await admin.post(`/projects/${p.id}/technologies`, { name: 'internal sdk' })).status, 400, 'duplicates refused');
  assert.equal((await admin.post(`/projects/${p.id}/technologies`, { name: 'X', source: 'bogus' })).status, 400);
  r = await admin.patch(`/technologies/${id}`, { version_used: '2.2' });
  assert.equal(r.status, 200);
  r = await admin.get(`/projects/${p.id}/technologies`);
  assert.equal(r.data.rows.length, 1);
  assert.equal(r.data.rows[0].version_used, '2.2');
  assert.equal(r.data.rows[0].assessment.status, 'unknown');
  assert.equal(r.data.can_edit, true);
  // a developer who is not a project editor cannot change the list
  await admin.post(`/projects/${p.id}/members`, { user_id: ids.dev, role_id: ids.devRole });
  assert.equal((await dev.post(`/projects/${p.id}/technologies`, { name: 'Y' })).status, 403);
  assert.equal((await dev.get(`/projects/${p.id}/technologies`)).data.can_edit, false);
  // ...but can update the version used (Developer role has tech.version), and nothing else
  assert.equal((await dev.get(`/projects/${p.id}/technologies`)).data.can_version, true);
  r = await dev.patch(`/technologies/${id}`, { version_used: '2.3' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await dev.patch(`/technologies/${id}`, { version_used: '2.4', name: 'Renamed' })).status, 403);
  assert.equal((await dev.patch(`/technologies/${id}`, { notes: 'x' })).status, 403);
  assert.equal((await dev.del(`/technologies/${id}`)).status, 403);
  const row = (await admin.get(`/projects/${p.id}/technologies`)).data.rows[0];
  assert.equal(row.version_used, '2.3');
  assert.equal(row.version_updated_by_name, 'Dev One');
  assert.ok(row.version_updated_at);
  // someone outside the project cannot
  assert.ok([401, 403].includes((await outsider.patch(`/technologies/${id}`, { version_used: '9' })).status));
  // rename: allowed for managers, refused when the name is taken
  const other = (await admin.post(`/projects/${p.id}/technologies`, { name: 'Other Lib' })).data.id;
  assert.equal((await admin.patch(`/technologies/${other}`, { name: 'INTERNAL sdk' })).status, 400);
  assert.equal((await admin.patch(`/technologies/${other}`, { name: 'Renamed Lib' })).status, 200);
  r = await admin.get('/technologies');
  assert.ok(r.data.rows.some(t => t.name === 'Internal SDK' && t.project_identifier === 'TECH' && t.can_manage === true));
  assert.ok(r.data.rows.some(t => t.name === 'Renamed Lib'));
  assert.equal((await dev.get('/technologies')).data.rows.find(t => t.id === id).can_manage, false);
  assert.equal((await admin.del(`/technologies/${other}`)).status, 200);
  assert.equal((await admin.del(`/technologies/${id}`)).status, 200);
});

test('stages: designer, developer and tester get the task as it moves', async () => {
  const meta = (await admin.get('/meta')).data;
  const st = (n) => meta.statuses.find(s => s.name === n).id;
  const tester = client();
  const t = (await admin.post('/admin/users', { name: 'Tess Tester', email: 'tess@office.local', password: 'password1', role_ids: [ids.employee].filter(Boolean) })).data;
  await tester.post('/auth/login', { email: 'tess@office.local', password: 'password1' });
  const p = (await admin.post('/projects', { name: 'Stage Test', identifier: 'STG' })).data;
  await admin.post(`/projects/${p.id}/members`, { user_id: ids.dev, role_id: ids.devRole });
  // starts in design with no assignee: goes to the designer (admin here)
  let r = await admin.post('/work-packages', { project_id: p.id, subject: 'Login screen', status_id: st('Picked'),
    designer_id: (await admin.get('/auth/me')).data.user.id, developer_id: ids.dev, tester_id: t.id });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const wp = r.data;
  assert.equal(wp.assignee_id, wp.designer_id);
  assert.equal(wp.tester_name, 'Tess Tester');
  assert.ok((await tester.get('/projects')).data.some(x => x.id === p.id), 'tester was added to the project');
  // to develop: the developer gets it and is notified
  r = await admin.patch(`/work-packages/${wp.id}`, { status_id: st('In-Progress') });
  assert.equal(r.data.assignee_id, ids.dev);
  // the developer (edit own only) moves it to testing: tester gets it
  r = await dev.patch(`/work-packages/${wp.id}`, { status_id: st('Testing') });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.assignee_id, t.id);
  const n = (await tester.get('/notifications?unread=1')).data;
  assert.ok(n.some(x => x.wp_id === wp.id && /Testing/.test(x.message)), JSON.stringify(n));
  // an explicit assignee in the same change wins
  r = await admin.patch(`/work-packages/${wp.id}`, { status_id: st('In-Progress'), assignee_id: null });
  assert.equal(r.data.assignee_id, null);
  // changing the person of the current stage hands it over when it was unassigned
  r = await admin.patch(`/work-packages/${wp.id}`, { developer_id: t.id });
  assert.equal(r.data.assignee_id, t.id);
  // a developer cannot name someone else as tester
  assert.equal((await dev.patch(`/work-packages/${wp.id}`, { tester_id: ids.out })).status, 403);
  // stage history and filters
  const d = (await admin.get(`/work-packages/${wp.id}`)).data;
  assert.deepEqual(d.stages.map(s => s.stage), ['design', 'develop', 'testing', 'develop']);
  assert.ok(d.stages.slice(0, -1).every(s => s.left_at) && !d.stages.at(-1).left_at);
  r = await admin.get(`/work-packages?project_id=${p.id}&tester_id=${t.id}`);
  assert.deepEqual(r.data.rows.map(x => x.id), [wp.id]);
});

test('backup copies to a folder', async () => {
  const dir = path.join(tmp, 'cloud', 'Project Tracker Backups');
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  assert.equal((await dev.put('/admin/backup-copy', { dir })).status, 403);
  const def = (await admin.get('/admin/backup-copy')).data;
  assert.ok(def.dir.endsWith('Backup copies') && def.dir === def.default_dir, 'defaults to the app folder');
  assert.equal((await admin.put('/admin/backup-copy', { dir: 'not/absolute' })).status, 400);
  let r = await admin.put('/admin/backup-copy', { dir, hours: 4, keep_days: 30 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.last.ok, true, JSON.stringify(r.data.last));
  const copies = fs.readdirSync(path.join(dir, 'database'));
  assert.equal(copies.length, 1);
  const zlib = await import('node:zlib');
  const head = zlib.gunzipSync(fs.readFileSync(path.join(dir, 'database', copies[0]))).subarray(0, 15).toString();
  assert.equal(head, 'SQLite format 3');
  assert.ok(fs.existsSync(path.join(dir, 'HOW TO RESTORE.txt')));
});

test('project board: brief, customer roles and documents', async () => {
  const p = (await admin.post('/projects', { name: 'Board Info', identifier: 'PBI' })).data;
  await admin.post(`/projects/${p.id}/members`, { user_id: ids.dev, role_id: ids.devRole });
  let r = await admin.get(`/projects/${p.id}/board-info`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.documents.map(d => d.key), ['01', '02', '03', '04', '05', '06', '07']);
  assert.equal(r.data.documents[1].name, 'Business Requirements');
  assert.equal(r.data.can.brief, true);
  // save brief, customer and roles
  r = await admin.put(`/projects/${p.id}/board-info`, { description: 'A portal.', customer_name: 'Acme Ltd',
    customer_roles: [{ name: 'Admin', description: 'Runs it' }, { name: 'Agent' }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await admin.put(`/projects/${p.id}/board-info`, { customer_roles: [{ name: 'A' }, { name: 'a' }] })).status, 400);
  r = await admin.get(`/projects/${p.id}/board-info`);
  assert.equal(r.data.project.customer_name, 'Acme Ltd');
  assert.equal(r.data.project.description, 'A portal.');
  assert.deepEqual(r.data.customer_roles.map(x => x.name), ['Admin', 'Agent']);
  assert.ok(r.data.members.some(m => m.user_id === ids.dev));
  // upload two versions of document 02
  const slotIds = Object.fromEntries(r.data.documents.map(d => [d.key, d.id]));
  const up = async (who, slot, name, body = 'x') => {
    const fd = new FormData(); fd.append('file', new Blob([body]), name);
    return (await fetch(`${base}/projects/${p.id}/documents/${slotIds[slot] ?? 99999}`, { method: 'POST', body: fd, headers: { cookie: who.cookie(), 'x-csrf-token': who.jar.pt_csrf } })).status;
  };
  assert.equal(await up(admin, '02', 'brd-v1.docx'), 201);
  assert.equal(await up(admin, '02', 'brd-v2.docx', 'second'), 201);
  assert.equal(await up(admin, '09', 'x.pdf'), 404);
  // a developer can see and download but not upload or edit
  assert.equal(await up(dev, '01', 'x.pdf'), 403);
  assert.equal((await dev.put(`/projects/${p.id}/board-info`, { customer_name: 'X' })).status, 403);
  r = await dev.get(`/projects/${p.id}/board-info`);
  assert.equal(r.data.can.documents, false);
  const d2 = r.data.documents[1];
  assert.equal(d2.latest.filename, 'brd-v2.docx');
  assert.equal(d2.versions.length, 2);
  const file = await fetch(`${base}/attachments/${d2.latest.id}/download`, { headers: { cookie: dev.cookie() } });
  assert.equal(await file.text(), 'second');
  // go live, customer status, links, environments, personas, delivery figures
  r = await admin.put(`/projects/${p.id}/board-info`, { board: { live_version: '2.1', customer_demo: 'Scheduled', customer_approval: 'Pending',
    hosting: { staging: 'https://staging.example.com', production: '' }, environments: ['production', 'localhost', 'bogus'],
    customer_details: { contact_person: 'Ravi', email: 'ravi@example.com' } },
    customer_roles: [{ name: 'Store manager', pain_points: 'Too many calls', challenges: 'Slow network', touch_points: 'Email' }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await admin.put(`/projects/${p.id}/board-info`, { board: { customer_demo: 'Maybe' } })).status, 400);
  assert.equal((await admin.put(`/projects/${p.id}/board-info`, { board: { repository: { staging: 'javascript:alert(1)' } } })).status, 400);
  await admin.post('/work-packages', { project_id: p.id, subject: 'One' });
  r = await admin.get(`/projects/${p.id}/board-info`);
  const bd = r.data.board;
  assert.equal(bd.live_version, '2.1'); assert.equal(bd.live_phase, null);
  assert.equal(bd.customer_demo, 'Scheduled'); assert.equal(bd.customer_approval, 'Pending');
  assert.deepEqual(bd.environments, ['localhost', 'production']);
  assert.equal(bd.hosting.staging, 'https://staging.example.com');
  assert.equal(bd.customer_details.contact_person, 'Ravi');
  assert.equal(r.data.customer_roles[0].pain_points, 'Too many calls');
  assert.equal(r.data.delivery.tasks, 1);
  assert.ok(Array.isArray(r.data.delivery.testing_status_ids) && r.data.delivery.testing_status_ids.length > 0);
  assert.equal((await dev.put(`/projects/${p.id}/board-info`, { board: { customer_demo: 'Yes' } })).status, 403);
  // approvals: module with first and second approver
  const me = (await admin.get('/auth/me')).data.user.id;
  r = await admin.post(`/projects/${p.id}/approvals`, { module: 'Orders', first_approver_id: me, second_approver_id: ids.dev });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const apId = r.data.id;
  assert.equal((await admin.post(`/projects/${p.id}/approvals`, { module: 'orders' })).status, 400, 'duplicate module');
  assert.equal((await admin.post(`/projects/${p.id}/approvals`, { module: 'Same', first_approver_id: me, second_approver_id: me })).status, 400);
  assert.equal((await admin.post(`/projects/${p.id}/approvals`, { module: '' })).status, 400);
  assert.equal((await dev.post(`/projects/${p.id}/approvals`, { module: 'X' })).status, 403);
  assert.ok((await dev.get('/notifications?unread=1')).data.some(n => /second approver for "Orders"/.test(n.message)));
  assert.equal((await admin.patch(`/approvals/${apId}`, { module: 'Order management', second_approver_id: null })).status, 200);
  r = await admin.get(`/projects/${p.id}/board-info`);
  assert.equal(r.data.approvals[0].module, 'Order management');
  assert.equal(r.data.approvals[0].first_approver_id, me);
  assert.equal(r.data.approvals[0].second_approver_id, null);
  // Done: the approver themselves or a project lead; changing the approver resets it
  await admin.patch(`/approvals/${apId}`, { second_approver_id: ids.dev });
  assert.equal((await dev.post(`/approvals/${apId}/done`, { which: 'first' })).status, 403, 'dev is not the first approver');
  assert.equal((await admin.post(`/approvals/${apId}/done`, { which: 'first' })).status, 200);
  assert.ok((await dev.get('/notifications?unread=1')).data.some(n => /waits for you/.test(n.message)));
  assert.equal((await dev.post(`/approvals/${apId}/done`, { which: 'second' })).status, 200);
  let ap = (await admin.get(`/projects/${p.id}/board-info`)).data.approvals[0];
  assert.ok(ap.first_done_at && ap.second_done_at);
  assert.equal(ap.second_done_by_name, 'Dev One');
  assert.equal((await dev.post(`/approvals/${apId}/done`, { which: 'second', done: false })).status, 200);
  await admin.patch(`/approvals/${apId}`, { first_approver_id: ids.dev, second_approver_id: me });
  ap = (await admin.get(`/projects/${p.id}/board-info`)).data.approvals[0];
  assert.equal(ap.first_done_at, null, 'new approver starts not done');
  assert.equal((await dev.del(`/approvals/${apId}`)).status, 403);
  assert.equal((await admin.del(`/approvals/${apId}`)).status, 200);
  // sections: approvals added without a section went into "Approvals"; new sections come first
  r = await admin.get(`/projects/${p.id}/board-info`);
  assert.deepEqual(r.data.approval_sections.map(x => x.name), ['Approvals']);
  const sec = (await admin.post(`/projects/${p.id}/approval-sections`, { name: 'UAT sign-off' })).data.id;
  assert.equal((await admin.post(`/projects/${p.id}/approval-sections`, { name: 'uat sign-off' })).status, 400);
  assert.equal((await dev.post(`/projects/${p.id}/approval-sections`, { name: 'X' })).status, 403);
  assert.equal((await admin.post(`/projects/${p.id}/approvals`, { module: 'Orders', section_id: sec, first_approver_id: me })).status, 201, 'same module allowed in another section');
  assert.equal((await admin.post(`/projects/${p.id}/approvals`, { module: 'Orders', section_id: sec })).status, 400);
  r = await admin.get(`/projects/${p.id}/board-info`);
  assert.equal(r.data.approval_sections[0].name, 'UAT sign-off');
  assert.equal(r.data.approvals.filter(x => x.section_id === sec).length, 1);
  assert.equal((await admin.patch(`/approval-sections/${sec}`, { name: 'UAT sign-off v2' })).status, 200);
  r = await admin.del(`/approval-sections/${sec}`);
  assert.equal(r.data.approvals_removed, 1);
  // upload limit from Administration applies straight away
  assert.equal((await admin.patch('/admin/settings', { max_upload_mb: 0 })).status, 400);
  assert.equal((await admin.patch('/admin/settings', { max_upload_mb: 1 })).status, 200);
  assert.equal((await admin.get('/meta')).data.maxUploadMb, 1);
  assert.equal(await up(admin, '07', 'big.zip', 'x'.repeat(1.5 * 1024 * 1024)), 400);
  assert.equal(await up(admin, '07', 'small.zip', 'x'.repeat(1000)), 201);
  await admin.patch('/admin/settings', { max_upload_mb: 25 });
  // the document list can be renamed, added to and trimmed
  assert.equal((await admin.post(`/projects/${p.id}/document-slots`, { name: 'Test Cases', detail: 'Regression' })).status, 201);
  assert.equal((await admin.post(`/projects/${p.id}/document-slots`, { name: 'test cases' })).status, 400);
  assert.equal((await dev.post(`/projects/${p.id}/document-slots`, { name: 'X' })).status, 403);
  assert.equal((await admin.patch(`/document-slots/${slotIds['01']}`, { name: 'Product Vision' })).status, 200);
  r = await admin.del(`/document-slots/${slotIds['02']}`);
  assert.equal(r.data.files_removed, 2);
  r = await admin.get(`/projects/${p.id}/board-info`);
  assert.deepEqual(r.data.documents.map(d => `${d.key} ${d.name}`).slice(0, 2), ['01 Product Vision', '02 Personas & Journeys']);
  assert.equal(r.data.documents.at(-1).name, 'Test Cases');
  assert.equal(r.data.documents.at(-1).key, '07');
  assert.equal(r.data.documents.find(d => d.name === 'Design System').latest.filename, 'small.zip');
  // release notes: document name + version, with files
  r = await admin.post(`/projects/${p.id}/release-notes`, { name: 'Release notes', version: '1.4.0' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const rn = r.data.id;
  assert.equal((await admin.post(`/projects/${p.id}/release-notes`, { name: 'release notes', version: '1.4.0' })).status, 400);
  assert.equal((await admin.post(`/projects/${p.id}/release-notes`, { name: 'No version' })).status, 400);
  assert.equal((await dev.post(`/projects/${p.id}/release-notes`, { name: 'X', version: '1' })).status, 403);
  const upNote = async (who, body, name) => {
    const fd = new FormData(); fd.append('file', new Blob([body]), name);
    return fetch(`${base}/release-notes/${rn}/files`, { method: 'POST', body: fd, headers: { cookie: who.cookie(), 'x-csrf-token': who.jar.pt_csrf } });
  };
  assert.equal((await upNote(admin, 'notes v1', 'rn-1.4.0.pdf')).status, 201);
  assert.equal((await upNote(admin, 'changelog', 'changelog.txt')).status, 201);
  assert.equal((await upNote(dev, 'x', 'x.txt')).status, 403);
  r = await dev.get(`/projects/${p.id}/board-info`);
  const note = r.data.release_notes[0];
  assert.equal(note.version, '1.4.0');
  assert.deepEqual(note.files.map(f => f.filename).sort(), ['changelog.txt', 'rn-1.4.0.pdf']);
  assert.ok(r.data.documents.every(d => d.versions.every(v => !v.doc_slot.startsWith('rn:'))), 'release note files stay out of documents');
  assert.equal((await admin.del(`/release-notes/${rn}/files/${note.files[0].id}`)).status, 200);
  assert.equal((await admin.patch(`/release-notes/${rn}`, { version: '1.4.1' })).status, 200);
  r = await admin.del(`/release-notes/${rn}`);
  assert.equal(r.data.files_removed, 1);
  assert.equal((await admin.get(`/projects/${p.id}/board-info`)).data.release_notes.length, 0);
});

test('hours: estimate on tasks, logged time on board, project board and task report', async () => {
  const p = (await admin.post('/projects', { name: 'Hours Test', identifier: 'HRS' })).data;
  const wp = (await admin.post('/work-packages', { project_id: p.id, subject: 'Build login', estimated_hours: 8 })).data;
  const today = new Date().toISOString().slice(0, 10);
  assert.equal((await admin.post('/time-entries', { wp_id: wp.id, hours: 3, spent_on: today })).status, 201);
  assert.equal((await admin.post('/time-entries', { wp_id: wp.id, hours: 2, spent_on: '2020-01-06' })).status, 201);
  // board: totals and hours in the range
  // (a task made on a weekend starts on the next working day, so the range covers the coming week)
  const weekOn = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
  let r = await admin.get(`/board?from=${today}&to=${weekOn}&project_id=${p.id}`);
  const row = r.data.rows.find(x => x.id === wp.id);
  assert.equal(row.estimated_hours, 8); assert.equal(row.spent_hours, 5); assert.equal(row.range_hours, 3); assert.equal(row.can_log, true);
  // project board figures
  r = await admin.get(`/projects/${p.id}/board-info`);
  assert.equal(r.data.hours.estimated, 8); assert.equal(r.data.hours.logged, 5); assert.equal(r.data.hours.logged_on_tasks, 5);
  assert.equal(r.data.hours.over_estimate, 0);
  await admin.post('/time-entries', { wp_id: wp.id, hours: 4, spent_on: today });
  assert.equal((await admin.get(`/projects/${p.id}/board-info`)).data.hours.over_estimate, 1);
  // task report with a period
  r = await admin.get(`/time-entries/tasks?project_id=${p.id}&from=2020-01-01&to=2020-01-31`);
  assert.equal(r.data.rows.length, 1);
  assert.equal(r.data.rows[0].logged, 9); assert.equal(r.data.rows[0].period, 2);
  assert.deepEqual(r.data.totals, { estimated: 8, logged: 9, period: 2 });
});

test('teams: member order and current / proposed roles', async () => {
  const me = (await admin.get('/auth/me')).data.user.id;
  const t = (await admin.post('/teams', { name: 'Order Team', member_ids: [me, ids.dev, ids.out] })).data.id;
  const list = async () => (await admin.get('/teams')).data.find(x => x.id === t).members;
  assert.deepEqual((await list()).map(m => m.id), [me, ids.dev, ids.out], 'added order kept');
  assert.equal((await admin.put(`/teams/${t}/order`, { user_ids: [ids.out, me, ids.dev] })).status, 200);
  assert.deepEqual((await list()).map(m => m.id), [ids.out, me, ids.dev]);
  assert.equal((await admin.put(`/teams/${t}/order`, { user_ids: [99999] })).status, 400, 'only this team');
  assert.equal((await dev.put(`/teams/${t}/order`, { user_ids: [me] })).status, 403);
  // roles
  assert.deepEqual((await admin.get('/team-roles')).data.slice(0, 11), ['Product Master', 'Product Manager', 'Project Manager', 'Business Analyst', 'Client Facing', 'Backend Developer', 'Frontend Developer', 'DevOps', 'System Admin', 'Functional Testing', 'UAT']);
  assert.equal((await admin.patch(`/teams/${t}/members/${ids.dev}`, { current_roles: ['DevOps', 'Backend Developer'], proposed_roles: ['Product Master'] })).status, 200);
  assert.equal((await admin.patch(`/teams/${t}/members/${ids.dev}`, { current_roles: ['Astronaut'] })).status, 400);
  let m = (await list()).find(x => x.id === ids.dev);
  assert.deepEqual(m.current_roles, ['Backend Developer', 'DevOps']);
  assert.deepEqual(m.proposed_roles, ['Product Master']);
  // editing the team (members list) keeps order and roles of people who stay
  assert.equal((await admin.patch(`/teams/${t}`, { member_ids: [me, ids.dev] })).status, 200);
  const after = await list();
  assert.deepEqual(after.map(x => x.id), [me, ids.dev]);
  assert.deepEqual(after.find(x => x.id === ids.dev).current_roles, ['Backend Developer', 'DevOps']);
  // the current role is the person's own role: it shows in Administration and needs user management to change
  const u = (await admin.get('/admin/users')).data.find(x => x.id === ids.dev);
  assert.deepEqual(u.role_names, ['Backend Developer', 'DevOps']);
  assert.ok((await admin.get('/team-roles')).data.includes('Client (view only)'));
});

test('one role list: own roles apply everywhere (every project, member or not); only admins give admin roles', async () => {
  const roles = (await admin.get('/admin/roles')).data;
  assert.ok(roles.every(r => r.scope === 'project'), 'only the one list is shown');
  const cat = (await admin.get('/admin/permissions')).data;
  const helper = (await admin.post('/admin/roles', { name: 'Reports helper', permissions: ['reports.view', 'wp.view', 'project.view', 'tickets.view'] })).data.id;
  const saved = (await admin.get('/admin/roles')).data.find(r => r.id === helper);
  assert.deepEqual([...saved.permissions].sort(), ['project.view', 'reports.view', 'tickets.view', 'wp.view'], 'any permission can be in a role');
  assert.ok(cat.global.some(p => p.key === 'admin.users'));
  const u = (await admin.post('/admin/users', { name: 'Rita Reports', email: 'rita@office.local', password: 'password1', role_ids: [helper] })).data.id;
  const c = client(); await c.post('/auth/login', { email: 'rita@office.local', password: 'password1' });
  const me = (await c.get('/auth/me')).data;
  assert.ok(me.permissions.includes('reports.view') && me.permissions.includes('tickets.view'));
  assert.ok(me.permissions.includes('wp.view') && me.canSeeTasks, 'own roles apply in every project, member or not');
  assert.deepEqual(me.user.roles, ['Reports helper']);
  assert.equal((await c.get(`/projects/${ids.project}`)).status, 200, 'not a member, still sees the project');
  // a role with Administration permissions can only be given by an administrator
  const adminish = (await admin.post('/admin/roles', { name: 'People admin', permissions: ['admin.users'] })).data.id;
  await admin.patch(`/admin/users/${u}`, { role_ids: [helper, adminish] });
  const other = (await admin.post('/admin/users', { name: 'Nina New', email: 'nina@office.local', password: 'password1' })).data.id;
  assert.equal((await c.patch(`/admin/users/${other}`, { role_ids: [adminish] })).status, 403);
  assert.equal((await c.patch(`/admin/users/${other}`, { role_ids: [helper] })).status, 200);
  // adding a member with "own role" uses the person's first role
  const p = (await admin.post('/projects', { name: 'Own Role', identifier: 'OWNR' })).data.id;
  assert.equal((await admin.post(`/projects/${p}/members`, { user_id: other, role_id: 'own' })).status, 201);
  assert.equal((await admin.get(`/projects/${p}/members`)).data.find(m => m.user_id === other).role_id, helper);
});

test('occupancy per project member, totals on teams and a person\'s projects with PM / AM', async () => {
  const me = (await admin.get('/auth/me')).data.user.id;
  const a = (await admin.post('/projects', { name: 'Occ A', identifier: 'OCA', manager_id: me })).data;
  const b = (await admin.post('/projects', { name: 'Occ B', identifier: 'OCB' })).data;
  assert.equal((await admin.post(`/projects/${a.id}/members`, { user_id: ids.dev, role_id: ids.devRole, occupancy: 60 })).status, 201);
  assert.equal((await admin.post(`/projects/${b.id}/members`, { user_id: ids.dev, role_id: ids.devRole, occupancy: 150 })).status, 400);
  assert.equal((await admin.post(`/projects/${b.id}/members`, { user_id: ids.dev, role_id: ids.devRole })).status, 201);
  const mb = (await admin.get(`/projects/${b.id}/members`)).data.find(m => m.user_id === ids.dev);
  assert.equal(mb.occupancy, null);
  assert.equal((await admin.patch(`/projects/${b.id}/members/${mb.id}`, { occupancy: 50 })).status, 200);
  assert.equal((await dev.patch(`/projects/${b.id}/members/${mb.id}`, { occupancy: 10 })).status, 403);
  // Project Board shows it
  const info = (await admin.get(`/projects/${b.id}/board-info`)).data;
  assert.equal(info.members.find(m => m.user_id === ids.dev).occupancy, 50);
  assert.equal(info.can.members, true);
  // Teams page: total across projects, project count
  const t = (await admin.post('/teams', { name: 'Occ Team', member_ids: [ids.dev] })).data.id;
  const m = (await admin.get('/teams')).data.find(x => x.id === t).members[0];
  assert.ok(m.project_count >= 2);
  assert.ok(m.occupancy >= 110, `total occupancy ${m.occupancy}`);
  // the person's projects with PM and AM (names and emails)
  await admin.put(`/projects/${a.id}/positions/AM`, { user_ids: [ids.dev] }).catch(() => {});
  const r = await admin.get(`/users/${ids.dev}/projects`);
  const pa = r.data.projects.find(x => x.id === a.id);
  assert.equal(pa.occupancy, 60);
  assert.equal(pa.pm[0].id, me);
  assert.ok(pa.pm[0].email.includes('@'));
  assert.ok(Array.isArray(pa.am));
});


test('sprints: plan from upcoming tasks, anyone moves tasks of running sprints, ended ones locked', async () => {
  const today = new Date(); const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const plus = (n) => { const d = new Date(today); d.setDate(d.getDate() + n); return iso(d); };
  // a task dev owns (dev can edit own tasks)
  const t1 = (await dev.post('/work-packages', { project_id: ids.project, subject: 'Sprint task one' })).data;
  const t2 = (await dev.post('/work-packages', { project_id: ids.project, subject: 'Sprint task two' })).data;
  assert.ok(t1.id && t2.id);
  // both are upcoming (no sprint)
  let up = (await dev.get('/work-packages?sprint_id=none&status=open&limit=2000')).data.rows.map(r => r.id);
  assert.ok(up.includes(t1.id) && up.includes(t2.id));
  // bad dates
  assert.equal((await dev.post('/sprints', { project_id: ids.project, start_date: plus(5), end_date: plus(2) })).status, 400);
  assert.equal((await dev.post('/sprints', { start_date: plus(1), end_date: plus(2) })).status, 400); // no project
  const ver = (await admin.post(`/projects/${ids.project}/versions`, { name: 'Release S1' })).data;
  assert.ok(ver.id, JSON.stringify(ver));
  // a planned sprint created by dev with a picked task
  let r = await dev.post('/sprints', { project_id: ids.project, version_id: ver.id, name: 'Next', start_date: plus(3), end_date: plus(10), task_ids: [t1.id] });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const planned = r.data;
  assert.equal(planned.state, 'planned'); assert.equal(planned.total, 1); assert.equal(planned.version_name, 'Release S1');
  // a task in the sprint goes into the sprint's version
  assert.equal((await dev.get(`/work-packages/${t1.id}`)).data.version_id, ver.id);
  // a task of another project cannot go into it
  const other = (await admin.post('/projects', { name: 'Sprint Other', identifier: 'SPO' })).data;
  const ot = (await admin.post('/work-packages', { project_id: other.id, subject: 'Other project task' })).data;
  assert.equal((await admin.patch(`/work-packages/${ot.id}`, { sprint_id: planned.id })).status, 400);
  // tasks by sprint state
  assert.ok((await dev.get('/work-packages?sprint_state=planned&status=all')).data.rows.some(x => x.id === t1.id));
  assert.ok(!(await dev.get('/work-packages?sprint_state=current&status=all')).data.rows.some(x => x.id === t1.id));
  assert.equal((await dev.get(`/sprints?project_id=${other.id}`)).data.sprints.length, 0);
  // a sprint can cover several projects; a version needs a single project
  assert.equal((await admin.post('/sprints', { project_ids: [ids.project, other.id], version_id: ver.id, start_date: plus(30), end_date: plus(35) })).status, 400);
  const multi = (await admin.post('/sprints', { project_ids: [ids.project, other.id], name: 'Both', start_date: plus(30), end_date: plus(35) })).data;
  assert.equal(multi.projects.length, 2, JSON.stringify(multi));
  assert.equal((await admin.patch(`/work-packages/${ot.id}`, { sprint_id: multi.id })).status, 200);
  assert.ok((await admin.get(`/sprints?project_id=${other.id}`)).data.sprints.some(x => x.id === multi.id));
  assert.ok((await admin.get(`/sprints?project_id=${other.id},${ids.project}`)).data.sprints.some(x => x.id === planned.id));
  // tasks of both projects through the multi-project filter
  const both = (await admin.get(`/work-packages?project_id=${ids.project},${other.id}&sprint_id=${multi.id}&status=all`)).data.rows.map(x => x.id);
  assert.deepEqual(both, [ot.id]);
  // taking a project off the sprint sends its tasks back to "Not in a sprint"
  assert.equal((await admin.patch(`/sprints/${multi.id}`, { project_ids: [ids.project] })).status, 200);
  assert.equal((await admin.get(`/work-packages/${ot.id}`)).data.sprint_id, null);
  assert.equal((await admin.del(`/sprints/${multi.id}`)).status, 200);
  up = (await dev.get('/work-packages?sprint_id=none&status=open&limit=2000')).data.rows.map(x => x.id);
  assert.ok(!up.includes(t1.id));
  // dev may move tasks into / out of a planned sprint
  assert.equal((await dev.patch(`/work-packages/${t2.id}`, { sprint_id: planned.id })).status, 200);
  assert.equal((await dev.patch(`/work-packages/${t2.id}`, { sprint_id: null })).status, 200);
  // a sprint started now; dev picks t2 while creating it (allowed), then it is locked for dev
  r = await dev.post('/sprints', { project_id: ids.project, start_now: true, end_date: plus(7), task_ids: [t2.id] });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const cur = r.data;
  assert.equal(cur.state, 'current'); assert.match(cur.name, /^Sprint \d+$/);
  // anyone who can see the task may move it into or out of a running sprint
  assert.equal((await dev.patch(`/work-packages/${t2.id}`, { sprint_id: null })).status, 200);
  assert.equal((await dev.patch(`/work-packages/${t2.id}`, { sprint_id: cur.id })).status, 200);
  // board shows the sprint's tasks without a date range
  const board = (await dev.get(`/board?sprint_id=${cur.id}`)).data;
  assert.deepEqual(board.rows.map(x => x.id), [t2.id]);
  const list = (await dev.get(`/sprints?project_id=${ids.project}`)).data;
  assert.equal(list.current_id, cur.id);
  assert.deepEqual(list.sprints.map(x => x.id), [cur.id, planned.id]); // by scheduled date
  // the task page knows the sprint's state; the change is in its activity
  const d = (await dev.get(`/work-packages/${t2.id}`)).data;
  assert.equal(d.sprint_state, 'current'); assert.equal(d.sprint_name, cur.name);
  assert.ok(d.journals.some(j => (j.changes || '').includes('sprint_id')));
  // admin can move tasks in and out of a running sprint
  assert.equal((await admin.patch(`/work-packages/${t1.id}`, { sprint_id: cur.id })).status, 200);
  // dev cannot change or delete a started sprint
  assert.equal((await dev.patch(`/sprints/${cur.id}`, { name: 'x' })).status, 403);
  assert.equal((await dev.del(`/sprints/${cur.id}`)).status, 403);
  // export of the sprint's tasks has the Sprint column
  const csv = await dev.get(`/work-packages/export.csv?sprint_id=${cur.id}&status=all`);
  assert.match(csv.data, /Sprint/); assert.match(csv.data, /Sprint task two/);
  // End: unfinished tasks go to the planned sprint
  r = await dev.post(`/sprints/${cur.id}/end`, { move_to: planned.id });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.state, 'ended');
  assert.equal((await dev.get(`/work-packages/${t2.id}`)).data.sprint_id, planned.id);
  // End on a sprint that has not started: it runs today only
  const later = (await dev.post('/sprints', { project_id: ids.project, start_date: plus(20), end_date: plus(25) })).data;
  const one = (await dev.patch(`/sprints/${later.id}`, { end_now: true })).data;
  assert.equal(one.start_date, one.end_date); assert.equal(one.state, 'current');
  assert.equal((await admin.del(`/sprints/${later.id}`)).status, 200);
  // Start now on the planned sprint, then delete by admin: tasks become upcoming again
  assert.equal((await dev.post(`/sprints/${planned.id}/start`)).data.state, 'current');
  assert.equal((await admin.del(`/sprints/${planned.id}`)).status, 200);
  assert.equal((await dev.get(`/work-packages/${t1.id}`)).data.sprint_id, null);
  // someone without a project cannot plan (the outsider may be signed out by now)
  assert.ok([401, 403].includes((await outsider.post('/sprints', { project_id: ids.project, start_now: true, end_now: true })).status));
});

test('bulk upload of tasks: check, then import valid rows (not in any sprint)', async () => {
  const proj = (await admin.get(`/projects/${ids.project}`)).data;
  const rows = [
    { subject: 'Upload one', type: 'Bug', priority: 'P1', module: 'Login', description: 'Fails', solution: 'Fix it', location: 'On Staging', stage: 'In-Progress', requested_by: 'Mehak', estimated_hours: '4h', due_date: '25/12/2026' },
    { subject: '', description: 'A long problem text that becomes the subject because the subject column is empty here', project: proj.identifier },
    { subject: 'Bad row', type: 'Nope', start_date: '31/02/x' },
    { subject: 'Wrong project', project: 'NOPE', stage: 'Done-ish' },
  ];
  // no default project: the first row has no project -> problem
  let r = await admin.post('/work-packages/import', { rows, dry_run: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.rows[0].ok, false);
  r = await admin.post('/work-packages/import', { rows, project_id: ids.project, dry_run: true });
  assert.equal(r.data.valid, 2, JSON.stringify(r.data.rows.map(x => x.errors)));
  assert.equal(r.data.rows[1].subject.length <= 60, true);
  assert.match(r.data.rows[2].errors.join(' '), /type "Nope"/);
  assert.match(r.data.rows[3].errors.join(' '), /project "NOPE"/);
  assert.match(r.data.rows[3].errors.join(' '), /stage "Done-ish"/);
  // import creates the 2 valid rows, skips 2
  r = await admin.post('/work-packages/import', { rows, project_id: ids.project, file_name: 'tasks.xlsx' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.created, 2); assert.equal(r.data.skipped, 2);
  const wp = (await admin.get(`/work-packages/${r.data.items[0].id}`)).data;
  assert.equal(wp.subject, 'Upload one'); assert.equal(wp.type_name, 'Bug'); assert.equal(wp.location, 'staging');
  assert.equal(wp.module, 'Login'); assert.equal(wp.solution, 'Fix it'); assert.equal(wp.estimated_hours, 4);
  assert.equal(wp.board_column, 'develop');
  assert.equal(wp.due_date, '2026-12-25'); assert.equal(wp.sprint_id, null); assert.match(wp.priority_name, /^P1/);
  assert.ok(wp.journals.some(j => /tasks\.xlsx \(row/.test(j.notes || '')));
  // they are listed as not in a sprint
  const up = (await admin.get('/work-packages?sprint_id=none&status=open&limit=2000')).data.rows.map(x => x.id);
  assert.ok(r.data.items.every(x => up.includes(x.id)));
  // too many rows, and someone without projects
  assert.equal((await admin.post('/work-packages/import', { rows: Array(1001).fill({ subject: 'x' }), project_id: ids.project })).status, 400);
  assert.ok([401, 403].includes((await outsider.post('/work-packages/import', { rows: [{ subject: 'x' }], dry_run: true })).status));
});

test('task upload template: an Excel file with dropdown lists that the upload reader can read back', async () => {
  const res = await fetch(`${base}/work-packages/import/template.xlsx`, { headers: { cookie: admin.cookie() } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /spreadsheetml/);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.equal(buf.subarray(0, 2).toString(), 'PK');
  const { readSheet } = await import('read-excel-file/node');
  const rows = await readSheet(buf);
  assert.equal(rows[0][0], 'Subject'); assert.equal(rows[0][7], 'Stage'); assert.equal(rows[0][10], 'Assignee');
  assert.equal(rows[1][0], 'Login page shows error 500'); assert.equal(rows[1][11], 4);
  // the lists sheet and the dropdowns are in the file
  const readAll = (await import('read-excel-file/node')).default;
  const lists = (await readAll(buf)).find(x => x.sheet === 'Lists').data;
  assert.ok(lists[0].includes('Type') && lists[0].includes('Location'));
  assert.ok(lists.some(r => r.includes('On Staging')) && lists.some(r => r.includes('Testing')) && lists.some(r => r.includes('Reject')));
});

test('task board: Requestor filter (requested_by) and the list of requestors', async () => {
  const a = (await admin.post('/work-packages', { project_id: ids.project, subject: 'Req filter A', requested_by: 'Kavya Rao' })).data;
  const b = (await admin.post('/work-packages', { project_id: ids.project, subject: 'Req filter B', requested_by: 'Someone Else' })).data;
  const list = (await admin.get('/work-packages-requesters')).data;
  assert.ok(list.some(x => x.name === 'Kavya Rao'));
  const board = (await admin.get('/board?from=2000-01-01&to=2100-01-01&requested_by=kavya%20rao')).data;
  const idsOn = board.rows.map(x => x.id);
  assert.ok(idsOn.includes(a.id) && !idsOn.includes(b.id));
  const rows = (await admin.get('/work-packages?status=all&requested_by=Kavya Rao')).data.rows.map(x => x.id);
  assert.deepEqual(rows, [a.id]);
});

test('manager overview: totals, stages, sprints, projects and people', async () => {
  const r = await admin.get('/reports/overview');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const d = r.data;
  assert.ok(d.columns.length === 6 && d.totals.projects >= 1);
  assert.ok(typeof d.stages.new === 'number' && typeof d.totals.unpicked === 'number');
  assert.ok(Array.isArray(d.sprints.current) && Array.isArray(d.sprints.planned));
  const p = d.projects.find(x => x.id === ids.project);
  assert.ok(p && p.stages && typeof p.unpicked === 'number');
  assert.ok(Array.isArray(d.people) && Array.isArray(d.teams));
  // the project filter
  const one = (await admin.get(`/reports/overview?project_id=${ids.project}`)).data;
  assert.deepEqual(one.projects.map(x => x.id), [ids.project]);
  // others without the report permission cannot see it
  assert.ok([401, 403].includes((await outsider.get('/reports/overview')).status));
});

test('project modules: list, add, rename (tasks follow), remove; names typed on tasks join the list', async () => {
  const pid = ids.project;
  const w = (await admin.post('/work-packages', { project_id: pid, subject: 'Module test task', module: 'Billing Desk' })).data;
  let r = await admin.get(`/projects/${pid}/modules?full=1`);
  assert.equal(r.status, 200);
  const billing = r.data.modules.find(m => m.module === 'Billing Desk');
  assert.ok(billing && billing.n >= 1 && r.data.can_edit);
  // add, duplicate (any case)
  assert.equal((await admin.post(`/projects/${pid}/modules`, { name: 'Payroll' })).status, 201);
  assert.equal((await admin.post(`/projects/${pid}/modules`, { name: 'payroll' })).status, 409);
  // rename: the task follows, and its activity says so
  r = await admin.patch(`/projects/${pid}/modules/${billing.id}`, { name: 'Billing' });
  assert.equal(r.status, 200);
  const t = (await admin.get(`/work-packages/${w.id}`)).data;
  assert.equal(t.module, 'Billing');
  assert.ok(t.journals.some(j => (j.changes || '').includes('"module"')));
  // rename onto an existing module merges
  const pay = r.data.find(m => m.module === 'Payroll');
  r = await admin.patch(`/projects/${pid}/modules/${pay.id}`, { name: 'billing' });
  assert.equal(r.data.filter(m => m.module.toLowerCase() === 'billing').length, 1);
  // remove: tasks are left without a module
  const bill = r.data.find(m => m.module.toLowerCase() === 'billing');
  r = await admin.del(`/projects/${pid}/modules/${bill.id}`);
  assert.ok(!r.data.some(m => m.module.toLowerCase() === 'billing'));
  assert.equal((await admin.get(`/work-packages/${w.id}`)).data.module, null);
  // others cannot edit; the board info lists the modules
  assert.ok([401, 403].includes((await outsider.post(`/projects/${pid}/modules`, { name: 'X' })).status));
  assert.ok(Array.isArray((await admin.get(`/projects/${pid}/board-info`)).data.delivery.modules));
});

test('task list: module filter', async () => {
  const a = (await admin.post('/work-packages', { project_id: ids.project, subject: 'Mod filter A', module: 'Reports Hub' })).data;
  await admin.post('/work-packages', { project_id: ids.project, subject: 'Mod filter B', module: 'Other Hub' });
  const rows = (await admin.get('/work-packages?status=all&module=reports%20hub')).data.rows.map(x => x.id);
  assert.deepEqual(rows, [a.id]);
});

test('task list: stage filter (Task Board column)', async () => {
  const meta = (await admin.get('/meta')).data;
  const testing = meta.statuses.find(s => s.board_column === 'testing');
  const a = (await admin.post('/work-packages', { project_id: ids.project, subject: 'Stage filter A', status_id: testing.id })).data;
  const rows = (await admin.get('/work-packages?status=all&stage=testing&limit=2000')).data.rows;
  assert.ok(rows.some(x => x.id === a.id) && rows.every(x => x.board_column === 'testing'));
  const two = (await admin.get('/work-packages?status=all&stage=testing,closed&limit=2000')).data.rows;
  assert.ok(two.every(x => ['testing', 'closed'].includes(x.board_column)));
});

test('cron address: hidden without CRON_KEY, needs the key, runs the daily backup once', async () => {
  const c = client();
  delete process.env.CRON_KEY;
  assert.equal((await c.get('/cron?key=x')).status, 404);
  process.env.CRON_KEY = 'test-cron-key-0123456789';
  assert.equal((await c.get('/cron?key=wrong')).status, 403);
  const r1 = await c.get('/cron?key=test-cron-key-0123456789');
  assert.equal(r1.status, 200);
  assert.ok(r1.data.jobs.backup.ran || r1.data.jobs.backup.skipped);
  const r2 = await c.get('/cron?key=test-cron-key-0123456789');
  assert.equal(r2.data.jobs.backup.skipped, 'already done today');
  assert.equal(r2.data.jobs.mailbox.skipped, 'email intake is off');
  delete process.env.CRON_KEY;
});

test('login: too many wrong passwords from one address are refused for a while', async () => {
  const { resetLoginLimits } = await import('../routes/auth.js');
  resetLoginLimits();
  const c = client();
  for (let i = 0; i < 10; i++) assert.equal((await c.post('/auth/login', { email: 'limit@office.local', password: 'wrong-pass' })).status, 401);
  assert.equal((await c.post('/auth/login', { email: 'limit@office.local', password: 'wrong-pass' })).status, 429);
  resetLoginLimits();
  assert.equal((await c.post('/auth/login', { email: 'limit@office.local', password: 'wrong-pass' })).status, 401);
  resetLoginLimits();
});

test('data security checklist: 45 checks, edit rights, import, history and CSV', async () => {
  const pid = ids.project;
  let r = await dev.get(`/projects/${pid}/security`);
  assert.equal(r.status, 200);
  assert.equal(r.data.checks.length, 45);
  assert.equal(r.data.totals.open, 45);
  assert.equal(r.data.can_edit, false); // Developer role: view only
  assert.equal((await dev.put(`/projects/${pid}/security/A1`, { status: 'covered' })).status, 403);
  assert.ok([401, 403].includes((await outsider.get(`/projects/${pid}/security`)).status));

  r = await admin.put(`/projects/${pid}/security/A1`, { status: 'covered', evidence: 'server/db.js: prepared statements' });
  assert.equal(r.status, 200);
  assert.equal(r.data.checks.find(c => c.code === 'A1').status, 'covered');
  assert.equal(r.data.sections.find(s => s.key === 'A').counts.covered, 1);
  assert.equal((await admin.put(`/projects/${pid}/security/A1`, { status: 'maybe' })).status, 400);
  assert.equal((await admin.put(`/projects/${pid}/security/Z9`, { status: 'covered' })).status, 404);

  r = await admin.post(`/projects/${pid}/security/import`, { items: [
    { code: 'C9', status: 'missing', next_step: 'Add a Content-Security-Policy header' },
    { code: 'b6', status: 'partial', evidence: 'auth.js login limit' },
  ] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.changed, 2);
  assert.deepEqual(r.data.top, ['C9', 'B6']);
  assert.equal((await admin.post(`/projects/${pid}/security/import`, { items: [{ code: 'Q1', status: 'covered' }] })).status, 400);

  r = await admin.get(`/projects/${pid}/security/A1/history`);
  assert.equal(r.data[0].status_to, 'covered');
  r = await admin.get(`/projects/${pid}/security.csv`);
  assert.match(r.data, /A1,.*Covered,server\/db\.js: prepared statements/);
});

test('notification emails: pending when email is set up, one email per person, respects the personal switch', async () => {
  const { get: dbGet, run: dbRun } = await import('../db.js');
  const { flushNotificationEmails } = await import('../notifymail.js');
  // no outgoing email: nothing pending
  let r = await admin.post('/work-packages', { project_id: ids.project, subject: 'Mail test 1', assignee_id: ids.dev });
  assert.equal(r.status, 201);
  assert.equal(dbGet("SELECT email_state FROM notifications WHERE wp_id = ? AND user_id = ?", r.data.id, ids.dev).email_state, null);
  // outgoing email set up (a server that refuses connections, so sending fails fast)
  assert.equal((await admin.put('/admin/email', { main: { host: '127.0.0.1', port: 1, user: 'x', pass: 'y', from: 'tracker@office.local' } })).status, 200);
  r = await admin.post('/work-packages', { project_id: ids.project, subject: 'Mail test 2', assignee_id: ids.dev });
  assert.equal(dbGet("SELECT email_state FROM notifications WHERE wp_id = ? AND user_id = ?", r.data.id, ids.dev).email_state, 'pending');
  dbRun("UPDATE notifications SET created_at = datetime('now', '-1 minute') WHERE email_state = 'pending'");
  const out = await flushNotificationEmails();
  assert.equal(out.failed, 1); // one email for the person (not one per notification)
  // the person turns emails off
  assert.equal((await dev.patch('/auth/profile', { name: 'Dev One', email_notify: false })).status, 200);
  r = await admin.post('/work-packages', { project_id: ids.project, subject: 'Mail test 3', assignee_id: ids.dev });
  assert.equal(dbGet("SELECT email_state FROM notifications WHERE wp_id = ? AND user_id = ?", r.data.id, ids.dev).email_state, null);
  // administrator switch off
  await dev.patch('/auth/profile', { name: 'Dev One', email_notify: true });
  assert.equal((await admin.put('/admin/email', { main: { host: '127.0.0.1', port: 1, user: 'x', from: 'tracker@office.local' }, notify_email: false })).status, 200);
  assert.equal((await admin.get('/admin/email')).data.notify_email, false);
  r = await admin.post('/work-packages', { project_id: ids.project, subject: 'Mail test 4', assignee_id: ids.dev });
  assert.equal(dbGet("SELECT email_state FROM notifications WHERE wp_id = ? AND user_id = ?", r.data.id, ids.dev).email_state, null);
  await admin.put('/admin/email', { main: null, notify_email: true });
});

test('data security Check now: needs links, refuses private addresses, GitHub token is admin-only', async () => {
  const pid = ids.project;
  assert.equal((await dev.post(`/projects/${pid}/security/check`, {})).status, 403);
  let r = await admin.post(`/projects/${pid}/security/check`, {});
  assert.equal(r.status, 200);
  assert.match(r.data.website.error, /No live address/);
  assert.match(r.data.code.error, /No GitHub link/);
  r = await admin.post(`/projects/${pid}/security/check`, { website: 'http://127.0.0.1:4000', scan_code: false });
  assert.match(r.data.website.error, /private or local network/);
  r = await admin.post(`/projects/${pid}/security/check`, { website: 'http://169.254.169.254/latest/meta-data', scan_code: false });
  assert.match(r.data.website.error, /private or local network/);
  r = await admin.post(`/projects/${pid}/security/check`, { repository: 'https://gitlab.com/a/b', scan_website: false });
  assert.match(r.data.code.error, /not a GitHub repository link/);
  assert.equal((await dev.get('/admin/github-token')).status, 403);
  assert.equal((await admin.put('/admin/github-token', { token: 'nope' })).status, 400);
  r = await admin.put('/admin/github-token', { token: 'github_pat_' + 'a'.repeat(40) });
  assert.equal(r.data.has_token, true);
  assert.equal(JSON.stringify((await admin.get('/admin/github-token')).data).includes('github_pat_'), false);
  await admin.put('/admin/github-token', { token: '' });
  // applying results records them as "Check now" in the history
  r = await admin.post(`/projects/${pid}/security/import`, { items: [{ code: 'E1', status: 'partial', evidence: 'Auto-check: Referrer-Policy missing' }], source: 'auto' });
  assert.equal(r.status, 200);
  assert.equal((await admin.get(`/projects/${pid}/security/E1/history`)).data[0].source, 'auto');
});

test('email settings: optional reply-to address', async () => {
  const box = { host: 'mail.example.com', port: 465, secure: true, user: 'alerts@example.com', pass: 'x', from: 'alerts@example.com', from_name: 'Alerts' };
  assert.equal((await admin.put('/admin/email', { main: { ...box, reply_to: 'not an email' } })).status, 400);
  assert.equal((await admin.put('/admin/email', { main: { ...box, reply_to: 'admin@example.com' } })).status, 200);
  assert.equal((await admin.get('/admin/email')).data.main.reply_to, 'admin@example.com');
  await admin.put('/admin/email', { main: null });
});

test('notification pop-ups: only notifications newer than the last one seen', async () => {
  let r = await dev.get('/notifications/latest');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.items, []); // first call: just the newest id, nothing pops up
  const since = r.data.max_id;
  await admin.post('/work-packages', { project_id: ids.project, subject: 'Popup test', assignee_id: ids.dev });
  r = await dev.get(`/notifications/latest?after=${since}`);
  assert.ok(r.data.items.some(n => /Popup test/.test(n.message)), JSON.stringify(r.data.items));
  assert.ok(r.data.unread >= 1);
  assert.equal((await dev.get(`/notifications/latest?after=${r.data.max_id}`)).data.items.length, 0);
});

test('first sign-in: set your own password without the current one; afterwards the current one is needed', async () => {
  await admin.post('/admin/users', { name: 'New Person', email: 'newbie@office.local', password: 'temporary1' });
  const c = client();
  assert.equal((await c.post('/auth/login', { email: 'newbie@office.local', password: 'temporary1' })).status, 200);
  assert.equal((await c.get('/auth/me')).data.user.must_change_password, 1);
  assert.equal((await c.post('/auth/password', { password: 'temporary1' })).status, 400); // must be a new one
  assert.equal((await c.post('/auth/password', { password: 'short' })).status, 400);
  assert.equal((await c.post('/auth/password', { password: 'my-own-pass-1' })).status, 200); // no current password asked
  assert.equal((await c.get('/auth/me')).data.user.must_change_password, 0);
  // from now on, changing it needs the current password
  assert.equal((await c.post('/auth/password', { password: 'another-pass-2' })).status, 400);
  assert.equal((await c.post('/auth/password', { current: 'my-own-pass-1', password: 'another-pass-2' })).status, 200);
});

test('two-step sign-in: email first; a new account sets its password, admins are told', async () => {
  await admin.post('/admin/users', { name: 'Fresh Face', email: 'fresh@office.local' }); // no password
  const c = client();
  assert.equal((await c.post('/auth/lookup', { email: 'fresh@office.local' })).data.next, 'set_password');
  assert.equal((await c.post('/auth/lookup', { email: 'nobody-here@office.local' })).data.next, 'password'); // does not reveal accounts
  assert.equal((await c.post('/auth/lookup', { email: 'admin@office.local' })).data.next, 'password');
  assert.equal((await c.post('/auth/first-password', { email: 'fresh@office.local', password: 'short' })).status, 400);
  assert.equal((await c.post('/auth/first-password', { email: 'fresh@office.local', password: 'fresh-pass-1' })).status, 200);
  assert.equal((await c.get('/auth/me')).data.user.email, 'fresh@office.local'); // signed in
  assert.equal((await client().post('/auth/lookup', { email: 'fresh@office.local' })).data.next, 'password'); // now an existing account
  assert.equal((await client().post('/auth/first-password', { email: 'fresh@office.local', password: 'hijack-pass-1' })).status, 400);
  assert.equal((await client().post('/auth/first-password', { email: 'admin@office.local', password: 'hijack-pass-1' })).status, 400);
  const n = (await admin.get('/notifications')).data;
  assert.ok((Array.isArray(n) ? n : n.items || []).some(x => /Fresh Face .* set a password and signed in for the first time/.test(x.message)));
});

test('temporary password: the person must type it first, then choose their own', async () => {
  const id = (await admin.post('/admin/users', { name: 'Temp Pw', email: 'temppw@office.local', password: 'temp-pass-1' })).data.id;
  const g = client();
  assert.equal((await g.post('/auth/lookup', { email: 'temppw@office.local' })).data.next, 'password');
  assert.equal((await g.post('/auth/first-password', { email: 'temppw@office.local', password: 'hijack-pass-1' })).status, 400, 'the email alone is not enough');
  assert.equal((await g.post('/auth/login', { email: 'temppw@office.local', password: 'temp-pass-1' })).status, 200);
  assert.equal((await g.get('/auth/me')).data.user.must_change_password, 1);
  assert.equal((await g.post('/auth/password', { password: 'temp-pass-1' })).status, 400, 'not the temporary one');
  assert.equal((await g.post('/auth/password', { password: 'own-pass-1' })).status, 200);
  // an administrator resets it again: signed out, old password dead, the new temporary one is needed
  assert.equal((await admin.patch(`/admin/users/${id}`, { password: 'temp-pass-2' })).status, 200);
  assert.equal((await g.get('/auth/me')).status, 401);
  assert.equal((await client().post('/auth/login', { email: 'temppw@office.local', password: 'own-pass-1' })).status, 401);
  assert.equal((await client().post('/auth/first-password', { email: 'temppw@office.local', password: 'hijack-pass-2' })).status, 400);
  assert.equal((await client().post('/auth/login', { email: 'temppw@office.local', password: 'temp-pass-2' })).status, 200);
});

test('role list order: leadership first, client last; reorder with the arrows', async () => {
  let names = (await admin.get('/team-roles')).data;
  assert.equal(names[0], 'Product Master');
  assert.ok(names.indexOf('Backend Developer') < names.indexOf('UAT'));
  const roles = (await admin.get('/admin/roles')).data;
  const ids = roles.map(r => r.id);
  [ids[0], ids[1]] = [ids[1], ids[0]];
  assert.equal((await admin.put('/admin/roles/order', { ids })).status, 200);
  names = (await admin.get('/team-roles')).data;
  assert.equal(names[0], 'Product Manager');
  assert.equal((await admin.put('/admin/roles/order', { ids: [999999] })).status, 400);
  assert.equal((await dev.put('/admin/roles/order', { ids })).status, 403);
});

test('priorities: TAT in working days on the priority; P0 - Not Required has no timeline', async () => {
  const meta = (await admin.get('/meta')).data;
  const p0 = meta.priorities.find(p => p.no_timeline);
  assert.equal(p0?.name, 'P0 - Not Required');
  const p2 = meta.priorities.find(p => /^P2/.test(p.name));
  assert.equal(p2.tat_days, 3, 'default TAT from the working calendar');
  assert.equal((await admin.patch(`/admin/priorities/${p2.id}`, { tat_days: 2 })).status, 200);
  assert.equal((await admin.get('/meta')).data.priorities.find(p => p.id === p2.id).tat_days, 2);
  assert.equal((await admin.patch(`/admin/priorities/${p2.id}`, { tat_days: 0 })).status, 400);
  // a task with P2 gets a due date; switching to P0 clears it; a new P0 task has none
  let r = await admin.post('/work-packages', { project_id: ids.project, subject: 'TAT check', priority_id: p2.id, start_date: '2026-12-01' });
  assert.equal(r.status, 201);
  let wp = (await admin.get(`/work-packages/${r.data.id}`)).data;
  assert.equal(wp.due_date, '2026-12-02', '2 working days counting the start day');
  await admin.patch(`/work-packages/${wp.id}`, { priority_id: p0.id, lock_version: wp.lock_version });
  wp = (await admin.get(`/work-packages/${wp.id}`)).data;
  assert.equal(wp.due_date, null);
  r = await admin.post('/work-packages', { project_id: ids.project, subject: 'No timeline', priority_id: p0.id });
  assert.equal((await admin.get(`/work-packages/${r.data.id}`)).data.due_date, null);
  // the working calendar page does not offer P0
  assert.ok(!(await admin.get('/work-calendar')).data.priorities.some(p => p.id === p0.id));
});

test('Sprint Planning Teams: per-person tasks, occupancy, available and sprint hours from the working calendar', async () => {
  // a Mon–Fri sprint of two weeks with one holiday: 9 working days
  await admin.put('/work-calendar', { off_days: [0, 6], hours_per_day: 8, priority_days: {} });
  await admin.post('/holidays', { day: '2027-03-03', name: 'Test holiday' });
  const s = (await admin.post('/sprints', { project_id: ids.project, name: 'Capacity', start_date: '2027-03-01', end_date: '2027-03-12' })).data;
  const sid = s.id ?? s.sprint?.id;
  const t = (await admin.post('/work-packages', { project_id: ids.project, subject: 'Cap task', assignee_id: ids.dev, estimated_hours: 18, sprint_id: sid })).data;
  assert.ok(t.id);
  const c = (await admin.get(`/sprints/capacity?sprint_id=${sid}`)).data;
  assert.equal(c.working_days, 9);
  assert.equal(c.holidays, 1);
  assert.equal(c.sprint_hours, 72);
  const row = c.rows.find(r => r.id === ids.dev);
  assert.equal(row.tasks, 1);
  assert.equal(row.estimated_hours, 18);
  assert.equal(row.occupancy, 2);          // 18 h over 9 working days
  assert.equal(row.available, 54);
  assert.equal(row.daily_hours, 8);
  assert.ok(row.projects.some(p => p.id === ids.project));
});

test('Sprint Planning Teams: people in the Teams page order', async () => {
  const s = (await admin.get('/sprints')).data.sprints.find(x => x.name === 'Capacity');
  const order = (await admin.get(`/sprints/capacity?sprint_id=${s.id}`)).data.rows.map(r => r.id);
  const teams = (await admin.get('/teams')).data;
  const list = Array.isArray(teams) ? teams : teams.teams;
  const teamOrder = [...new Set(list.flatMap(t => t.members.map(m => m.id)))].filter(id => order.includes(id));
  assert.deepEqual(order.slice(0, teamOrder.length), teamOrder);
});

test('Task Board User estimates: capacity rows say who is in a product team', async () => {
  const s = (await admin.get('/sprints')).data.sprints.find(x => x.name === 'Capacity');
  const teams = (await admin.get('/teams')).data;
  const inTeam = new Set((Array.isArray(teams) ? teams : teams.teams).flatMap(t => t.members.map(m => m.id)));
  const rows = (await admin.get(`/sprints/capacity?sprint_id=${s.id}`)).data.rows;
  assert.ok(rows.length);
  for (const r of rows) assert.equal(r.in_team, inTeam.has(r.id), r.name);
});

test('Research: add a requirement with files, people and notes; who may change it', async () => {
  const r = await admin.post('/research', { title: 'Barcode scanning on GRN', description: 'Scan items when goods arrive.', stage: 'design', assignee_id: ids.dev, reviewer_id: null });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const id = r.data.id;
  assert.equal(r.data.code, `R-${id}`);
  // files: solution + reference; wrong type refused
  const fd = new FormData(); fd.append('kind', 'solution'); fd.append('files', new Blob(['%PDF-1.4 test']), 'design.pdf');
  assert.equal((await admin.post(`/research/${id}/files`, fd)).status, 201);
  const fd2 = new FormData(); fd2.append('kind', 'reference'); fd2.append('files', new Blob(['a,b']), 'sample.csv');
  assert.equal((await admin.post(`/research/${id}/files`, fd2)).status, 201);
  const bad = new FormData(); bad.append('kind', 'reference'); bad.append('files', new Blob(['MZ']), 'tool.exe');
  assert.equal((await admin.post(`/research/${id}/files`, bad)).status, 400);
  const someone = client();
  const riya = (await admin.post('/admin/users', { name: 'Riya Research', email: 'riya@office.local', password: 'password1' })).data.id;
  assert.equal((await someone.post('/auth/login', { email: 'riya@office.local', password: 'password1' })).status, 200);
  // the Research page is off unless a role allows it
  assert.equal((await someone.get('/research')).status, 403);
  assert.ok(!(await someone.get('/auth/me')).data.permissions.includes('research.view'));
  const researcher = (await admin.post('/admin/roles', { name: 'Researcher', permissions: ['research.view'] })).data.id;
  await admin.patch(`/admin/users/${riya}`, { role_ids: [researcher] });
  const devRoles = (await admin.get('/admin/users')).data.find(x => x.id === ids.dev).role_ids;
  await admin.patch(`/admin/users/${ids.dev}`, { role_ids: [...devRoles, researcher] });
  assert.equal((await someone.get('/research')).status, 200);
  // the assignee was alerted; anyone can add a note; others cannot change it
  assert.ok((await dev.get('/notifications')).data.some(n => n.reason === 'research' && n.link === `/research?item=${id}`));
  assert.equal((await someone.post(`/research/${id}/notes`, { body: 'Looks useful' })).status, 201);
  assert.equal((await someone.patch(`/research/${id}`, { stage: 'closed' })).status, 403);
  assert.equal((await dev.patch(`/research/${id}`, { stage: 'develop' })).status, 200, 'the assignee can change it');
  const d = (await admin.get(`/research/${id}`)).data;
  assert.equal(d.stage, 'develop');
  assert.deepEqual(d.files.map(f => f.kind).sort(), ['reference', 'solution']);
  assert.equal(d.notes_list.length, 1);
  // list with filters
  assert.ok((await admin.get(`/research?assignee_id=${ids.dev}&stage=develop`)).data.items.some(x => x.id === id));
  assert.ok(!(await admin.get('/research?stage=closed')).data.items.some(x => x.id === id));
  const file = d.files[0];
  assert.equal((await someone.get(`/research-files/${file.id}/download`)).status, 200);
  assert.equal((await someone.del(`/research/${id}`)).status, 403);
  assert.equal((await admin.del(`/research/${id}`)).status, 200);
});

test('moving a task into a sprint without its project adds the project to the sprint', async () => {
  const p = (await admin.post('/projects', { name: 'Sprint Joiner', identifier: 'SPJ' })).data;
  const t = (await admin.post('/work-packages', { project_id: p.id, subject: 'Joins a sprint' })).data;
  const s = (await admin.post('/sprints', { project_id: ids.project, name: 'Open sprint', start_date: '2027-06-01', end_date: '2027-06-10' })).data;
  const sid = s.id ?? s.sprint?.id;
  assert.equal((await admin.patch(`/work-packages/${t.id}`, { sprint_id: sid })).status, 200);
  assert.ok((await admin.get('/sprints')).data.sprints.find(x => x.id === sid).project_ids.includes(p.id));
});

test('sync key: off by default; administrators create it; it downloads the full backup', async () => {
  assert.equal((await fetch(`${base}/sync/full-backup.zip`)).status, 403);
  assert.equal((await dev.post('/admin/sync-key')).status, 403);
  const { key } = (await admin.post('/admin/sync-key')).data;
  assert.match(key, /^ptsync_[a-f0-9]{48}$/);
  assert.equal((await fetch(`${base}/sync/full-backup.zip`, { headers: { 'X-Sync-Key': key.replace(/.$/, 'x') } })).status, 403);
  const ok = await fetch(`${base}/sync/full-backup.zip`, { headers: { 'X-Sync-Key': key } });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-type'), 'application/zip');
  assert.equal((await admin.get('/admin/sync-key')).data.on, true);
  await admin.del('/admin/sync-key');
  assert.equal((await fetch(`${base}/sync/full-backup.zip`, { headers: { 'X-Sync-Key': key } })).status, 403);
  // loading is only for the staging copy
  assert.equal((await admin.post('/sync/restore', {})).status, 404);
});

test('Research: several requestors and reviewers', async () => {
  const me = (await admin.get('/auth/me')).data.user.id;
  const r = await admin.post('/research', { title: 'Multi people', requestor_ids: [me, ids.dev], reviewer_ids: [ids.dev] });
  assert.equal(r.status, 201);
  assert.deepEqual([...r.data.requestor_ids].sort(), [me, ids.dev].sort());
  assert.deepEqual(r.data.reviewer_ids, [ids.dev]);
  assert.equal((await dev.patch(`/research/${r.data.id}`, { reviewer_ids: [me, ids.dev] })).status, 200, 'a reviewer can change it');
  const d = (await admin.get(`/research/${r.data.id}`)).data;
  assert.equal(d.reviewers.length, 2);
  assert.ok((await admin.get(`/research?reviewer_id=${me}`)).data.items.some(x => x.id === r.data.id));
  assert.ok(!(await admin.get('/research?requestor_id=none')).data.items.some(x => x.id === r.data.id));
});

test('pages: Teams and Research are off for everyone until a role allows them', async () => {
  const cat = (await admin.get('/admin/permissions')).data;
  assert.ok(cat.global.some(p => p.key === 'teams.view') && cat.global.some(p => p.key === 'research.view'));
  const roles = (await admin.get('/admin/roles')).data;
  assert.ok(roles.filter(r => r.name !== 'Researcher').every(r => !r.permissions.includes('teams.view') && !r.permissions.includes('research.view')), 'no role has them by default');
  assert.ok((await admin.get('/auth/me')).data.permissions.includes('teams.view'), 'administrators have them');
});

test('sign-off: import a sheet, filter, tick, and who may change it', async () => {
  const r = await admin.post('/signoff/import', { sheets: [{ project_id: ids.project, sheet: 'Proj-Sales (Done)', department: 'Sales', hod: 'Anuj', rows: [
    { module: 'Quotes', subject: 'ok', reviewed_by: 'Chanchal', review_date: '2026-11-27', reviewer_status: 'ok' },
    { module: 'PO', subject: 'Approval flow missing', reviewed_by: 'Chanchal, Ravi', review_date: '2026-11-20', reviewer_status: 'pending' },
  ] }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.added, 2);
  let d = (await admin.get('/signoff')).data;
  assert.equal(d.rows.length, 2);
  assert.equal(d.rows[0].hod, 'Anuj');
  assert.deepEqual(d.reviewers, ['Chanchal', 'Ravi']);
  assert.equal(d.tabs.find(t => t.id === ids.project).reviewer_ok, 1);
  assert.equal((await admin.get('/signoff?reviewer=Ravi')).data.rows.length, 1);
  assert.equal((await admin.get('/signoff?from=2026-11-25')).data.rows.length, 1);
  assert.equal((await admin.get('/signoff?status=pending')).data.rows[0].module, 'PO');
  const po = d.rows.find(x => x.module === 'PO');
  assert.equal((await admin.patch(`/signoff/${po.id}`, { hod_status: 'ok', reviewer_status: 'ok' })).status, 200);
  assert.equal((await admin.get('/signoff?status=done')).data.rows.length, 1);
  assert.equal((await admin.patch(`/signoff/${po.id}`, { hod_status: 'maybe' })).status, 400);
  // re-importing the same department replaces it
  await admin.post('/signoff/import', { sheets: [{ project_id: ids.project, department: 'Sales', rows: [{ module: 'Only one' }] }] });
  d = (await admin.get('/signoff')).data;
  assert.deepEqual(d.rows.map(x => x.module), ['Only one']);
  // an outsider sees nothing and cannot change anything
  const outsider = client();
  await admin.post('/admin/users', { name: 'Sam Signoff', email: 'sam@office.local', password: 'password1' });
  assert.equal((await outsider.post('/auth/login', { email: 'sam@office.local', password: 'password1' })).status, 200);
  assert.equal((await outsider.get('/signoff')).data.rows.length, 0);
  assert.equal((await outsider.patch(`/signoff/${d.rows[0].id}`, { reviewer_status: 'ok' })).status, 403);
  assert.equal((await outsider.post('/signoff/import', { sheets: [{ project_id: ids.project, rows: [] }] })).status, 403);
});

test('sign-off export: an Excel file with the project merged down its rows', async () => {
  await admin.post('/signoff/import', { sheets: [{ project_id: ids.project, department: 'Export', hod: 'Hema', rows: [
    { module: 'A', subject: 'first', reviewer_status: 'ok', review_date: '2026-11-27' }, { module: 'B', subject: 'second' }] }] });
  const r = await admin.get('/signoff/export.xlsx');
  assert.equal(r.status, 200);
  assert.ok(String(r.data).startsWith('PK'), 'a zip (xlsx) file');
  const { reportXlsx } = await import('../xlsx.js');
  const buf = reportXlsx({ columns: [{ title: 'Project' }, { title: 'Status' }], rows: [[{ v: 'P', s: 'merge' }, { v: 'Closed', s: 'ok' }], [{ v: 'P', s: 'merge' }, { v: 'Open', s: 'bad' }]], merges: ['A2:A3'] });
  const { default: readXlsxFile } = await import('read-excel-file/node');
  const sheets = await readXlsxFile(buf);
  assert.deepEqual(sheets[0].data[0], ['Project', 'Status']);
  assert.equal(sheets[0].data[1][1], 'Closed');
});

test('sign-off sections: a department with no rows still shows, with its HOD; nobody to tick without a name', async () => {
  await admin.post('/signoff/import', { sheets: [{ project_id: ids.project, sheet: 'Proj-Empty', department: 'Empty dept', hod: 'Neha', rows: [] }] });
  const d = (await admin.get('/signoff')).data;
  const sec = d.departments.find(x => x.project_id === ids.project && x.department === 'Empty dept');
  assert.ok(sec, 'the empty section is listed');
  assert.equal(sec.hod, 'Neha');
  const r = await admin.post('/signoff', { project_id: ids.project, department: 'Empty dept', module: 'New module' });
  assert.equal(r.status, 201);
  assert.equal((await admin.patch(`/signoff/${r.data.id}`, { subject: 'Edited', review_date: '2026-11-30' })).status, 200);
  assert.equal((await admin.get('/signoff')).data.rows.find(x => x.id === r.data.id).subject, 'Edited');
});

test('sign-off links: tasks made from a sheet are linked; links can be set by task ID', async () => {
  const proj = (await admin.get(`/projects/${ids.project}`)).data;
  const t = (await admin.post('/work-packages', { project_id: ids.project, subject: 'Quotes: fix', description: 'Sign-off sheet: Link-Sheet (HOD: X)\nModule: Quotes\nUAT status: Open' })).data;
  const fc = (await admin.post('/work-packages', { project_id: ids.project, subject: 'Final point', description: 'Sign-off sheet: Link-Sheet (HOD: X)\nFrom the department final comments.\nUAT status: Open\n\nRemarks / required changes:\nSearch by deal ID' })).data;
  const fc2 = (await admin.post('/work-packages', { project_id: ids.project, subject: 'Final point 2', description: 'Sign-off sheet: Link-Sheet (HOD: X)\nFrom the department final comments.\nUAT status: Open\n\nRemarks / required changes:\nMulti-location deals' })).data;
  await admin.post('/signoff/import', { sheets: [{ project_id: ids.project, sheet: 'Link-Sheet', department: 'Linking', rows: [{ module: 'Quotes' }, { module: 'Final comments', subject: 'Search by deal ID' }, { module: 'Final comments', subject: 'Multi-location deals' }, { module: 'Other' }] }] });
  let rows = (await admin.get('/signoff')).data.rows.filter(x => x.department === 'Linking');
  assert.deepEqual(rows.find(x => x.module === 'Quotes').tasks.map(x => x.id), [t.id]);
  assert.deepEqual(rows.find(x => x.subject === 'Search by deal ID').tasks.map(x => x.id), [fc.id], 'each final point gets only its own task');
  assert.deepEqual(rows.find(x => x.subject === 'Multi-location deals').tasks.map(x => x.id), [fc2.id]);
  const other = rows.find(x => x.module === 'Other');
  assert.equal(other.tasks.length, 0);
  assert.equal((await admin.patch(`/signoff/${other.id}`, { task_keys: `${proj.identifier}-${t.number}` })).status, 200);
  assert.equal((await admin.patch(`/signoff/${other.id}`, { task_keys: 'NOPE-999' })).status, 400);
  rows = (await admin.get('/signoff')).data.rows;
  assert.equal(rows.find(x => x.id === other.id).tasks[0].key, `${proj.identifier}-${t.number}`);
});

test('statuses are the six board stages', async () => {
  const meta = (await admin.get('/meta')).data;
  assert.deepEqual(meta.statuses.map(s => s.name), ['New', 'Picked', 'In-Progress', 'Testing', 'Close', 'Reject']);
  assert.deepEqual(meta.statuses.map(s => s.board_column), ['new', 'design', 'develop', 'testing', 'closed', 'rejected']);
  assert.deepEqual(meta.statuses.filter(s => s.is_closed).map(s => s.name), ['Close', 'Reject']);
});

test('sign-off: add a section to a tab, or a new tab from a project without sign-off', async () => {
  const p = (await admin.post('/projects', { name: 'Signoff New Tab', identifier: 'SNT' })).data;
  assert.equal((await admin.post('/signoff/sections', { project_id: p.id, department: 'Procurement', hod: 'Surinder' })).status, 201);
  let d = (await admin.get('/signoff')).data;
  assert.ok(d.tabs.some(t => t.id === p.id), 'the project is now a tab');
  assert.equal(d.departments.find(x => x.project_id === p.id).hod, 'Surinder');
  assert.equal((await admin.post('/signoff/sections', { project_id: p.id, department: 'procurement' })).status, 400, 'no duplicate section');
  assert.equal((await admin.post('/signoff/sections', { project_id: p.id, department: 'Warehouse' })).status, 201);
  d = (await admin.get('/signoff')).data;
  assert.deepEqual(d.departments.filter(x => x.project_id === p.id).map(x => x.department), ['Procurement', 'Warehouse']);
});

test('sign-off: set a section HOD; rows without an HOD get it too', async () => {
  const p = (await admin.post('/projects', { name: 'Signoff HOD', identifier: 'SHOD' })).data;
  await admin.post('/signoff/import', { sheets: [{ project_id: p.id, sheet: 'X', department: 'Ops', rows: [{ module: 'A' }, { module: 'B', hod: 'Kept' }] }] });
  assert.equal((await admin.patch('/signoff/sections', { project_id: p.id, department: 'Ops', hod: 'Neha' })).status, 200);
  const d = (await admin.get('/signoff')).data;
  assert.equal(d.departments.find(x => x.project_id === p.id && x.department === 'Ops').hod, 'Neha');
  assert.deepEqual(d.rows.filter(x => x.project_id === p.id).map(x => x.hod).sort(), ['Kept', 'Neha']);
  assert.equal((await admin.patch('/signoff/sections', { project_id: p.id, department: 'Ops', hod: '' })).status, 400);
});

test('due dates switched off: new tasks get none, a due date sent is ignored, priority changes set none', async () => {
  await admin.patch('/admin/settings', { task_due_dates: false });
  assert.equal((await admin.get('/meta')).data.due_dates, false);
  const t = (await admin.post('/work-packages', { project_id: ids.project, subject: 'No due date', due_date: '2026-12-31' })).data;
  let w = (await admin.get(`/work-packages/${t.id}`)).data;
  assert.equal(w.due_date, null);
  await admin.patch(`/work-packages/${t.id}`, { priority_id: (await admin.get('/meta')).data.priorities.find(p => !p.no_timeline && p.tat_days)?.id, lock_version: w.lock_version });
  w = (await admin.get(`/work-packages/${t.id}`)).data;
  assert.equal(w.due_date, null);
  await admin.patch(`/work-packages/${t.id}`, { due_date: '2026-12-31', lock_version: w.lock_version });
  assert.equal((await admin.get(`/work-packages/${t.id}`)).data.due_date, null);
  await admin.patch('/admin/settings', { task_due_dates: true });
});

test('ending a sprint: unfinished tasks move to the chosen sprint in their stage (its projects added); ended sprints can move them later', async () => {
  const d = (n) => { const x = new Date(); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
  const pa = (await admin.post('/projects', { name: 'End A', identifier: 'ENDA' })).data;
  const pb = (await admin.post('/projects', { name: 'End B', identifier: 'ENDB' })).data;
  const meta = (await admin.get('/meta')).data;
  const dev = meta.statuses.find(s => s.board_column === 'develop').id; const closed = meta.statuses.find(s => s.name === 'Close').id;
  const t1 = (await admin.post('/work-packages', { project_id: pa.id, subject: 'open in A', status_id: dev })).data;
  const t2 = (await admin.post('/work-packages', { project_id: pa.id, subject: 'done in A', status_id: closed })).data;
  const old = (await admin.post('/sprints', { project_ids: [pa.id], name: 'Old', start_date: d(-3), end_date: d(5), task_ids: [t1.id, t2.id] })).data;
  const next = (await admin.post('/sprints', { project_ids: [pb.id], name: 'Next', start_date: d(1), end_date: d(10) })).data;
  assert.equal((await admin.post(`/sprints/${old.id}/end`, { move_to: next.id })).status, 200);
  let w1 = (await admin.get(`/work-packages/${t1.id}`)).data; const w2 = (await admin.get(`/work-packages/${t2.id}`)).data;
  assert.equal(w1.sprint_id, next.id, 'unfinished task moved');
  assert.equal(w1.status_id, dev, 'keeps its stage');
  assert.equal(w2.sprint_id, old.id, 'closed task stays');
  const sp = (await admin.get('/sprints')).data.sprints.find(s => s.id === next.id);
  assert.ok(sp.project_ids.includes(pa.id), 'the task\'s project was added to the target sprint');
  // a sprint that ended by date: move its open tasks afterwards
  const t3 = (await admin.post('/work-packages', { project_id: pa.id, subject: 'left behind' })).data;
  const past = (await admin.post('/sprints', { project_ids: [pa.id], name: 'Past', start_date: d(-3), end_date: d(5), task_ids: [t3.id] })).data;
  await admin.post(`/sprints/${past.id}/end`, { move_to: 'keep' });
  assert.equal((await admin.get('/sprints')).data.sprints.find(s => s.id === past.id).open_count, 1);
  assert.equal((await admin.post(`/sprints/${past.id}/move-open`, {})).status, 400);
  const mv = await admin.post(`/sprints/${past.id}/move-open`, { move_to: next.id });
  assert.equal(mv.data.moved, 1);
  w1 = (await admin.get(`/work-packages/${t3.id}`)).data;
  assert.equal(w1.sprint_id, next.id);
});

test('a sprint that ends by its date sends unfinished tasks back to Not in a sprint, once, with an alert', async () => {
  const { returnLeftovers } = await import('../sprintLeftovers.js');
  const { run } = await import('../db.js');
  const d = (n) => { const x = new Date(); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
  const p = (await admin.post('/projects', { name: 'Leftovers', identifier: 'LEFT' })).data;
  const meta = (await admin.get('/meta')).data;
  const testing = meta.statuses.find(s => s.board_column === 'testing').id; const rejected = meta.statuses.find(s => s.name === 'Reject').id;
  const a = (await admin.post('/work-packages', { project_id: p.id, subject: 'still testing', status_id: testing })).data;
  const b = (await admin.post('/work-packages', { project_id: p.id, subject: 'rejected one', status_id: rejected })).data;
  const sp = (await admin.post('/sprints', { project_ids: [p.id], name: 'Ran out', start_date: d(-1), end_date: d(5), task_ids: [a.id, b.id] })).data;
  returnLeftovers(); // still running: nothing happens
  assert.equal((await admin.get(`/work-packages/${a.id}`)).data.sprint_id, sp.id);
  run('UPDATE sprints SET start_date = ?, end_date = ? WHERE id = ?', d(-10), d(-1), sp.id); // its end date passed
  const out = returnLeftovers();
  assert.deepEqual(out.find(x => x.sprint === 'Ran out'), { sprint: 'Ran out', moved: 1 });
  const wa = (await admin.get(`/work-packages/${a.id}`)).data;
  assert.equal(wa.sprint_id, null, 'back to Not in a sprint');
  assert.equal(wa.status_id, testing, 'keeps its stage');
  assert.equal((await admin.get(`/work-packages/${b.id}`)).data.sprint_id, sp.id, 'rejected task stays');
  const unpicked = (await admin.get(`/work-packages?project_id=${p.id}&sprint_id=none&status=open`)).data.rows;
  assert.equal(unpicked.find(r => r.id === a.id).from_sprint_id, sp.id, 'shows where it came back from');
  const alerts = (await admin.get('/notifications')).data.filter(n => n.reason === 'sprint_ended');
  assert.ok(alerts.some(n => n.message.includes('Ran out ended with 1 unfinished task')));
  // handled once: a task put back in later is not moved again
  run('UPDATE work_packages SET sprint_id = ? WHERE id = ?', sp.id, a.id);
  returnLeftovers();
  assert.equal((await admin.get(`/work-packages/${a.id}`)).data.sprint_id, sp.id);
});

test('work timer: start, pause, resume, stop records hours; closing the task stops a running timer; User Board shows it', async () => {
  const { run } = await import('../db.js');
  const p = (await admin.post('/projects', { name: 'Timers', identifier: 'TIME' })).data;
  const meta = (await admin.get('/meta')).data;
  const closed = meta.statuses.find(s => s.name === 'Close').id;
  const me = (await admin.get('/auth/me')).data.user;
  const a = (await admin.post('/work-packages', { project_id: p.id, subject: 'timed work', assignee_id: me.id })).data;
  let r = await admin.post(`/work-packages/${a.id}/timer`, { action: 'start' });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.timer.state, 'running');
  // pretend the timer has been running for 90 minutes, then pause: that stretch is logged
  run("UPDATE wp_timers SET run_started_at = ? WHERE wp_id = ? AND state = 'running'", new Date(Date.now() - 5400 * 1000).toISOString(), a.id);
  r = await admin.post(`/work-packages/${a.id}/timer`, { action: 'pause' });
  assert.equal(r.data.timer.state, 'paused');
  r = await admin.post(`/work-packages/${a.id}/timer`, { action: 'resume' });
  assert.equal(r.data.timer.state, 'running');
  r = await admin.post(`/work-packages/${a.id}/timer`, { action: 'stop' });
  assert.equal(r.data.timer.state, 'stopped'); assert.ok(r.data.timer.stopped_at);
  let wp = (await admin.get(`/work-packages/${a.id}`)).data;
  assert.equal(wp.spent_hours, 1.5, 'stopped timer is logged as time spent');
  assert.equal(wp.timer.state, 'stopped');
  // a running timer stops when the task is closed
  await admin.post(`/work-packages/${a.id}/timer`, { action: 'start' });
  run("UPDATE wp_timers SET run_started_at = ? WHERE wp_id = ? AND state = 'running'", new Date(Date.now() - 1800 * 1000).toISOString(), a.id);
  await admin.patch(`/work-packages/${a.id}`, { status_id: closed });
  wp = (await admin.get(`/work-packages/${a.id}`)).data;
  assert.equal(wp.timer.state, 'stopped'); assert.equal(wp.spent_hours, 2);
  assert.equal((await admin.post(`/work-packages/${a.id}/timer`, { action: 'start' })).status, 400, 'no timer on a closed task');
  // User Board for today
  const td = new Date(Date.now() - 2 * 3600 * 1000); const tdIso = `${td.getFullYear()}-${String(td.getMonth() + 1).padStart(2, '0')}-${String(td.getDate()).padStart(2, '0')}`;
  const now = new Date(); const nowIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const ub = (await admin.get(`/user-board?sprint_id=0&from=${tdIso}&to=${nowIso}&all=1`)).data;
  const row = ub.users.find(u => u.id === me.id);
  assert.ok(row.assigned >= 1); assert.ok(row.closed >= 1); assert.ok(row.hours >= 2); assert.ok(row.utilization > 0);
  assert.ok(ub.sessions.filter(s => s.wp_id === a.id && s.kind === 'timer').length === 2);
  assert.equal((await dev.get('/user-board')).status, 200, 'anyone who can see tasks opens it');
  assert.notEqual((await outsider.get('/user-board')).status, 200, 'not without any project');
  assert.equal((await admin.put(`/user-board/capacity/${me.id}`, { daily_hours: 7.5 })).status, 200);
  assert.equal((await admin.get(`/user-board?sprint_id=0&from=${tdIso}&to=${nowIso}&all=1`)).data.users.find(u => u.id === me.id).capacity, 7.5);
});

test('work timer: closing stops it, reopening puts it back on Paused with its hours; board cards carry my timer; filters take several values', async () => {
  const { run } = await import('../db.js');
  const p = (await admin.post('/projects', { name: 'Timers 2', identifier: 'TIM2' })).data;
  const meta = (await admin.get('/meta')).data;
  const closed = meta.statuses.find(s => s.name === 'Close').id;
  const open = meta.statuses.find(s => s.name === 'New').id;
  const me = (await admin.get('/auth/me')).data.user;
  const a = (await admin.post('/work-packages', { project_id: p.id, subject: 'reopen me', assignee_id: me.id, requested_by: 'Rinku' })).data;
  const b = (await admin.post('/work-packages', { project_id: p.id, subject: 'other one', requested_by: 'Arpit' })).data;
  await admin.post(`/work-packages/${a.id}/timer`, { action: 'start' });
  run("UPDATE wp_timers SET run_started_at = ? WHERE wp_id = ? AND state = 'running'", new Date(Date.now() - 3600 * 1000).toISOString(), a.id);
  const d = new Date(); const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  let board = (await admin.get(`/board?project_id=${p.id}&from=${iso}&to=${iso}`)).data;
  assert.equal(board.rows.find(w => w.id === a.id).timer.state, 'running', 'card shows the running timer');
  assert.equal(board.rows.find(w => w.id === b.id).timer, null);
  await admin.patch(`/work-packages/${a.id}`, { status_id: closed });
  let wp = (await admin.get(`/work-packages/${a.id}`)).data;
  assert.equal(wp.timer.state, 'stopped'); assert.equal(wp.spent_hours, 1); assert.ok(wp.closed_on);
  await admin.patch(`/work-packages/${a.id}`, { status_id: open });
  wp = (await admin.get(`/work-packages/${a.id}`)).data;
  assert.equal(wp.timer.state, 'paused', 'reopened: back to Paused'); assert.equal(wp.timer.seconds, 3600, 'keeps the time worked');
  assert.equal(wp.spent_hours, 1, 'hours already logged are not doubled');
  assert.equal((await admin.post(`/work-packages/${a.id}/timer`, { action: 'resume' })).data.timer.state, 'running');
  // several values in one filter
  board = (await admin.get(`/board?project_id=${p.id}&from=${iso}&to=${iso}&requested_by=${encodeURIComponent('Rinku|Arpit')}`)).data;
  assert.equal(board.rows.length, 2);
  board = (await admin.get(`/board?project_id=${p.id}&from=${iso}&to=${iso}&assignee_id=me,none`)).data;
  assert.equal(board.rows.length, 2);
  board = (await admin.get(`/board?project_id=${p.id}&from=${iso}&to=${iso}&assignee_id=none`)).data;
  assert.deepEqual(board.rows.map(w => w.id), [b.id]);
  assert.equal((await admin.get(`/user-board?member=me,${me.id}&requester=${encodeURIComponent('Rinku|Arpit')}&location=none,staging`)).status, 200);
});

test('solution notes: kept apart from comments, @mention notifies the person', async () => {
  const p = (await admin.post('/projects', { name: 'Notes', identifier: 'NOTE' })).data;
  const w = (await admin.post('/work-packages', { project_id: p.id, subject: 'needs a note' })).data;
  assert.equal((await admin.post(`/work-packages/${w.id}/comments`, { notes: `Fixed the totals query. @[Dev One](user:${ids.dev}) please check`, kind: 'note' })).status, 201);
  assert.equal((await admin.post(`/work-packages/${w.id}/comments`, { notes: 'plain comment' })).status, 201);
  const d = (await admin.get(`/work-packages/${w.id}`)).data;
  assert.deepEqual(d.journals.filter(j => j.kind === 'note').map(j => j.notes.slice(0, 10)), ['Fixed the ']);
  assert.equal(d.journals.find(j => j.notes === 'plain comment').kind, null);
  assert.ok((await dev.get('/notifications')).data.some(n => n.reason === 'mentioned' && /solution note/.test(n.message)), 'the person mentioned in a note is told');
});

test('work timer: one person can run timers on several tasks at once', async () => {
  const p = (await admin.post('/projects', { name: 'Multi timers', identifier: 'MTIM' })).data;
  const a = (await admin.post('/work-packages', { project_id: p.id, subject: 'first' })).data;
  const b = (await admin.post('/work-packages', { project_id: p.id, subject: 'second' })).data;
  await admin.post(`/work-packages/${a.id}/timer`, { action: 'start' });
  await admin.post(`/work-packages/${b.id}/timer`, { action: 'start' });
  assert.equal((await admin.get(`/work-packages/${a.id}`)).data.timer.state, 'running', 'starting the second leaves the first running');
  assert.equal((await admin.get(`/work-packages/${b.id}`)).data.timer.state, 'running');
  await admin.post(`/work-packages/${a.id}/timer`, { action: 'pause' });
  await admin.post(`/work-packages/${a.id}/timer`, { action: 'resume' });
  assert.equal((await admin.get(`/work-packages/${b.id}`)).data.timer.state, 'running', 'resuming one leaves the other running');
});

test('work timer: the task\'s timer is shown the same to everyone (board card and task detail)', async () => {
  const p = (await admin.post('/projects', { name: 'Seen timers', identifier: 'SEEN' })).data;
  await admin.post(`/projects/${p.identifier}/members`, { user_id: ids.dev, role_id: 3 });
  const w = (await admin.post('/work-packages', { project_id: p.id, subject: 'watched', assignee_id: ids.dev })).data;
  await dev.post(`/work-packages/${w.id}/timer`, { action: 'start' });
  // the task's timer is shown the same to everyone: admin sees the assignee's running timer as the task's timer
  const d = (await admin.get(`/work-packages/${w.id}`)).data;
  assert.equal(d.timer.state, 'running'); assert.equal(d.timer.user_id, ids.dev); assert.ok(d.timer.user_name);
  const iso = new Date().toLocaleDateString('en-CA');
  const card = (await admin.get(`/board?project_id=${p.id}&from=${iso}&to=${iso}`)).data.rows.find(x => x.id === w.id);
  assert.equal(card.timer.user_id, ids.dev); assert.equal(card.timer.state, 'running');
  assert.equal((await dev.get(`/work-packages/${w.id}`)).data.timer.user_id, ids.dev, 'the assignee sees the same timer');
  // after it is paused it still shows (paused) for everyone; stopped, it shows as the last timer
  await dev.post(`/work-packages/${w.id}/timer`, { action: 'pause' });
  assert.equal((await admin.get(`/work-packages/${w.id}`)).data.timer.state, 'paused');
  await dev.post(`/work-packages/${w.id}/timer`, { action: 'stop' });
  assert.equal((await admin.get(`/work-packages/${w.id}`)).data.timer.state, 'stopped');
});

test('work timer: only the assignee starts it; on an unassigned task anyone can, and becomes the assignee', async () => {
  const p = (await admin.post('/projects', { name: 'Timer owner', identifier: 'TOWN' })).data;
  await admin.post(`/projects/${p.identifier}/members`, { user_id: ids.dev, role_id: 3 });
  const theirs = (await admin.post('/work-packages', { project_id: p.id, subject: 'dev owns this', assignee_id: ids.dev })).data;
  const r = await admin.post(`/work-packages/${theirs.id}/timer`, { action: 'start' });
  assert.equal(r.status, 403); assert.match(r.data.error, /assigned to/);
  assert.equal((await dev.post(`/work-packages/${theirs.id}/timer`, { action: 'start' })).data.timer.state, 'running');
  const open = (await admin.post('/work-packages', { project_id: p.id, subject: 'nobody yet', assignee_id: null })).data;
  const s1 = (await dev.post(`/work-packages/${open.id}/timer`, { action: 'start' })).data;
  assert.equal(s1.assigned_to_me, true); assert.equal(s1.timer.state, 'running');
  const d = (await admin.get(`/work-packages/${open.id}`)).data;
  assert.equal(d.assignee_id, ids.dev, 'starting the timer assigned the task');
  assert.ok(d.journals.some(j => String(typeof j.changes === 'string' ? j.changes : JSON.stringify(j.changes || '')).includes('assignee_id')), 'the assignment is in the history');
  assert.equal((await admin.post(`/work-packages/${open.id}/timer`, { action: 'start' })).status, 403, 'now only the new assignee');
});

test('work timer: reassigning stops the previous person\'s timer, the timer follows the new assignee, Spent is split by person', async () => {
  const { run } = await import('../db.js');
  const p = (await admin.post('/projects', { name: 'Reassign timer', identifier: 'RTIM' })).data;
  await admin.post(`/projects/${p.identifier}/members`, { user_id: ids.dev, role_id: 3 });
  const me = (await admin.get('/auth/me')).data.user;
  const w = (await admin.post('/work-packages', { project_id: p.id, subject: 'passed on', assignee_id: ids.dev })).data;
  await dev.post(`/work-packages/${w.id}/timer`, { action: 'start' });
  run("UPDATE wp_timers SET run_started_at = ? WHERE wp_id = ? AND state = 'running'", new Date(Date.now() - 1800 * 1000).toISOString(), w.id);
  // reassigned to admin: dev's timer stops and dev's half hour is recorded
  await admin.patch(`/work-packages/${w.id}`, { assignee_id: me.id });
  let d = (await admin.get(`/work-packages/${w.id}`)).data;
  assert.equal(d.timer, null, 'the timer now follows the new assignee (who has not started one)');
  assert.deepEqual(d.spent_by.map(x => [x.user_id, x.hours]), [[ids.dev, 0.5]]);
  assert.equal((await dev.post(`/work-packages/${w.id}/timer`, { action: 'start' })).status, 403, 'the previous assignee cannot start it any more');
  await admin.post(`/work-packages/${w.id}/timer`, { action: 'start' });
  d = (await dev.get(`/work-packages/${w.id}`)).data;
  assert.equal(d.timer.user_id, me.id); assert.equal(d.timer.state, 'running', 'everyone sees the new assignee\'s timer');
  // User Board: each person is credited with their own hours on the task, whoever holds it now
  run("UPDATE wp_timers SET run_started_at = ? WHERE wp_id = ? AND state = 'running'", new Date(Date.now() - 600 * 1000).toISOString(), w.id);
  const day = new Date(Date.now() - 1800 * 1000).toLocaleDateString('en-CA'), today = new Date().toLocaleDateString('en-CA');
  const ub = (await admin.get(`/user-board?sprint_id=0&from=${day}&to=${today}&project_id=${p.id}&all=1`)).data;
  const devRow = ub.users.find(u => u.id === ids.dev);
  assert.ok(devRow.hours >= 0.5, `previous assignee keeps their hours (${devRow.hours})`);
  assert.ok(ub.sessions.some(x => x.user_id === ids.dev && x.wp_id === w.id), 'and the task shows in their work list');
  assert.ok(ub.users.find(u => u.id === me.id).hours > 0, 'the new assignee\'s running time counts for them');
});

test('sprints: selected tasks can go into any running sprint; their project joins it', async () => {
  const a = (await admin.post('/projects', { name: 'Sprint owner', identifier: 'SPOWN' })).data;
  const b = (await admin.post('/projects', { name: 'Joins later', identifier: 'SPJOIN' })).data;
  const today = new Date().toLocaleDateString('en-CA');
  const sp = (await admin.post('/sprints', { name: 'Shared run', start_date: today, end_date: today, project_ids: [a.id] })).data;
  const w1 = (await admin.post('/work-packages', { project_id: b.id, subject: 'from another project' })).data;
  const w2 = (await admin.post('/work-packages', { project_id: b.id, subject: 'and another' })).data;
  const r = await admin.patch('/work-packages-bulk', { ids: [w1.id, w2.id], changes: { sprint_id: sp.id } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await admin.get(`/work-packages/${w1.id}`)).data.sprint_id, sp.id);
  const list = (await admin.get('/sprints')).data.sprints;
  assert.ok(list.find(x => x.id === sp.id).project_ids.includes(b.id), 'the project joined the sprint');
});

test('fix long hours: every old way of saving timer hours is found, suggestions are right, only ticked rows change', async () => {
  const { run, get, all } = await import('../db.js');
  process.env.TIMER_CUTOFF_HOUR = '22';
  try {
    const p = (await admin.post('/projects', { name: 'Overnight', identifier: 'OVNT' })).data;
    let n = 0;
    // each case has its own person, so days don't add up. Times in UTC; parts = [day, hours]; timer = [start, seconds]
    const mk = async (from, to, parts, { comment = 'Work timer', secs, uid } = {}) => {
      const u = uid || run("INSERT INTO users(name, email, password_hash) VALUES(?,?,'x')", `Night ${++n}`, `night${n}@x.local`).id;
      const w = (await admin.post('/work-packages', { project_id: p.id, subject: `case ${n}` })).data;
      const ids = parts.map(([d, h]) => run('INSERT INTO time_entries(project_id, wp_id, user_id, spent_on, hours, activity, comment, created_at) VALUES(?,?,?,?,?,?,?,?)', p.id, w.id, u, d, h, 'Development', comment, to).id);
      const s = secs ?? (Date.parse(`${to.replace(' ', 'T')}Z`) - Date.parse(`${from.replace(' ', 'T')}Z`)) / 1000;
      if (comment !== 'note') run("INSERT INTO wp_timers(wp_id, user_id, project_id, state, started_at, seconds, stopped_at, hours, time_entry_id) VALUES(?,?,?,'stopped',?,?,?,?,?)", w.id, u, p.id, `${from.replace(' ', 'T')}.000Z`, s, `${to.replace(' ', 'T')}.000Z`, s / 3600, ids.at(-1));
      return { w: w.id, u };
    };
    const ist = await mk('2026-12-18 12:30:00', '2026-12-19 04:00:00', [['2026-12-18', 6], ['2026-12-19', 9.5]]);       // now: split at Indian midnight
    const utc = await mk('2026-12-16 12:30:00', '2026-12-17 04:00:00', [['2026-12-16', 11.5], ['2026-12-17', 4]]);       // 15-18 Dec: split at the server's midnight
    const old = await mk('2026-12-11 08:00:00', '2026-12-14 06:00:00', [['2026-12-11', 24], ['2026-12-11', 24], ['2026-12-11', 22]]); // to 15 Dec: 70 h on the start day
    const pau = await mk('2026-12-11 08:00:00', '2026-12-14 06:00:00', [['2026-12-11', 24], ['2026-12-11', 1]], { secs: 25 * 3600 }); // 25 h with pauses
    const late = await mk('2026-12-18 17:30:00', '2026-12-19 04:00:00', [['2026-12-18', 1], ['2026-12-19', 9.5]]);        // 11 PM start: until 2 AM
    const bit = await mk('2026-12-18 14:30:00', '2026-12-18 17:15:00', [['2026-12-18', 2.75]]);                           // stopped 10:45 PM
    const day = await mk('2026-12-18 05:30:00', '2026-12-18 08:30:00', [['2026-12-18', 3]]);
    const m1 = await mk('2026-12-18 04:30:00', '2026-12-18 11:30:00', [['2026-12-18', 7]]);                                // two timers at the same time: 14 h
    const m2 = await mk('2026-12-18 04:30:00', '2026-12-18 11:30:00', [['2026-12-18', 7]], { uid: m1.u });
    const hand = await mk('', '2026-12-18 12:00:00', [['2026-12-18', 15]], { comment: 'note', secs: 0 });
    const list = async () => (await admin.get('/time-entries/overnight?limit=10')).data.rows;
    const rows = await list(); const row = (c) => rows.find(x => x.wp_id === c.w);
    const pick = (c) => [row(c).kind, row(c).hours, row(c).suggested, row(c).tick];
    assert.deepEqual(pick(ist), ['overnight', 15.5, 4, true]);
    assert.deepEqual(pick(utc), ['overnight', 15.5, 4, true]);
    assert.deepEqual(pick(old), ['overnight', 70, 8.5, true]);
    assert.deepEqual(pick(pau), ['paused', 25, 8.5, false]);
    assert.deepEqual(pick(late), ['overnight', 10.5, 3, true]);
    assert.deepEqual(pick(bit), ['overnight', 2.75, 2, false]);
    assert.deepEqual(pick(m1), ['day', 7, 4, false]); assert.equal(row(m2).day_total, 14);
    assert.equal(row(hand).by_hand, true); assert.equal(row(day), undefined, 'a normal day is not listed');
    const r = await admin.post('/time-entries/overnight', { limit: 10, items: [ist, utc, old, late].map(c => ({ key: row(c).key, hours: row(c).suggested })).concat([{ key: row(pau).key, hours: 12 }, { key: row(m1).key, hours: 2 }, { key: row(day)?.key || 'x', hours: 1 }]) });
    assert.equal(r.data.fixed, 6);
    const hours = (c) => all('SELECT spent_on, hours FROM time_entries WHERE wp_id = ? ORDER BY id', c.w).map(x => [x.spent_on, x.hours]);
    assert.deepEqual(hours(ist), [['2026-12-18', 4]]); assert.deepEqual(hours(utc), [['2026-12-16', 4]]);
    assert.deepEqual(hours(old), [['2026-12-11', 8.5]]); assert.deepEqual(hours(pau), [['2026-12-11', 12]]);
    assert.deepEqual(hours(late), [['2026-12-18', 1], ['2026-12-19', 2]]);
    assert.deepEqual(hours(bit), [['2026-12-18', 2.75]]); assert.deepEqual(hours(hand), [['2026-12-18', 15]]);
    const t = get('SELECT * FROM wp_timers WHERE wp_id = ?', old.w);
    assert.deepEqual([t.seconds, t.hours, t.stopped_at], [8.5 * 3600, 8.5, '2026-12-11T16:30:00.000Z']);
    assert.equal(JSON.parse(get("SELECT details FROM audit_log WHERE action = 'OVERNIGHT_TIME_CUT' AND entity_id = ?", old.w).details).entries.length, 3, 'old entries kept in the audit log');
    const again = (await list()).map(x => x.wp_id);
    for (const c of [ist, utc, old, late, m1, m2]) assert.ok(!again.includes(c.w), 'corrected ones are not listed again');
  } finally { process.env.TIMER_CUTOFF_HOUR = 'off'; }
});

test('work timer: 10 PM IST day cut-off pauses a running timer and counts hours only up to 10 PM', async () => {
  const { run, get, all } = await import('../db.js');
  const { cutoffFor, autoCutoff, istDay } = await import('../timers.js');
  process.env.TIMER_CUTOFF_HOUR = '22';
  try {
    // 18 Dec 2026, 20:30 IST = 15:00 UTC → paused at 22:00 IST (16:30 UTC)
    assert.equal(new Date(cutoffFor(Date.parse('2026-12-18T15:00:00Z'))).toISOString(), '2026-12-18T16:30:00.000Z');
    // resumed at 22:30 IST → runs until 02:00 IST on 19 Dec (20:30 UTC on 18 Dec)
    assert.equal(new Date(cutoffFor(Date.parse('2026-12-18T17:00:00Z'))).toISOString(), '2026-12-18T20:30:00.000Z');
    // resumed at 00:30 IST → also until 02:00 IST
    assert.equal(new Date(cutoffFor(Date.parse('2026-12-18T19:00:00Z'))).toISOString(), '2026-12-18T20:30:00.000Z');
    // resumed at 09:00 IST the next morning → as usual, until 22:00 IST that day
    assert.equal(new Date(cutoffFor(Date.parse('2026-12-19T03:30:00Z'))).toISOString(), '2026-12-19T16:30:00.000Z');
    assert.equal(istDay(Date.parse('2026-12-18T19:00:00Z')), '2026-12-19', 'after midnight IST is the next day');
    const p = (await admin.post('/projects', { name: 'Cut-off', identifier: 'CUTO' })).data;
    const me = (await admin.get('/auth/me')).data.user;
    const w = (await admin.post('/work-packages', { project_id: p.id, subject: 'left running', assignee_id: me.id })).data;
    await admin.post(`/work-packages/${w.id}/timer`, { action: 'start' });
    run("UPDATE wp_timers SET run_started_at = '2026-12-18T15:00:00.000Z', started_at = '2026-12-18T15:00:00.000Z' WHERE wp_id = ? AND state = 'running'", w.id);
    // the check runs the next morning: only 20:30 → 22:00 IST (1.5 h) is counted, on 18 Dec
    assert.ok(autoCutoff(Date.parse('2026-12-19T03:30:00Z'), { force: true }) >= 1); // (timers other tests left running are paused too)
    const t = get('SELECT * FROM wp_timers WHERE wp_id = ?', w.id);
    assert.equal(t.state, 'paused'); assert.equal(t.seconds, 5400); assert.equal(t.auto_paused_at, '2026-12-18T16:30:00.000Z');
    assert.deepEqual(all('SELECT spent_on, hours FROM time_entries WHERE wp_id = ?', w.id).map(x => [x.spent_on, x.hours]), [['2026-12-18', 1.5]]);
    const d = (await admin.get(`/work-packages/${w.id}`)).data;
    assert.deepEqual(d.spent_daily.map(x => [x.day, x.hours]), [['2026-12-18', 1.5]]);
    assert.equal(d.timer.auto_paused_at, '2026-12-18T16:30:00.000Z');
    // resuming starts a new stretch
    assert.equal((await admin.post(`/work-packages/${w.id}/timer`, { action: 'resume' })).data.timer.state, 'running');
  } finally { process.env.TIMER_CUTOFF_HOUR = 'off'; }
});

test('General project: exists for work outside projects, and everyone who can create tasks is a member', async () => {
  const list = (await dev.get('/projects')).data;
  const g = list.find(p => p.identifier === 'GEN');
  assert.ok(g, 'a team member sees General'); assert.equal(g.name, 'General');
  const w = await dev.post('/work-packages', { project_id: g.id, subject: 'Office printer setup' });
  assert.equal(w.status, 201, JSON.stringify(w.data));
  { const o = (await outsider.get('/projects')).data; assert.ok(!Array.isArray(o) || o.every(p => p.identifier !== 'GEN'), 'someone in no project does not get it'); }
});

test('timelines: off for roles until given, admin sees tasks with estimated and spent hours and totals', async () => {
  assert.equal((await dev.get('/timelines')).status, 403, 'off by default');
  const p = (await admin.post('/projects', { name: 'Timeline P', identifier: 'TLP' })).data;
  const me = (await admin.get('/auth/me')).data.user;
  const today = new Date(); const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const a = (await admin.post('/work-packages', { project_id: p.id, subject: 'on the calendar', estimated_hours: 4, start_date: iso, assignee_id: me.id })).data;
  await admin.post('/time-entries', { wp_id: a.id, hours: 1.5, spent_on: iso });
  for (const view of ['project', 'sprint', 'team']) assert.equal((await admin.get(`/timelines?view=${view}`)).status, 200);
  const t = (await admin.get(`/timelines?project_id=${p.id}`)).data;
  const row = t.tasks.find(x => x.id === a.id);
  assert.ok(row, 'task listed');
  assert.equal(row.estimated, 4); assert.equal(row.spent, 1.5); assert.equal(row.days[iso], 1.5);
  const tot = t.totals.find(x => x.project_id === p.id);
  assert.equal(tot.estimated, 4); assert.equal(tot.spent, 1.5);
});

test('user board: opens on the running Internal sprint; sprint capacity and utilization count the sprint\'s tasks', async () => {
  const p = (await admin.post('/projects', { name: 'Sprint Board P', identifier: 'SBP' })).data;
  const me = (await admin.get('/auth/me')).data.user;
  const d = (n) => { const x = new Date(); x.setDate(x.getDate() + n); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  const other = (await admin.post('/sprints', { name: 'SignOff sprint', start_date: d(-3), end_date: d(5), project_ids: [p.id] })).data;
  const internal = (await admin.post('/sprints', { name: 'Internal Sprint Test', start_date: d(-3), end_date: d(5), project_ids: [p.id] })).data;
  assert.ok(internal.id && other.id, JSON.stringify(internal));
  const a = (await admin.post('/work-packages', { project_id: p.id, subject: 'in sprint', assignee_id: me.id, sprint_id: internal.id })).data;
  const b = (await admin.post('/work-packages', { project_id: p.id, subject: 'other sprint', assignee_id: me.id, sprint_id: other.id })).data;
  await admin.post('/time-entries', { wp_id: a.id, hours: 3, spent_on: d(0) });
  await admin.post('/time-entries', { wp_id: b.id, hours: 5, spent_on: d(0) });
  const ub = (await admin.get('/user-board')).data;
  assert.equal(ub.default_sprint_id, internal.id, 'opens on the Internal sprint');
  assert.equal(ub.sprint_id, internal.id);
  const row = ub.users.find(u => u.id === me.id);
  assert.equal(row.sprint_hours, 3, 'only the sprint\'s tasks');
  assert.ok(row.sprint_capacity > 0 && row.sprint_capacity_total >= row.sprint_capacity);
  const all = (await admin.get('/user-board?sprint_id=0&from=' + d(0))).data;
  assert.equal(all.sprint_id, null);
  assert.ok(all.users.find(u => u.id === me.id).hours >= 8, 'all sprints: every hour that day');
});

test('leave: people add their own, week off days skipped, capacity on the User Board and Task Board leaves it out', async () => {
  const me = (await admin.get('/auth/me')).data.user;
  const devMe = (await dev.get('/auth/me')).data.user;
  // a Monday–Sunday week in the future: 5 working days
  const base = new Date(); base.setDate(base.getDate() + 14 + ((8 - base.getDay()) % 7));
  const iso = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  const mon = iso(base); const sun = (() => { const x = new Date(base); x.setDate(x.getDate() + 6); return iso(x); })();
  let r = await dev.post('/leaves', { from: mon, to: sun, type: 'Planned' });
  assert.equal(r.status, 201, JSON.stringify(r.data)); assert.equal(r.data.days, 5, 'Sat and Sun skipped');
  assert.equal((await dev.post('/leaves', { user_id: me.id, from: mon })).status, 403, 'not for someone else');
  assert.equal((await admin.post('/leaves', { user_id: devMe.id, from: mon, portion: 'half', type: 'Sick' })).status, 201, 'admin can, and it replaces the day');
  const list = (await dev.get(`/leaves?from=${mon}&to=${sun}`)).data.leaves.filter(l => l.user_id === devMe.id);
  assert.equal(list.length, 5); assert.equal(list.find(l => l.day === mon).portion, 0.5);
  // a sprint over that week: dev's sprint hours = (5 − 4.5) × 8
  const p = (await admin.post('/projects', { name: 'Leave P', identifier: 'LVP' })).data;
  await admin.post(`/projects/${p.id}/members`, { user_id: devMe.id, role_id: (await admin.get('/meta')).data.roles?.[0]?.id || 1 });
  const s = (await admin.post('/sprints', { name: 'Leave week', start_date: mon, end_date: sun, project_ids: [p.id] })).data;
  await admin.post('/work-packages', { project_id: p.id, subject: 'x', assignee_id: devMe.id, sprint_id: s.id });
  const cap = (await admin.get(`/sprints/capacity?sprint_id=${s.id}`)).data;
  const row = cap.rows.find(x => x.id === devMe.id);
  assert.equal(row.leave_days, 4.5); assert.equal(row.sprint_hours, 4, JSON.stringify(row));
  const ub = (await admin.get(`/user-board?sprint_id=${s.id}&all=1`)).data;
  const u = ub.users.find(x => x.id === devMe.id);
  assert.equal(u.sprint_leave_days, 4.5); assert.equal(u.sprint_capacity_total, 4);
  // removing
  const one = list.find(l => l.day !== mon);
  assert.equal((await dev.del(`/leaves/${one.id}`)).status, 200);
});

test('attendance: using the app marks a person present for the day; leave only for product team members', async () => {
  const devMe = (await dev.get('/auth/me')).data.user;
  await dev.get('/projects');
  const t = new Date(); const day = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
  const r = (await admin.get(`/leaves?from=${day}&to=${day}`)).data;
  assert.ok(r.present.some(p => p.user_id === devMe.id && p.day === day), 'dev present today');
  assert.ok(Array.isArray(r.teams));
  const { run } = await import('../db.js');
  const lone = run("INSERT INTO users(name, email, password_hash, status) VALUES('No Team', 'noteam@example.com', 'x', 'active')").id;
  const res = await admin.post('/leaves', { user_id: lone, from: day });
  assert.equal(res.status, 400, 'not in a product team');
});

test('user board: Absent = leave days × daily capacity in the dates', async () => {
  const devMe = (await dev.get('/auth/me')).data.user;
  const base = new Date(); base.setDate(base.getDate() + 40); while (base.getDay() !== 1) base.setDate(base.getDate() + 1);
  const iso = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  const mon = iso(base); const tue = (() => { const x = new Date(base); x.setDate(x.getDate() + 1); return iso(x); })();
  const r1 = await dev.post('/leaves', { from: mon }); assert.equal(r1.status, 201, JSON.stringify(r1.data));
  const r2 = await dev.post('/leaves', { from: tue, portion: 'half' }); assert.equal(r2.status, 201, JSON.stringify(r2.data));
  const ub = (await admin.get(`/user-board?sprint_id=0&from=${mon}&to=${tue}&all=1`)).data;
  const u = ub.users.find(x => x.id === devMe.id);
  assert.equal(u.absent_days, 1.5); assert.equal(u.absent_hours, 1.5 * u.capacity);
});

test('trash: a deleted task is kept with everything on it, can be restored, and expires after 30 days', async () => {
  const { get, all, run } = await import('../db.js');
  const { purgeExpired } = await import('../trash.js');
  const me = (await admin.get('/auth/me')).data.user;
  const p = (await admin.post('/projects', { name: 'Trash P', identifier: 'TRS' })).data;
  const parent = (await admin.post('/work-packages', { project_id: p.id, subject: 'Parent', assignee_id: me.id })).data;
  const child = (await admin.post('/work-packages', { project_id: p.id, subject: 'Child', parent_id: parent.id })).data;
  await admin.post(`/work-packages/${parent.id}/comments`, { notes: 'keep me' });
  await admin.post(`/work-packages/${parent.id}/relations`, { to_id: child.id, type: 'relates' });
  const fd = new FormData(); fd.append('container_type', 'wp'); fd.append('container_id', String(parent.id)); fd.append('file', new Blob(['x']), 'a.pdf');
  assert.equal((await admin.post('/attachments', fd)).status, 201);
  const te = run("INSERT INTO time_entries(project_id, wp_id, user_id, spent_on, hours) VALUES(?,?,?,date('now'),1.5)", p.id, parent.id, me.id).id;
  const before = (await admin.get(`/work-packages/${parent.id}`)).data;
  assert.equal((await dev.get('/trash')).data.rows.length, 0, 'no delete permission: nothing listed');
  const del = await admin.del(`/work-packages/${parent.id}`); assert.equal(del.status, 200);
  assert.equal((await admin.get(`/work-packages/${parent.id}`)).status, 404);
  assert.equal(get('SELECT parent_id FROM work_packages WHERE id = ?', child.id).parent_id, null);
  const row = (await admin.get('/trash')).data.rows.find(t => t.key === before.key);
  assert.equal(row.days_left, 30); assert.equal(row.deleted_by_name, me.name);
  const next = (await admin.post('/work-packages', { project_id: p.id, subject: 'Next' })).data;
  assert.notEqual(next.key, before.key, 'its number is not used again');
  assert.equal((await dev.post(`/trash/${row.id}/restore`, {})).status, 403);
  assert.equal((await admin.post(`/trash/${row.id}/restore`, {})).status, 200);
  const back = (await admin.get(`/work-packages/${parent.id}`)).data;
  assert.equal(back.key, before.key); assert.equal(back.assignee_id, me.id); assert.equal(back.updated_at, before.updated_at);
  assert.ok(back.journals.some(j => j.notes === 'keep me')); assert.equal(back.attachments.length, 1); assert.equal(back.children.length, 1);
  assert.equal(back.relations.length, before.relations.length); assert.equal(back.stages.length, before.stages.length); assert.equal(back.spent_hours, 1.5);
  assert.equal(get('SELECT wp_id FROM time_entries WHERE id = ?', te).wp_id, parent.id);
  assert.equal((await admin.post(`/trash/${row.id}/restore`, {})).status, 404, 'only once');
  // expires
  await admin.del(`/work-packages/${parent.id}`);
  const stored = get("SELECT stored_name FROM attachments WHERE container_type = 'wp' AND container_id = ?", parent.id).stored_name;
  const file = path.join(tmp, 'uploads', stored); assert.ok(fs.existsSync(file));
  run("UPDATE trash SET deleted_at = datetime('now', '-29 days')"); assert.equal(purgeExpired().removed, 0);
  run("UPDATE trash SET deleted_at = datetime('now', '-31 days') WHERE wp_id = ?", parent.id); assert.equal(purgeExpired().removed, 1);
  assert.ok(!fs.existsSync(file)); assert.equal(all('SELECT id FROM attachments WHERE container_id = ? AND container_type = ?', parent.id, 'wp').length, 0);
  // delete forever: administrators only
  await admin.del(`/work-packages/${next.id}`);
  const n = (await admin.get('/trash')).data.rows.find(t => t.key === next.key);
  assert.equal((await dev.del(`/trash/${n.id}`)).status, 403);
  assert.equal((await admin.del(`/trash/${n.id}`)).status, 200);
});

test('ticket category: General by default (email too), or a project; changing it is logged', async () => {
  const { get } = await import('../db.js');
  const { ingestEmail } = await import('../routes/tickets.js');
  const gen = get("SELECT id FROM projects WHERE identifier = 'GEN'").id;
  const p = (await admin.post('/projects', { name: 'Cat P', identifier: 'CATP' })).data;
  const raise = async (c, body) => { const fd = new FormData(); for (const [k, v] of Object.entries(body)) fd.append(k, String(v)); return c.post('/tickets/raise', fd); };
  const a = await raise(admin, { description: 'no category', project_id: '' }); assert.equal(a.status, 201, JSON.stringify(a.data));
  assert.equal(get('SELECT project_id FROM tickets WHERE ticket_no = ?', a.data.ticket_no).project_id, gen);
  const b = await raise(admin, { description: 'about a project', project_id: p.id });
  assert.equal(get('SELECT project_id FROM tickets WHERE ticket_no = ?', b.data.ticket_no).project_id, p.id);
  assert.equal((await raise(outsider, { description: 'x', project_id: p.id })).status >= 400, true, 'not a project they cannot see');
  const m = ingestEmail({ fromEmail: 'someone@else.com', fromName: 'S', subject: 'By mail', text: 'hello', rawText: 'hello', messageId: '<cat-1@x>', headers: {}, references: [], attachments: [] });
  assert.equal(m.action, 'created', JSON.stringify(m)); assert.equal(get('SELECT project_id FROM tickets WHERE ticket_no = ?', m.ticket_no).project_id, gen);
  const no = b.data.ticket_no;
  let t = (await admin.get(`/tickets/${no}`)).data; assert.equal(t.ticket.category_name, 'Cat P'); assert.equal(t.options.categories[0].name, 'General');
  assert.equal((await admin.patch(`/tickets/${no}`, { project_id: gen })).status, 200);
  t = (await admin.get(`/tickets/${no}`)).data; assert.equal(t.ticket.category_name, 'General');
  assert.ok(t.messages.some(m => m.body === 'Category changed from Cat P to General'));
  assert.ok((await admin.get('/ticket-board?card=total')).data.rows.find(x => x.ticket_no === no).category_name === 'General');
});

test('forgot password: emailed link, one use, 30 minutes; same answer for unknown emails; administrators can send one', async () => {
  const net = await import('node:net');
  const { get, run, setSetting, getSetting } = await import('../db.js');
  const { saveMailConfig, mailConfig } = await import('../mailer.js');
  const mails = [];
  const smtp = net.createServer((s) => {
    let buf = ''; let data = null; s.write('220 test\r\n'); s.on('error', () => {});
    s.on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\r\n')) >= 0;) {
        const l = buf.slice(0, i); buf = buf.slice(i + 2);
        if (data) { if (l === '.') { mails.push(data.join('\n')); data = null; s.write('250 ok\r\n'); } else data.push(l); }
        else if (/^DATA/i.test(l)) { data = []; s.write('354 go\r\n'); } else if (/^QUIT/i.test(l)) s.end('221 bye\r\n'); else s.write('250 ok\r\n');
      }
    });
  }).listen(0, '127.0.0.1');
  await new Promise(r => smtp.once('listening', r));
  const before = mailConfig(); const site = getSetting('site_url', '');
  const wait = async (f) => { for (let i = 0; i < 100 && !f(); i++) await new Promise(r => setTimeout(r, 20)); return f(); };
  const links = () => mails.filter(m => /Reset your password/.test(m)).map(m => m.replace(/=\n/g, '').replace(/=3D/g, '=').match(/(\S+)\/reset-password#([\w-]+)/));
  try {
    const guest = client();
    saveMailConfig({}); assert.equal((await guest.post('/auth/forgot', { email: 'reset@example.com' })).status, 400, 'email is off');
    saveMailConfig({ main: { host: '127.0.0.1', port: smtp.address().port, from: 'a@example.com' } }); setSetting('site_url', 'https://tracker.example.com');
    assert.equal((await guest.get('/setup-status')).data.canReset, true);
    const uid = (await admin.post('/admin/users', { name: 'Reset Me', email: 'reset@example.com', password: 'old-pass-1' })).data.id;
    run('UPDATE users SET must_change_password = 0 WHERE id = ?', uid);
    const old = client(); assert.equal((await old.post('/auth/login', { email: 'reset@example.com', password: 'old-pass-1' })).status, 200);
    const a = await guest.post('/auth/forgot', { email: 'Reset@example.com' }); const b = await guest.post('/auth/forgot', { email: 'nobody@example.com' });
    assert.equal(a.status, 200); assert.deepEqual(a.data, b.data);
    assert.ok(await wait(() => links().length === 1));
    const [, origin, first] = links()[0]; assert.equal(origin, 'https://tracker.example.com');
    assert.equal(get('SELECT COUNT(*) AS n FROM password_resets WHERE token_hash = ?', first).n, 0, 'the code itself is not stored');
    // a newer link replaces the older one
    await guest.post('/auth/forgot', { email: 'reset@example.com' }); assert.ok(await wait(() => links().length === 2));
    const token = links()[1][2];
    assert.equal((await guest.post('/auth/reset-check', { token: first })).status, 400);
    assert.equal((await guest.post('/auth/reset-check', { token })).data.email, 'reset@example.com');
    assert.equal((await guest.post('/auth/reset', { token, password: 'short' })).status, 400);
    assert.equal((await guest.post('/auth/reset', { token, password: 'new-pass-1' })).status, 200);
    assert.equal((await guest.post('/auth/reset', { token, password: 'again-pass-1' })).status, 400, 'one use');
    assert.equal((await old.get('/auth/me')).status, 401, 'signed out everywhere');
    assert.equal((await client().post('/auth/login', { email: 'reset@example.com', password: 'old-pass-1' })).status, 401);
    assert.equal((await client().post('/auth/login', { email: 'reset@example.com', password: 'new-pass-1' })).status, 200);
    assert.ok(await wait(() => mails.some(m => /Your password was changed/.test(m))));
    // the third in 15 minutes is sent, the fourth is not
    await guest.post('/auth/forgot', { email: 'reset@example.com' }); assert.ok(await wait(() => links().length === 3));
    await guest.post('/auth/forgot', { email: 'reset@example.com' }); await new Promise(r => setTimeout(r, 150)); assert.equal(links().length, 3);
    // expired, or the account is locked
    run("UPDATE password_resets SET expires_at = datetime('now', '-1 minute')");
    assert.equal((await guest.post('/auth/reset', { token: links()[2][2], password: 'late-pass-1' })).status, 400);
    // administrators
    assert.equal((await dev.post(`/admin/users/${uid}/reset-link`, {})).status, 403);
    assert.equal((await admin.post(`/admin/users/${uid}/reset-link`, {})).status, 200); assert.equal(links().length, 4);
    assert.equal((await admin.get('/admin/users')).data.find(u => u.id === uid).can_email_reset, true);
    run("UPDATE users SET status = 'locked' WHERE id = ?", uid);
    assert.equal((await guest.post('/auth/reset', { token: links()[3][2], password: 'lock-pass-1' })).status, 400);
    assert.equal((await admin.post(`/admin/users/${uid}/reset-link`, {})).status, 400);
    assert.equal((await admin.post(`/admin/users/${ids.dev}/reset-link`, {})).status, 400, 'placeholder address (.local)');
  } finally { saveMailConfig(before); setSetting('site_url', site); smtp.close(); }
});
