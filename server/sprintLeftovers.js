// When a sprint ends by its date (nobody clicked "End now"), its unfinished tasks go back to "Not in a sprint",
// ready to pick into the next sprint. They keep their stage; Closed and Rejected tasks stay in the sprint.
// The sprint's creator and the administrators get an alert. Each sprint is handled once (sprints.leftovers_at).
import { all, run, tx } from './db.js';
import { notify, todayISO } from './util.js';

export function returnLeftovers() {
  const today = todayISO();
  const done = [];
  for (const s of all('SELECT * FROM sprints WHERE leftovers_at IS NULL AND (ended_at IS NOT NULL OR end_date < ?)', today)) {
    const open = all('SELECT wp.id FROM work_packages wp JOIN statuses st ON st.id = wp.status_id WHERE wp.sprint_id = ? AND st.is_closed = 0', s.id);
    tx(() => {
      for (const w of open) {
        run("UPDATE work_packages SET sprint_id = NULL, updated_at = datetime('now') WHERE id = ?", w.id);
        run('INSERT INTO journals(wp_id, user_id, notes, changes, author_name) VALUES(?,?,?,?,?)', w.id, null, `${s.name} ended: back to "Not in a sprint".`, JSON.stringify({ sprint_id: [s.id, null] }), 'System'); // done automatically, not by a person
      }
      run("UPDATE sprints SET leftovers_at = datetime('now') WHERE id = ?", s.id);
    });
    if (open.length) {
      const people = [...new Set([s.created_by, ...all("SELECT id FROM users WHERE is_admin = 1 AND status = 'active'").map(u => u.id)].filter(Boolean))];
      notify(people, { reason: 'sprint_ended', link: '/sprint-planning?tab=none',
        message: `${s.name} ended with ${open.length} unfinished task${open.length === 1 ? '' : 's'}: back in "Not in a sprint", ready for the next sprint.` });
      done.push({ sprint: s.name, moved: open.length });
    }
  }
  return done;
}
