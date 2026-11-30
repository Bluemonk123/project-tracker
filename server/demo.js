// Fills an empty database with sample people, projects, tasks and meetings so you can try the app.
// Usage: npm run demo
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { get, all, run, tx, hashPassword, UPLOAD_DIR } from './db.js';
import { setPosition } from './positions.js';
import { CATALOG } from './techinfo.js';

if (get('SELECT COUNT(*) AS n FROM projects').n > 0) {
  console.log('The database already has projects, so demo data was not added.');
  process.exit(0);
}

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); };
// (older role names used below map to the one role list)
const ROLE_NAME = { Developer: 'Backend Developer', 'Team lead': 'Backend Developer', 'QA / Tester': 'Functional Testing', 'Product manager': 'Product Manager' };
const role = (name) => get("SELECT id FROM roles WHERE name = ? AND scope = 'project'", ROLE_NAME[name] || name)?.id ?? null;
// older status names (from before the six stages) still work here
const OLD = { 'In progress': 'In Develop', 'On hold': 'In Develop', 'In review': 'In Testing', Tested: 'In Testing', 'To do': 'New', 'In specification': 'In Design', 'In design': 'In Design', 'In testing': 'In Testing', Done: 'Closed' };
const status = (name) => get('SELECT id FROM statuses WHERE name = ?', OLD[name] || name).id;
const type = (name) => get('SELECT id FROM types WHERE name = ?', name).id;
const prio = (name) => get("SELECT id FROM priorities WHERE name = ? OR name LIKE '% - ' || ?", name, name).id;
const PASSWORD = 'demo12345';

