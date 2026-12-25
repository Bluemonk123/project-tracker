import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, qs } from '../api.js';
import { useApp, useLoad } from '../context.jsx';
import Icon from '../components/Icon.jsx';
import { Modal, Field, Loading, ErrorBox, Empty, Person, Key, useAsync, confirmDialog } from '../components/ui.jsx';
import { WpSearchSelect } from './NewWpModal.jsx';
import { today, addDays, startOfWeek, fmtDay, fmtDate, fmtHours, DAY_NAMES, parseDate } from '../lib/format.js';
import LeaveCalendar from './LeaveCalendar.jsx';
import WorkCalendar from './WorkCalendar.jsx';
import WorkTabs from '../components/WorkTabs.jsx';

// Time logged on a task defaults to its current stage: Design, Development or Testing.
const STAGE_ACTIVITY = { design: 'Design', develop: 'Development', testing: 'Testing' };
function stageActivity(wp, activities) {
  const a = STAGE_ACTIVITY[wp?.board_column];
  return a && activities.includes(a) ? a : null;
}

export function LogTimeModal({ wp, entry, projectId, onClose, onSaved, date }) {
  const { meta, projects } = useApp();
  const [f, setF] = useState({
    project_id: entry?.project_id || wp?.project_id || projectId || projects[0]?.id || '',
    wp_id: entry?.wp_id || wp?.id || null,
    spent_on: entry?.spent_on || date || today(),
    hours: entry?.hours ?? '',
    activity: entry?.activity || stageActivity(wp, meta.activities) || meta.activities[0],
    comment: entry?.comment || '',
  });
  const [busy, run] = useAsync();
  const set = (k, v) => setF(s => ({ ...s, [k]: v }));
  const save = async () => {
    const body = { ...f, hours: Number(f.hours) };
    const r = await run(() => (entry ? api.patch(`/time-entries/${entry.id}`, body) : api.post('/time-entries', body)), entry ? 'Time entry updated' : `${fmtHours(body.hours)} logged`);
    if (r) { onSaved?.(); onClose(); }
  };
  return (
    <Modal title={entry ? 'Edit time entry' : wp ? `Log time on ${wp.key}` : 'Log time'} onClose={onClose} onSubmit={save} footer={<>
      <button type="button" className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" disabled={busy || !f.hours}>{entry ? 'Save' : 'Log time'}</button>
    </>}>
      {!wp && (
        <div className="form-grid">
          <Field label="Project">
            <select value={f.project_id} onChange={(e) => { set('project_id', Number(e.target.value)); set('wp_id', null); }}>
              {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
          <Field label="Task" hint="Optional"><WpSearchSelect projectId={f.project_id} value={f.wp_id} onChange={(v) => set('wp_id', v)} /></Field>
        </div>
      )}
      <div className="form-grid three">
        <Field label="Date"><input type="date" value={f.spent_on} max={addDays(today(), 7)} onChange={(e) => set('spent_on', e.target.value)} required /></Field>
        <Field label="Hours" hint="e.g. 1.5 for 1 h 30 min"><input type="number" min="0.25" max="24" step="0.25" value={f.hours} onChange={(e) => set('hours', e.target.value)} required /></Field>
        <Field label="Activity">
          <select value={f.activity} onChange={(e) => set('activity', e.target.value)}>{meta.activities.map(a => <option key={a}>{a}</option>)}</select>
        </Field>
      </div>
      <Field label="Comment"><input type="text" value={f.comment} onChange={(e) => set('comment', e.target.value)} placeholder="What did you work on?" /></Field>
    </Modal>
  );
}

function WeekView({ project, userFilter }) {
  const { user } = useApp();
  const [week, setWeek] = useState(startOfWeek());
  const [modal, setModal] = useState(null);
  const end = addDays(week, 6);
  const uid = userFilter || 'me';
  const { data, loading, reload } = useLoad(() => api.get('/time-entries' + qs({ from: week, to: end, user_id: uid, project_id: project?.id })), [week, uid, project?.id]);
  const days = [...Array(7)].map((_, i) => addDays(week, i));
  const byDay = useMemo(() => {
    const m = Object.fromEntries(days.map(d => [d, []]));
    for (const e of data?.rows || []) m[e.spent_on]?.push(e);
    return m;
  }, [data, week]); // eslint-disable-line react-hooks/exhaustive-deps
  const max = Math.max(8, ...days.map(d => byDay[d].reduce((s, e) => s + e.hours, 0)));
  const canEdit = (e) => e.user_id === user.id;
  return (
    <>
      <div className="row wrap" style={{ marginBottom: 14 }}>
        <button className="btn icon sm" onClick={() => setWeek(addDays(week, -7))} aria-label="Previous week"><Icon name="chevronLeft" /></button>
        <b>{fmtDate(week)} – {fmtDate(end, { year: true })}</b>
        <button className="btn icon sm" onClick={() => setWeek(addDays(week, 7))} aria-label="Next week"><Icon name="chevronRight" /></button>
        {week !== startOfWeek() && <button className="btn sm ghost" onClick={() => setWeek(startOfWeek())}>This week</button>}
        <span className="spacer" />
        <span className="soft">Week total <b className="num" style={{ color: 'var(--ink)' }}>{fmtHours(data?.total || 0)}</b></span>
        {uid === 'me' && <button className="btn primary" onClick={() => setModal({ date: today() >= week && today() <= end ? today() : week })}><Icon name="plus" />Log time</button>}
      </div>
      <div className="panel" style={{ marginBottom: 16 }}>
        <div className="panel-body">
          <div className="chart-bars" aria-label="Hours per day">
            {days.map((d, i) => {
              const h = byDay[d].reduce((s, e) => s + e.hours, 0);
              return (
                <div key={d} className={`b${d === today() ? ' today' : ''}`} title={`${fmtDay(d)}: ${fmtHours(h)}`}>
                  <small className="num">{h ? fmtHours(h) : ''}</small>
                  <span style={{ height: `${(h / max) * 70}px` }} />
                  <small>{DAY_NAMES[(i + 1) % 7]}</small>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      {loading && !data ? <Loading /> : (
        <div className="panel">
          {days.map(d => (
            <div key={d}>
              <div className={`day-divider row${d === today() ? ' today' : ''}`}>
                <span>{fmtDay(d)}</span><span className="spacer" />
                <span className="num">{fmtHours(byDay[d].reduce((s, e) => s + e.hours, 0))}</span>
                {uid === 'me' && <button className="btn sm ghost" style={{ height: 24 }} onClick={() => setModal({ date: d })}><Icon name="plus" />Add</button>}
              </div>
              {byDay[d].map(e => (
                <div key={e.id} className="child-row" style={{ paddingLeft: 16 }}>
                  {e.wp_key ? <Link to={`/wp/${e.wp_id}`}><Key k={e.wp_key} color={e.project_color} /></Link> : <span className="key" style={{ '--pc': e.project_color }}>{e.project_identifier}</span>}
                  <span className="ellipsis grow">{e.wp_subject || e.comment || e.project_name}{e.wp_subject && e.comment ? <span className="muted">, {e.comment}</span> : null}</span>
                  {uid !== 'me' && <Person id={e.user_id} name={e.user_name} />}
                  <span className="tag">{e.activity}</span>
                  <b className="num" style={{ width: 54, textAlign: 'right' }}>{fmtHours(e.hours)}</b>
                  {canEdit(e) && <button className="icon-btn" aria-label="Edit entry" onClick={() => setModal({ entry: e })}><Icon name="edit" /></button>}
                  {canEdit(e) && <button className="icon-btn" aria-label="Delete entry" onClick={async () => {
                    if (await confirmDialog({ message: `Delete ${fmtHours(e.hours)} on ${fmtDay(e.spent_on)}?`, confirmLabel: 'Delete', danger: true })) { await api.del(`/time-entries/${e.id}`); reload(); }
                  }}><Icon name="trash" /></button>}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
      {modal && <LogTimeModal projectId={project?.id} date={modal.date} entry={modal.entry} onClose={() => setModal(null)} onSaved={reload} />}
    </>
  );
}

// Too many hours: timers left on overnight and days over the limit. Check the list, change the hours if needed, save the ticked ones.
const istStamp = (iso) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
function HoursCheckModal({ onClose, onDone }) {
  const [limit, setLimit] = useState(10);
  const [person, setPerson] = useState('');
  const { data, loading, error } = useLoad(() => api.get('/time-entries/overnight' + qs({ limit })), [limit]);
  const [ticks, setTicks] = useState({});
  const [edits, setEdits] = useState({});
  const [busy, run] = useAsync();
  const all = data?.rows || [];
  const people = [...new Map(all.map(r => [r.user_id, r.user_name])).entries()];
  const rows = person ? all.filter(r => String(r.user_id) === person) : all;
  const on = (r) => ticks[r.key] ?? r.tick;
  const val = (r) => edits[r.key] ?? String(r.suggested);
  const good = (r) => val(r) !== '' && Number(val(r)) >= 0 && Number(val(r)) < r.hours;
  const chosen = rows.filter(on);
  const why = (r) => (r.kind === 'day' ? `${fmtHours(r.day_total)} on this day${r.by_hand ? ', typed by hand' : ''}`
    : `${istStamp(r.started_at)} to ${istStamp(r.ended_at)}${r.kind === 'paused' ? ', with pauses' : ''}`);
  const save = async () => { if (await run(() => api.post('/time-entries/overnight', { limit, items: chosen.map(r => ({ key: r.key, hours: Number(val(r)) })) }), `${chosen.length} corrected`)) { onDone(); onClose(); } };
  return (
    <Modal wide title="Fix long hours" onClose={onClose} onSubmit={save} footer={<>
      <button type="button" className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" disabled={busy || !chosen.length || !chosen.every(good)}>Save {chosen.length} ticked</button>
    </>}>
      <p className="soft small" style={{ marginTop: 0 }}>Timers left on past 10 PM are cut to 10 PM (2 AM if started after 10 PM), and the sure ones are ticked. The other rows need your check: change <b>Should be</b> if needed, then tick them.</p>
      <div className="row wrap" style={{ marginBottom: 10 }}>
        <select value={person} onChange={(e) => setPerson(e.target.value)} style={{ width: 'auto' }} aria-label="Person"><option value="">Everyone</option>{people.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select>
        <select value={limit} onChange={(e) => setLimit(Number(e.target.value))} style={{ width: 'auto' }} aria-label="Day limit">{[8, 10, 12].map(n => <option key={n} value={n}>Days over {n} h</option>)}</select>
      </div>
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : !rows.length ? <Empty title="No long hours">Every day is within the limit and no timer ran past the cut-off.</Empty> : (
        <div className="table-wrap" style={{ maxHeight: '52vh', overflowY: 'auto' }}><table className="table compact">
          <thead><tr><th><input type="checkbox" aria-label="Tick all" checked={rows.every(on)} onChange={(e) => setTicks({ ...ticks, ...Object.fromEntries(rows.map(r => [r.key, e.target.checked])) })} /></th>
            <th>Person</th><th>Task</th><th>Day</th><th>Why</th><th className="num">Now</th><th className="num">Should be</th></tr></thead>
          <tbody>{rows.map(r => (
            <tr key={r.key}><td><input type="checkbox" aria-label={`${r.user_name} ${r.wp_key || ''}`} checked={on(r)} onChange={() => setTicks({ ...ticks, [r.key]: !on(r) })} /></td>
              <td>{r.user_name}</td><td>{r.wp_key ? <><b>{r.wp_key}</b> {r.subject}</> : r.subject}</td><td style={{ whiteSpace: 'nowrap' }}>{fmtDate(r.day)}</td><td className="small soft">{why(r)}</td>
              <td className="num text-danger">{fmtHours(r.hours)}</td>
              <td className="num"><input type="number" min="0" max={r.hours} step="0.01" value={val(r)} aria-label="Should be" style={{ width: 78, height: 28, textAlign: 'right' }}
                onChange={(e) => { setEdits({ ...edits, [r.key]: e.target.value }); setTicks({ ...ticks, [r.key]: true }); }} /></td></tr>))}</tbody>
        </table></div>
      )}
    </Modal>
  );
}

const GROUPS = { user: 'Person', project: 'Project', activity: 'Activity', wp: 'Task', day: 'Day', week: 'Week', month: 'Month' };

function Report({ project }) {
  const { activeUsers } = useApp();
  const [f, setF] = useState({ rows: 'user', cols: 'week', from: addDays(startOfWeek(), -28), to: today(), user_id: '' });
  const { data, loading, error } = useLoad(() => api.get('/time-entries/report' + qs({ ...f, project_id: project?.id })), [JSON.stringify(f), project?.id]);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const { rowLabels, colLabels, cell, rowTotal, colTotal, total } = useMemo(() => {
    const d = data || [];
    const rowLabels = [...new Set(d.map(x => x.row_label))];
    const colLabels = [...new Set(d.map(x => x.col_label))].sort();
    const map = new Map(d.map(x => [`${x.row_label}|${x.col_label}`, x.hours]));
    const rowTotal = (r) => colLabels.reduce((s, c) => s + (map.get(`${r}|${c}`) || 0), 0);
    const colTotal = (c) => rowLabels.reduce((s, r) => s + (map.get(`${r}|${c}`) || 0), 0);
    return { rowLabels, colLabels, cell: (r, c) => map.get(`${r}|${c}`), rowTotal, colTotal, total: d.reduce((s, x) => s + x.hours, 0) };
  }, [data]);
  const csv = () => {
    const lines = [[GROUPS[f.rows], ...colLabels, 'Total'].join(',')];
    for (const r of rowLabels) lines.push([`"${String(r).replace(/"/g, '""')}"`, ...colLabels.map(c => cell(r, c) || 0), rowTotal(r).toFixed(2)].join(','));
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `time-report-${f.from}-to-${f.to}.csv`; a.click();
  };
  return (
    <>
      <div className="filterbar">
        <label className="small soft">Rows</label>
        <select value={f.rows} onChange={set('rows')}>{Object.entries(GROUPS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <label className="small soft">Columns</label>
        <select value={f.cols} onChange={set('cols')}>{Object.entries(GROUPS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <input type="date" value={f.from} onChange={set('from')} aria-label="From" />
        <input type="date" value={f.to} onChange={set('to')} aria-label="To" />
        <select value={f.user_id} onChange={set('user_id')} aria-label="Person"><option value="">Everyone I can see</option>{activeUsers.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
        <span className="spacer" />
        <button className="btn sm" onClick={csv} disabled={!rowLabels.length}><Icon name="download" />Export CSV</button>
      </div>
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : !rowLabels.length ? <div className="panel"><Empty title="No time logged in this period">Pick a wider date range or another person.</Empty></div> : (
        <div className="panel table-wrap">
          <table className="table compact">
            <thead><tr><th>{GROUPS[f.rows]}</th>{colLabels.map(c => <th key={c} className="num">{c}</th>)}<th className="num">Total</th></tr></thead>
            <tbody>
              {rowLabels.map(r => (
                <tr key={r}><td className="ellipsis" style={{ maxWidth: 320 }}>{r}</td>{colLabels.map(c => <td key={c} className="num">{cell(r, c) ? cell(r, c).toFixed(2) : ''}</td>)}<td className="num"><b>{rowTotal(r).toFixed(2)}</b></td></tr>
              ))}
              <tr className="group-row"><td>Total</td>{colLabels.map(c => <td key={c} className="num">{colTotal(c).toFixed(2)}</td>)}<td className="num">{total.toFixed(2)}</td></tr>
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

// Estimated vs logged hours per task, with totals; "period" is what was logged between the two dates.
function TaskHours({ project }) {
  const { projects, activeUsers } = useApp();
  const first = `${today().slice(0, 8)}01`;
  const [f, setF] = useState({ from: first, to: today(), project_id: '', assignee_id: '', q: '', open: false });
  const set = (k, v) => setF(s => ({ ...s, [k]: v }));
  const pid = project?.id || f.project_id || undefined;
  const { data, loading, error } = useLoad(() => api.get('/time-entries/tasks' + qs({ from: f.from, to: f.to, project_id: pid, assignee_id: f.assignee_id || undefined })), [f.from, f.to, pid, f.assignee_id]);
  const rows = (data?.rows || []).filter(r => (!f.open || !r.is_closed) && (!f.q || `${r.key} ${r.subject}`.toLowerCase().includes(f.q.toLowerCase())));
  const leftOf = (r) => (!r.is_closed && r.estimated_hours > 0 ? Math.max(0, r.estimated_hours - r.logged) : 0);
  const t = rows.reduce((a, r) => ({ est: a.est + (r.estimated_hours || 0), logged: a.logged + r.logged, period: a.period + r.period, left: a.left + leftOf(r) }), { est: 0, logged: 0, period: 0, left: 0 });
  const H = (n) => (n ? fmtHours(n) : '—');
  return (
    <>
      <div className="filterbar">
        <label className="kb-field"><span>Period from</span><input type="date" value={f.from} max={f.to} onChange={(e) => e.target.value && set('from', e.target.value)} /></label>
        <label className="kb-field"><span>To</span><input type="date" value={f.to} min={f.from} onChange={(e) => e.target.value && set('to', e.target.value)} /></label>
        {!project && (
          <select value={f.project_id} onChange={(e) => set('project_id', e.target.value)} aria-label="Project">
            <option value="">All projects</option>{projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
        <select value={f.assignee_id} onChange={(e) => set('assignee_id', e.target.value)} aria-label="Assignee">
          <option value="">Anyone assigned</option>{activeUsers.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
        <input type="search" placeholder="Filter tasks" value={f.q} onChange={(e) => set('q', e.target.value)} />
        <label className="check small th-open"><input type="checkbox" checked={f.open} onChange={(e) => set('open', e.target.checked)} /><span>Open tasks only</span></label>
      </div>
      <ErrorBox error={error} />
      <div className="figures">
        <div className="figure"><div className="n">{fmtHours(t.est)}</div><div className="l">Estimated</div></div>
        <div className="figure"><div className="n">{fmtHours(t.logged)}</div><div className="l">Logged in total</div></div>
        <div className="figure"><div className="n">{fmtHours(t.left)}</div><div className="l">Remaining on open tasks</div></div>
        <div className="figure"><div className="n">{fmtHours(t.period)}</div><div className="l">Logged {fmtDate(f.from)} – {fmtDate(f.to)}</div></div>
      </div>
      {loading && !data ? <Loading /> : !rows.length ? <div className="panel"><Empty title="No task hours yet">Tasks appear here once they have estimated hours or time logged against them.</Empty></div> : (
        <div className="panel table-wrap">
          <table className="table">
            <thead><tr><th>Task</th>{!project && <th>Project</th>}<th>Assigned to</th><th>Status</th>
              <th className="num">Estimated</th><th className="num">Logged</th><th className="num">In period</th><th className="num">Remaining</th><th style={{ width: 140 }}>Used</th></tr></thead>
            <tbody>
              {rows.map(r => {
                const est = r.estimated_hours || 0;
                const over = est > 0 && r.logged > est;
                const pct = est ? Math.min(100, (r.logged / est) * 100) : 0;
                return (
                  <tr key={r.id}>
                    <td><Link to={`/wp/${r.id}`}><Key k={r.key} color={r.project_color} /></Link> {r.subject}</td>
                    {!project && <td className="small">{r.project_name}</td>}
                    <td>{r.assignee_id ? <Person id={r.assignee_id} name={r.assignee_name} /> : <span className="muted small">Unassigned</span>}</td>
                    <td><span className="small" style={{ color: r.status_color }}>{r.status_name}</span></td>
                    <td className="num">{H(est)}</td>
                    <td className={`num${over ? ' text-danger' : ''}`}>{H(r.logged)}</td>
                    <td className="num">{H(r.period)}</td>
                    <td className="num">{!est ? '—' : over ? <span className="text-danger" title="Over the estimate">+{fmtHours(r.logged - est)}</span> : r.is_closed ? <span className="muted">Done</span> : fmtHours(est - r.logged)}</td>
                    <td>{est > 0 ? <span className="pb-hours-bar" style={{ display: 'block' }} title={`${Math.round((r.logged / est) * 100)}% of the estimate`}><span className={over ? 'over' : ''} style={{ width: `${pct}%` }} /></span> : <span className="xs muted">No estimate</span>}</td>
                  </tr>
                );
              })}
              <tr className="group-row"><td colSpan={project ? 3 : 4}>Total ({rows.length} task{rows.length === 1 ? '' : 's'})</td>
                <td className="num">{fmtHours(t.est)}</td><td className="num">{fmtHours(t.logged)}</td><td className="num">{fmtHours(t.period)}</td>
                <td className="num">{fmtHours(t.left)}</td><td /></tr>
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export default function Time({ project }) {
  const { activeUsers, user } = useApp();
  const [overnight, setOvernight] = useState(false);
  const [ver, setVer] = useState(0);
  const [tab, setTab] = useState(() => (new URLSearchParams(window.location.search).get('tab') === 'leave' && !project ? 'leave' : 'week'));
  const [person, setPerson] = useState('');
  const canSeeOthers = project ? project.permissions.includes('time.view_all') : true;
  return (
    <div className="content">
      {!project && <WorkTabs />}
      <div className="row wrap" style={{ marginBottom: 16 }}>
        <div className="subtabs">
          <button className={tab === 'week' ? 'active' : ''} onClick={() => setTab('week')}>Timesheet</button>
          <button className={tab === 'tasks' ? 'active' : ''} onClick={() => setTab('tasks')}>Task hours</button>
          <button className={tab === 'report' ? 'active' : ''} onClick={() => setTab('report')}>Report</button>
          {!project && <button className={tab === 'leave' ? 'active' : ''} onClick={() => setTab('leave')}>Leave</button>}
          {!project && <button className={tab === 'calendar' ? 'active' : ''} onClick={() => setTab('calendar')}>Working calendar</button>}
        </div>
        {tab === 'week' && canSeeOthers && (
          <select value={person} onChange={(e) => setPerson(e.target.value)} style={{ width: 'auto', height: 30, fontSize: 13 }} aria-label="Whose timesheet">
            <option value="">My timesheet</option>{activeUsers.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        )}
        {!project && !!user.is_admin && <button className="btn sm" style={{ marginLeft: 'auto' }} onClick={() => setOvernight(true)}><Icon name="clock" />Fix long hours</button>}
      </div>
      {overnight && <HoursCheckModal onClose={() => setOvernight(false)} onDone={() => setVer(v => v + 1)} />}
      {tab === 'week' ? <WeekView key={ver} project={project} userFilter={person || undefined} /> : tab === 'tasks' ? <TaskHours project={project} /> : tab === 'calendar' ? <WorkCalendar /> : tab === 'leave' ? <LeaveCalendar /> : <Report project={project} />}
    </div>
  );
}

export { parseDate };
