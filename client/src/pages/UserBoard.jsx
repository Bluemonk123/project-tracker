// User Board: for a day or a date range, each person's tasks (assigned / closed / pending, counted from what happened
// to tasks in that time), their daily capacity and the hours they used; below, the work behind those hours.
import { useEffect, useMemo, useState } from 'react';
import { api, qs } from '../api.js';
import { useApp, useLoad } from '../context.jsx';
import { Loading, ErrorBox, Empty, Person, StatusPill } from '../components/ui.jsx';
import Icon from '../components/Icon.jsx';
import { TaskLink } from '../components/TaskPanel.jsx';
import { fmtDate } from '../lib/format.js';

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const shift = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); };
const weekStart = () => { const d = new Date(); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return iso(d); };
const monthStart = () => { const d = new Date(); d.setDate(1); return iso(d); };
// short: "11 Dec, 12:02" (day only for hand-logged hours)
const brief = (v) => (!v ? '' : /^\d{4}-\d{2}-\d{2}$/.test(v) ? fmtDate(v) : new Date(v.includes('T') ? v : `${v.replace(' ', 'T')}Z`).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }));
const h2 = (n) => (n ? `${Number(n).toFixed(2).replace(/\.?0+$/, '')} h` : '0 h');
const when = (v) => {
  if (!v) return '—';
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return fmtDate(v, { year: true });
  return new Date(v.includes('T') ? v : `${v.replace(' ', 'T')}Z`).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
};

// One work run: start (left), hours (middle), stop or ∞ while it is still open (right), and a bar of the hours against
// the person's daily capacity — moving while the timer runs.
function SessionBar({ s }) {
  const live = s.kind === 'timer' && s.state === 'running';
  const [, tick] = useState(0);
  useEffect(() => { if (!live) return undefined; const h = setInterval(() => tick(x => x + 1), 1000); return () => clearInterval(h); }, [live]);
  const secs = s.kind === 'timer' && s.state !== 'stopped' ? s.seconds + (live && s.run_started_at ? (Date.now() - Date.parse(s.run_started_at)) / 1000 : 0) : s.hours * 3600;
  const hours = secs / 3600;
  const pct = s.capacity ? Math.min(100, (hours / s.capacity) * 100) : 0;
  const clock = `${Math.floor(secs / 3600)}h ${String(Math.floor(secs / 60) % 60).padStart(2, '0')}m`;
  return (
    <div className={`ub-sess ${s.kind === 'manual' ? 'manual' : s.state}`} title={`${h2(Math.round(hours * 100) / 100)} of ${h2(s.capacity)} daily capacity`}>
      <div className="ub-sess-top">
        <span className="xs soft nowrap" title={when(s.start)}>{brief(s.start)}</span>
        <b className="ub-sess-h">{live || s.state === 'paused' ? clock : h2(s.hours)}{s.state === 'paused' && <span className="xs muted"> · paused</span>}{s.kind === 'manual' && <span className="xs muted"> · logged</span>}</b>
        <span className="xs soft">{s.kind === 'manual' ? '' : s.state === 'stopped' ? <span className="nowrap" title={when(s.stop)}>{brief(s.stop)}</span> : <span className="ub-inf" title="Not stopped yet">∞</span>}</span>
      </div>
      <div className="ub-sess-bar"><span style={{ width: `${Math.max(2, pct)}%` }} /></div>
    </div>
  );
}