tx(() => {
  let adminId = get('SELECT id FROM users WHERE is_admin = 1 ORDER BY id LIMIT 1')?.id;
  if (!adminId) {
    adminId = run('INSERT INTO users(name, email, password_hash, is_admin, job_title) VALUES(?,?,?,?,?)',
      'Office Admin', 'admin@office.local', hashPassword(PASSWORD), 1, 'Administrator').id;
  }
  const people = [
    ['Priya Sharma', 'priya@office.local', 'Product Manager', 'Delivery manager', 1],
    ['Rahul Verma', 'rahul@office.local', 'Backend Developer', 'Senior developer'],
    ['Anita Desai', 'anita@office.local', 'Frontend Developer', 'Frontend developer'],
    ['Vikram Singh', 'vikram@office.local', 'Backend Developer', 'Backend developer'],
    ['Meera Iyer', 'meera@office.local', 'Functional Testing', 'QA engineer'],
    ['Karan Mehta', 'karan@office.local', 'Frontend Developer', 'Mobile developer'],
    ['Sneha Kapoor', 'sneha@office.local', 'Business Analyst', 'Business analyst'],
    ['Arjun Nair', 'arjun@office.local', 'Project Manager', 'Project manager'],
  ];
  const u = {};
  for (const [name, email, r, title, allProjects = 0] of people) {
    u[name.split(' ')[0]] = run('INSERT INTO users(name, email, password_hash, role_ids, all_projects, job_title) VALUES(?,?,?,?,?,?)',
      name, email, hashPassword(PASSWORD), JSON.stringify([role(r)].filter(Boolean)), allProjects, title).id;
  }
  const team = (name, lead, members) => {
    const id = run('INSERT INTO teams(name, description, lead_id) VALUES(?,?,?)', name, null, u[lead]).id;
    for (const m of members) run('INSERT OR IGNORE INTO team_members(team_id, user_id) VALUES(?,?)', id, u[m]);
    return id;
  };
  team('Web team', 'Rahul', ['Rahul', 'Anita', 'Vikram']);
  team('Mobile team', 'Karan', ['Karan', 'Anita']);
  team('Quality', 'Meera', ['Meera']);

  const projects = [
    { name: 'Customer Portal', key: 'CRM', color: '#0070C0', status: 'on_track', manager: 'Priya',
      desc: 'Self-service portal where customers raise requests, track orders and download invoices.',
      members: [['Rahul', 'Team lead'], ['Anita', 'Developer'], ['Vikram', 'Developer'], ['Meera', 'QA / Tester'], ['Sneha', 'Developer']],
      customer: 'Northwind Retail Pvt Ltd',
      roles: [['Customer', 'Raises requests, tracks orders, downloads invoices'], ['Support agent', 'Answers and closes customer requests'], ['Branch manager', 'Sees requests and orders for their branch'], ['Administrator', 'Manages users, settings and content']],
      docs: ['01', '02', '03', '05'],
      board: { live_version: '1.4', live_phase: '1', customer_demo: 'Yes', customer_approval: 'Pending', customer_interaction: 'Yes',
        customer_details: { contact_person: 'Rohan Mehta', designation: 'IT Head', email: 'rohan@northwind.example', phone: '+91 98200 00000' },
        hosting: { staging: 'https://staging.portal.northwind.example', production: 'https://portal.northwind.example' },
        repository: { staging: 'https://github.com/example/portal/tree/staging', production: 'https://github.com/example/portal' },
        environments: ['localhost', 'staging', 'production'] } },
    { name: 'HR Management System', key: 'HRMS', color: '#33B014', status: 'at_risk', manager: 'Priya',
      desc: 'Leave, attendance and payroll inputs for all employees.', status_explanation: 'Payroll integration is waiting on the vendor API.',
      members: [['Vikram', 'Team lead'], ['Rahul', 'Developer'], ['Meera', 'QA / Tester'], ['Sneha', 'Developer']],
      customer: 'Internal (Human Resources)',
      roles: [['Employee', 'Applies for leave, marks attendance'], ['Reporting manager', 'Approves leave and regularisation'], ['HR executive', 'Maintains employee records and payroll inputs']],
      docs: ['01', '02'],
      board: { customer_demo: 'Scheduled', customer_approval: 'Pending', customer_interaction: 'Pending', environments: ['localhost', 'staging'],
        hosting: { staging: 'http://hrms-test.office.local', production: '' }, repository: { staging: '', production: '' } } },
    { name: 'Field Sales App', key: 'SALES', color: '#F39219', status: 'on_track', manager: 'Priya',
      desc: 'Android and iOS app for the field sales team: visits, orders and offline sync.',
      members: [['Karan', 'Team lead'], ['Anita', 'Developer'], ['Meera', 'QA / Tester']],
      customer: 'Orbit Beverages Ltd',
      roles: [['Sales representative', 'Plans visits and books orders, offline'], ['Area sales manager', 'Approves discounts, sees team performance']],
      docs: ['01'],
      board: { customer_demo: 'In Process', customer_approval: 'No', customer_interaction: 'Yes', environments: ['localhost'] } },
  ];

  for (const p of projects) {
    const pid = run(`INSERT INTO projects(name, identifier, description, color, status, status_explanation, manager_id, start_date, end_date, created_by)
                     VALUES(?,?,?,?,?,?,?,?,?,?)`, p.name, p.key, p.desc, p.color, p.status, p.status_explanation || null, u[p.manager], day(-45), day(75), adminId).id;
    run('UPDATE projects SET customer_name = ?, description = ? WHERE id = ?', p.customer,
      `${p.desc}\n\n**Goals**\n- Go live by the target end date\n- Replace the current manual process\n- Keep support requests answered within one working day`, pid);
    p.roles.forEach(([name, d], i) => run(`INSERT INTO project_customer_roles(project_id, name, description, pain_points, challenges, touch_points, position)
        VALUES(?,?,?,?,?,?,?)`, pid, name, d, i === 0 ? 'Has to phone or email to find out where an order is.' : null,
        i === 0 ? 'Uses the portal mostly on a phone, often on slow mobile data.' : null, i === 0 ? 'Order confirmation email, portal home page, WhatsApp updates' : null, i));
    run('UPDATE projects SET board_data = ? WHERE id = ?', JSON.stringify(p.board), pid);
    const DOC_NAMES = { '01': 'Product Overview', '02': 'Business Requirements', '03': 'Personas and Journeys', '05': 'Technical Architecture' };
    for (const slot of p.docs) {
      const stored = crypto.randomBytes(16).toString('hex');
      const body = `${p.name}\n${slot} ${DOC_NAMES[slot]}\n\nSample document created with the demo data.\n`;
      fs.writeFileSync(path.join(UPLOAD_DIR, stored), body);
      run(`INSERT INTO attachments(container_type, container_id, project_id, filename, stored_name, content_type, size, uploaded_by, doc_slot, created_at)
           VALUES('project',?,?,?,?,?,?,?,?,datetime('now', ?))`, pid, pid, `${p.key}-${slot}-${DOC_NAMES[slot].replace(/ /g, '-')}.txt`, stored, 'text/plain',
        Buffer.byteLength(body), u[p.manager], slot, `-${Number(slot) + 2} days`);
    }
    if (p.key === 'CRM') {
      for (const [ver, days] of [['1.3.0', 40], ['1.4.0', 12]]) {
        const rn = run(`INSERT INTO project_release_notes(project_id, name, version, created_by, created_at) VALUES(?,?,?,?,datetime('now', ?))`,
          pid, 'Release notes', ver, u[p.manager], `-${days} days`).id;
        const stored = crypto.randomBytes(16).toString('hex');
        const body = `${p.name} release ${ver}\n\nSample release notes created with the demo data.\n`;
        fs.writeFileSync(path.join(UPLOAD_DIR, stored), body);
        run(`INSERT INTO attachments(container_type, container_id, project_id, filename, stored_name, content_type, size, uploaded_by, doc_slot, created_at)
             VALUES('project',?,?,?,?,?,?,?,?,datetime('now', ?))`, pid, pid, `CRM-release-notes-${ver}.txt`, stored, 'text/plain', Buffer.byteLength(body), u[p.manager], `rn:${rn}`, `-${days} days`);
      }
    }
    run('INSERT INTO project_members(project_id, user_id, role_id) VALUES(?,?,?)', pid, adminId, role('Product manager'));
    run('INSERT OR IGNORE INTO project_members(project_id, user_id, role_id) VALUES(?,?,?)', pid, u[p.manager], role('Product manager'));
    for (const [m, r] of p.members) run('INSERT OR IGNORE INTO project_members(project_id, user_id, role_id) VALUES(?,?,?)', pid, u[m], role(r));
    // Key people: CRM fully mapped, HRMS has a broken AM link and no BA, SALES has a broken BA link
    setPosition(pid, 'PM', [u[p.manager]], adminId);
    setPosition(pid, 'AM', [u.Arjun], adminId);
    if (p.key === 'HRMS') setPosition(pid, 'AM', [], adminId);
    if (p.key !== 'HRMS') setPosition(pid, 'BA', [u.Sneha], adminId);
    if (p.key === 'SALES') setPosition(pid, 'BA', [], adminId);
    setPosition(pid, 'DT', p.members.filter(([m, r]) => m !== 'Sneha' && ['Developer', 'Team lead'].includes(r)).map(([m]) => u[m]), adminId);
    const v1 = run('INSERT INTO versions(project_id, name, status, start_date, due_date) VALUES(?,?,?,?,?)', pid, 'Sprint 7', 'open', day(-7), day(7)).id;
    const v2 = run('INSERT INTO versions(project_id, name, status, start_date, due_date) VALUES(?,?,?,?,?)', pid, 'Release 2.0', 'open', day(8), day(40)).id;
    run('INSERT INTO versions(project_id, name, description, status, start_date, due_date) VALUES(?,?,?,?,?,?)', pid, 'Release 1.4', 
      '## What is new\n- Faster search across requests and orders\n- Download invoices as PDF\n\n## Fixed\n- Login no longer times out on slow connections', 'closed', day(-30), day(-12));

    let n = 0;
    const wp = (o) => {
      n++;
      const id = run(`INSERT INTO work_packages(project_id, number, type_id, subject, description, status_id, priority_id, assignee_id, responsible_id,
                      author_id, parent_id, version_id, start_date, due_date, estimated_hours, done_ratio, position)
                      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        pid, n, type(o.type || 'Task'), o.subject, o.desc || null, status(o.status || 'New'), prio(o.prio || 'Normal'),
        o.to ? u[o.to] : null, u[p.manager], u[p.manager], o.parent || null, o.version === 2 ? v2 : v1,
        o.start != null ? day(o.start) : null, o.due != null ? day(o.due) : null, o.est || null, o.done || 0, n).id;
      run('INSERT INTO journals(wp_id, user_id, changes, created_at) VALUES(?,?,?,datetime(\'now\', ?))', id, u[p.manager], JSON.stringify({ created: [null, true] }), `-${10 - Math.min(n, 9)} days`);
      run('INSERT OR IGNORE INTO wp_watchers(wp_id, user_id) VALUES(?,?)', id, u[p.manager]);
      if (o.to) run('INSERT OR IGNORE INTO wp_watchers(wp_id, user_id) VALUES(?,?)', id, u[o.to]);
      // designer / developer / tester, and the stage it has been in since it was created
      if (o.type !== 'Milestone') run('UPDATE work_packages SET designer_id = ?, developer_id = ?, tester_id = ? WHERE id = ?', u[dev2], u[dev1], u[qa], id);
      const stage = get('SELECT s.board_column FROM statuses s JOIN work_packages w ON w.status_id = s.id WHERE w.id = ?', id).board_column;
      run(`INSERT INTO wp_stages(wp_id, stage, user_id, entered_at) VALUES(?,?,?,datetime('now', ?))`, id, stage, u[p.manager], `-${10 - Math.min(n, 9)} days`);
      return id;
    };
    const dev1 = p.members[0][0], dev2 = p.members[1][0], qa = p.members.find(m => m[1] === 'QA / Tester')[0];
    const r1 = wp({ type: 'Requirement', subject: 'User sign-in and password reset', status: 'Done', start: -30, due: -20, done: 100,
      desc: '## Goal\nUsers sign in with email and password, and can reset a forgotten password by email.\n\n## Acceptance\n- Lock account after 5 failed tries\n- Reset link valid for 30 minutes' });
    wp({ subject: 'Design sign-in screens', to: dev2, status: 'Done', start: -28, due: -24, est: 8, done: 100, parent: r1 });
    wp({ subject: 'Sign-in API and session handling', to: dev1, status: 'Done', start: -26, due: -21, est: 12, done: 100, parent: r1 });
    const r2 = wp({ type: 'Requirement', subject: 'Dashboard with key numbers', status: 'In progress', start: -10, due: 6, prio: 'High',
      desc: 'Landing page after sign-in showing open items, recent activity and alerts.' });
    const t1 = wp({ subject: 'Dashboard layout and widgets', to: dev2, status: 'In progress', start: -6, due: 2, est: 16, done: 60, parent: r2, prio: 'High' });
    const t2 = wp({ subject: 'Aggregation queries for dashboard', to: dev1, status: 'In review', start: -8, due: -1, est: 10, done: 90, parent: r2 });
    wp({ type: 'Bug', subject: 'Totals show wrong value after midnight', to: dev1, status: 'To do', start: 0, due: 1, prio: 'Immediate', est: 3, parent: r2 });
    wp({ subject: 'Test dashboard on slow networks', to: qa, status: 'New', start: 3, due: 6, est: 6, parent: r2 });
    const r3 = wp({ type: 'Requirement', subject: 'Export reports to Excel', status: 'In specification', start: 8, due: 30, version: 2 });
    wp({ type: 'Feature', subject: 'Excel export service', to: dev1, status: 'New', start: 10, due: 20, est: 14, parent: r3, version: 2 });
    wp({ type: 'Feature', subject: 'Download button on every report', to: dev2, status: 'New', start: 18, due: 24, est: 5, parent: r3, version: 2 });
    wp({ type: 'Bug', subject: 'Session expires too early on Safari', to: dev2, status: 'On hold', start: -12, due: -3, prio: 'High', est: 4 });
    wp({ subject: 'Write deployment checklist', to: qa, status: 'To do', start: 1, due: 4, est: 2 });
    wp({ type: 'Milestone', subject: 'Sprint 7 demo', start: 7, due: 7 });
    wp({ type: 'Milestone', subject: 'Release 2.0 go-live', start: 40, due: 40, version: 2 });
    run('INSERT INTO wp_relations(from_id, to_id, type) VALUES(?,?,?)', t2, t1, 'precedes');
    // A full design → develop → test history, including one return from testing
    run('DELETE FROM wp_stages WHERE wp_id = ?', t2);
    const hist = [['new', p.manager, -12], ['design', dev2, -11.5], ['develop', dev1, -9], ['testing', dev1, -5], ['develop', qa, -4], ['testing', dev1, -2.6]];
    hist.forEach(([st, who, d], i) => run(`INSERT INTO wp_stages(wp_id, stage, user_id, entered_at, left_at) VALUES(?,?,?,datetime('now', ?),
        CASE WHEN ? IS NULL THEN NULL ELSE datetime('now', ?) END)`, t2, st, u[who], `${d * 24} hours`, hist[i + 1] ? 1 : null, hist[i + 1] ? `${hist[i + 1][2] * 24} hours` : null));
    run('UPDATE work_packages SET assignee_id = ? WHERE id = ?', u[qa], t2);
    run('UPDATE projects SET wp_seq = ? WHERE id = ?', n, pid);

    // time entries for the last 10 working days
    for (let d = -10; d <= 0; d++) {
      const date = new Date(); date.setDate(date.getDate() + d);
      if (date.getDay() === 0 || date.getDay() === 6) continue;
      for (const [m] of p.members.slice(0, 3)) {
        const activity = m === qa ? 'Testing' : m === dev2 && d <= -9 ? 'Design' : 'Development';
        run('INSERT INTO time_entries(project_id, wp_id, user_id, spent_on, hours, activity) VALUES(?,?,?,?,?,?)',
          pid, d > -5 ? t1 : t2, u[m], iso(date), [2, 3, 4, 2.5][Math.abs(d) % 4], activity);
      }
    }

    // daily stand-ups (weekdays, 2 weeks) and a weekly review
    const memberIds = all('SELECT user_id FROM project_members WHERE project_id = ?', pid).map(x => x.user_id);
    const series = `demo-${p.key}-daily`;
    for (let d = -3; d <= 10; d++) {
      const date = new Date(); date.setDate(date.getDate() + d);
      if (date.getDay() === 0 || date.getDay() === 6) continue;
      const mid = run(`INSERT INTO meetings(project_id, series_id, title, kind, starts_at, duration_minutes, location, status, created_by)
                       VALUES(?,?,?,?,?,?,?,?,?)`, pid, series, `${p.key} daily stand-up`, 'daily', `${iso(date)} 10:00`, 15,
        'Conference room B', d < 0 ? 'closed' : 'open', u[p.manager]).id;
      for (const uid of memberIds) run('INSERT INTO meeting_participants(meeting_id, user_id, attended) VALUES(?,?,?)', mid, uid, d < 0 ? 1 : null);
      run('INSERT INTO meeting_agenda_items(meeting_id, title, position) VALUES(?,?,0)', mid, 'Round the table: yesterday, today, blockers');
      if (d < 0) {
        run('INSERT INTO standup_updates(meeting_id, user_id, yesterday, today, blockers) VALUES(?,?,?,?,?)', mid, u[dev1], 'Finished aggregation queries', 'Code review fixes', null);
        run('INSERT INTO standup_updates(meeting_id, user_id, yesterday, today, blockers) VALUES(?,?,?,?,?)', mid, u[dev2], 'Dashboard widgets', 'Charts and empty states', d === -1 ? 'Waiting for final icons from design' : null);
      }
    }
    const weekly = `demo-${p.key}-weekly`;
    for (const d of [-7, 0, 7, 14]) {
      const date = new Date(); date.setDate(date.getDate() + d - ((date.getDay() + 2) % 7)); // Fridays
      const mid = run(`INSERT INTO meetings(project_id, series_id, title, kind, starts_at, duration_minutes, location, status, created_by, minutes)
                       VALUES(?,?,?,?,?,?,?,?,?,?)`, pid, weekly, `${p.name} weekly review`, 'weekly', `${iso(date)} 16:00`, 60, 'Main meeting room',
        d < 0 ? 'closed' : 'open', u[p.manager], d < 0 ? 'Sprint on track. Agreed to move Excel export to Release 2.0.' : null).id;
      for (const uid of memberIds) run('INSERT INTO meeting_participants(meeting_id, user_id) VALUES(?,?)', mid, uid);
      ['Progress against sprint goal', 'Overdue and blocked work', 'Risks and decisions', 'Plan for next week'].forEach((t, i) =>
        run('INSERT INTO meeting_agenda_items(meeting_id, title, duration, position) VALUES(?,?,?,?)', mid, t, 15, i));
    }

    const stacks = {
      CRM: [['React', '18.2.0'], ['TypeScript', '5.3.3'], ['Node.js', '20.11.0'], ['Express', '4.18.2'], ['PostgreSQL', '15.4'], ['Redis', '7.2']],
      HRMS: [['Angular', '16.2.0'], ['.NET', '8.0'], ['Entity Framework Core', '8.0.1'], ['SQL Server', '16.0']],
      SALES: [['Flutter', '3.24.0'], ['Firebase JS SDK', '10.7.1'], ['Android', '14'], ['iOS', '17']],
    };
    (stacks[p.key] || []).forEach(([name, v], i) => {
      const c = CATALOG.find(x => x.name === name);
      run(`INSERT INTO project_technologies(project_id, name, category, version_used, source, package_id, eol_slug, position, created_by)
           VALUES(?,?,?,?,?,?,?,?,?)`, pid, c.name, c.category, v, c.source, c.package_id, c.eol_slug, i, u[p.manager]);
    });
    run('INSERT INTO wiki_pages(project_id, title, content, updated_by) VALUES(?,?,?,?)', pid, 'Overview',
      `# ${p.name}\n\n${p.desc}\n\n## Environments\n| Name | Address |\n|---|---|\n| Test | http://test-${p.key.toLowerCase()}.office.local |\n| Live | http://${p.key.toLowerCase()}.office.local |\n\n## Contacts\n- Product manager: ${p.manager}\n`, u[p.manager]);
    run('INSERT INTO news(project_id, title, body, author_id) VALUES(?,?,?,?)', pid, 'Sprint 7 started', 'Focus this sprint: the dashboard. Please log time daily.', u[p.manager]);
  }
});

console.log('\n  Demo data added.');
console.log(`  Every demo person can sign in with password: ${PASSWORD}`);
console.log('  e.g. priya@office.local (manager), rahul@office.local (developer), meera@office.local (QA)\n');
