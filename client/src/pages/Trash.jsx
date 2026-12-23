// Trash: deleted tasks, kept for 30 days. Restore brings a task back with its comments, files, history and hours.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { useLoad } from '../context.jsx';
import Icon from '../components/Icon.jsx';
import { Loading, ErrorBox, Empty, Key, useAsync, confirmDialog } from '../components/ui.jsx';
import { fmtDateTime } from '../lib/format.js';

export default function Trash() {
  const { data, error, loading, reload } = useLoad(() => api.get('/trash'), []);
  const [busy, run] = useAsync();
  const [restored, setRestored] = useState(null);
  const restore = async (t) => {
    const r = await run(() => api.post(`/trash/${t.id}/restore`, {}), `${t.key} restored`);
    if (r) { setRestored(r); reload(); }
  };
  const purge = async (t) => {
    if (!await confirmDialog({ title: `Delete ${t.key} forever?`, message: `“${t.subject}”, its comments and its files will be gone for good. This cannot be undone.`, confirmLabel: 'Delete forever', danger: true })) return;
    if (await run(() => api.del(`/trash/${t.id}`), `${t.key} deleted forever`)) reload();
  };
  return (
    <div className="content">
      <div className="page-head">
        <div>
          <h1>Trash</h1>
          <p className="small soft">Deleted tasks stay here for {data?.days || 30} days, then they are removed for good. Restore brings a task back with its comments, files and history.</p>
        </div>
        <div className="actions"><Link className="btn sm" to="/sprint-planning">Back to Task Board</Link></div>
      </div>
      <ErrorBox error={error} />
      {restored && <div className="info-box small" style={{ marginBottom: 12 }}><Link to={`/wp/${restored.id}`}>Open {restored.key}</Link>, the task you restored.</div>}
      <section className="panel">
        {loading && !data ? <Loading /> : !data?.rows.length ? <Empty title="The Trash is empty">Tasks you delete show here.</Empty> : (
          <div className="table-wrap">
            <table className="table trash-table">
              <thead><tr><th>ID</th><th>Subject</th><th className="hide-sm">Stage</th><th className="hide-sm">Assignee</th><th className="hide-sm">Deleted by</th><th className="hide-sm">Deleted on</th><th className="hide-sm">Days left</th><th aria-label="Actions" /></tr></thead>
              <tbody>
                {data.rows.map(t => (
                  <tr key={t.id}>
                    <td><Key k={t.key} color={t.project_color} /></td>
                    <td className="subject"><div className="ellipsis" title={t.subject}>{t.subject}</div><div className="xs muted ellipsis">{t.project_name}<span className="show-sm"> · {Math.max(0, t.days_left)} days left</span></div></td>
                    <td className="hide-sm small">{t.status_name || '—'}</td>
                    <td className="hide-sm small">{t.assignee_name || '—'}</td>
                    <td className="hide-sm small">{t.deleted_by_name || '—'}</td>
                    <td className="hide-sm small nowrap">{fmtDateTime(t.deleted_at)}</td>
                    <td className="hide-sm small num">{Math.max(0, t.days_left)}</td>
                    <td className="nowrap" style={{ textAlign: 'right' }}>
                      <button type="button" className="btn sm" disabled={busy} onClick={() => restore(t)}>Restore</button>
                      {data.can_purge && <button type="button" className="btn sm ghost" style={{ marginLeft: 6 }} disabled={busy} onClick={() => purge(t)} title="Delete forever" aria-label={`Delete ${t.key} forever`}><Icon name="trash" /></button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