export default function UserBoard() {
  const { toast } = useApp();
  const today = shift(0);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState('');
  const [person, setPerson] = useState(null); // a user id: the work table shows only their work
  const range = { from, to: to || from };
  const { data, loading, error, reload } = useLoad(() => api.get('/user-board' + qs(range)), [range.from, range.to]);
  const presets = [['Today', today, ''], ['Yesterday', shift(-1), ''], ['This week', weekStart(), today], ['This month', monthStart(), today]];
  const sessions = useMemo(() => (data?.sessions || []).filter(s => !person || s.user_id === person), [data, person]);
  const saveCapacity = async (u, v) => {
    const h = v === '' ? null : Number(v);
    if (h === u.daily_hours) return;
    try { await api.put(`/user-board/capacity/${u.id}`, { daily_hours: h }); toast(`Daily capacity saved for ${u.name}`); reload(); } catch (e) { toast(e.message, 'error'); }
  };
  const single = range.from === range.to;
  const selected = data?.users.find(u => u.id === person);

  return (
    <div className="content">
      <div className="page-head">
        <div>
          <h1>User Board</h1>
          <p className="soft small" style={{ margin: 0 }}>Who worked on what and for how long. Tasks count when something was done to them in the chosen time; hours come from work timers and logged time.</p>
        </div>
      </div>
      <div className="row wrap ub-filters">
        <label className="row small soft" style={{ gap: 6 }}>From <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value || today)} /></label>
        <label className="row small soft" style={{ gap: 6 }}>To <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} aria-label="To (leave empty for a single day)" /></label>
        {to && <button type="button" className="btn sm ghost" onClick={() => setTo('')}>Single day</button>}
        <span className="ub-presets">
          {presets.map(([l, f, t]) => <button key={l} type="button" className={`chip${from === f && to === t ? ' active' : ''}`} onClick={() => { setFrom(f); setTo(t); }}>{l}</button>)}
        </span>
      </div>
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : data && <>
        <section className="panel">
          <div className="panel-head"><h3>People <span className="xs muted" style={{ fontWeight: 400 }}>{single ? fmtDate(range.from, { year: true }) : `${fmtDate(range.from)} – ${fmtDate(range.to, { year: true })}`}</span></h3></div>
          {!data.users.length ? <Empty small>No task activity or hours in this time.</Empty> : (
            <div className="table-wrap">
              <table className="table ub-table">
                <thead><tr>
                  <th>User</th><th>Roles</th><th className="num">Tasks assigned</th><th className="num">Closed</th><th className="num">Pending</th>
                  <th className="num">Daily capacity</th><th className="num" title={single ? 'Hours used on this day' : 'Hours used ÷ days worked'}>Utilization {single ? '' : <span className="xs muted">(per day worked)</span>}</th>
                </tr></thead>
                <tbody>
                  {data.users.map(u => {
                    const pct = u.capacity ? Math.round((u.utilization / u.capacity) * 100) : 0;
                    return (
                      <tr key={u.id} className={`ub-row${person === u.id ? ' selected' : ''}`} onClick={() => setPerson(p => (p === u.id ? null : u.id))} title="Show this person's work below">
                        <td><Person id={u.id} name={u.name} />{u.job_title && <div className="xs muted" style={{ paddingLeft: 29 }}>{u.job_title}</div>}</td>
                        <td className="small">{u.roles.length ? u.roles.join(', ') : <span className="muted">—</span>}</td>
                        <td className="num">{u.assigned}</td>
                        <td className="num">{u.closed}</td>
                        <td className="num">{u.pending}</td>
                        <td className="num" onClick={(e) => data.can_edit_capacity && e.stopPropagation()}>
                          {data.can_edit_capacity
                            ? <input type="number" className="ub-cap" min="0" max="24" step="0.5" defaultValue={u.daily_hours ?? ''} key={`${u.id}-${u.daily_hours}`} placeholder={String(data.hours_per_day)}
                                aria-label={`Daily capacity for ${u.name} (hours)`} onBlur={(e) => saveCapacity(u, e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
                            : h2(u.capacity)}
                        </td>
                        <td className="num">
                          <div className="ub-util"><span>{h2(u.utilization)}</span><span className={`xs ${pct > 100 ? 'danger-text' : 'muted'}`}>{pct}%</span></div>
                          <div className="ub-bar" aria-hidden="true"><span style={{ width: `${Math.min(100, pct)}%` }} className={pct > 100 ? 'over' : ''} /></div>
                          {!single && <div className="xs muted">{h2(u.hours)} over {u.days_worked} day{u.days_worked === 1 ? '' : 's'}</div>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="panel" style={{ marginTop: 20 }}>
          <div className="panel-head">
            <h3>Work and hours {selected && <span className="xs muted" style={{ fontWeight: 400 }}>· {selected.name}</span>}</h3>
            {selected && <div className="actions"><button type="button" className="btn sm ghost" onClick={() => setPerson(null)}><Icon name="x" size={14} />Everyone</button></div>}
          </div>
          {!sessions.length ? <Empty small>No timed or logged work in this time.</Empty> : (
            <div className="table-wrap">
              <table className="table">
                <thead><tr>
                  <th>Task ID</th><th>Sprint ID</th><th>Task subject</th><th>Requestor</th><th>Assignee</th><th>Task assigned</th>
                  <th style={{ minWidth: 260 }}>Utilization</th>
                </tr></thead>
                <tbody>
                  {sessions.map(s => (
                    <tr key={`${s.kind}-${s.id}`}>
                      <td className="nowrap"><TaskLink id={s.wp_id} className="key plain" style={{ '--pc': s.project_color }}>{s.wp_key}</TaskLink></td>
                      <td className="small nowrap">{s.sprint_id ? `SPR-${s.sprint_id}` : <span className="muted">—</span>}</td>
                      <td style={{ minWidth: 200 }}>{s.subject}<div><StatusPill name={s.status_name} color={s.status_color} /></div></td>
                      <td className="small">{s.requested_by || <span className="muted">—</span>}</td>
                      <td className="small">{s.assignee_name || <span className="muted">Unassigned</span>}{s.user_id !== s.assignee_id && <div className="xs muted">Worked by {s.user_name}</div>}</td>
                      <td className="small nowrap">{when(s.assigned_at)}</td>
                      <td><SessionBar s={s} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </>}
    </div>
  );
}
