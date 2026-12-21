import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { useApp, useLoad } from '../context.jsx';
import Icon from '../components/Icon.jsx';
import { Loading, ErrorBox, StatusPill, Due, Key, Empty, Person, TypeLabel } from '../components/ui.jsx';
import NewWpModal from './NewWpModal.jsx';
import { liveSeconds } from '../lib/live.js';
import { LogTimeModal } from './Time.jsx';
import { addDays, fmtHours, fmtTime, fmtDay, MEETING_KINDS, timeAgo, DAY_NAMES } from '../lib/format.js';

function bucket(due, today) {
  if (!due) return 'No finish date';
  if (due < today) return 'Overdue';
  if (due === today) return 'Today';
  if (due <= addDays(today, 7)) return 'Next 7 days';
  return 'Later';
}
const ORDER = ['Overdue', 'Today', 'Next 7 days', 'Later', 'No finish date'];

export function ActivityItem({ a }) {
  let changes = {};
  try { changes = JSON.parse(a.changes || '{}') || {}; } catch { /* ignore */ }
  const what = changes.created ? 'created' : a.notes && !Object.keys(changes).length ? 'commented on' : changes.status_id ? 'changed the status of' : 'updated';
  return (
    <li>
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="small"><b>{a.user_name || (a.user_id ? 'Someone' : 'System')}</b> {what} <Link to={`/wp/${a.wp_id}`}>{a.key}</Link></div>
        <div className="ellipsis small soft">{a.subject}</div>
      </div>
      <span className="xs muted nowrap">{timeAgo(a.created_at)}</span>
    </li>
  );
}

// My running and paused work timers, with live clocks, so it's easy to see what I'm working on.
function RunningNow({ timers, onChanged }) {
  const { user, toast } = useApp();
  const [busy, setBusy] = useState(null);
  const act = async (t, action) => {
    setBusy(t.id);
    try { const r = await api.post(`/work-packages/${t.wp_id}/timer`, { action }); if (action === 'stop') toast(`${t.wp_key}: timer stopped, ${((r.timer?.seconds || 0) / 3600).toFixed(2)} h recorded`); onChanged?.(); }
    catch (e) { toast(e.message, 'error'); }
    setBusy(null);
  };
  const [, tick] = useState(0);
  const anyRunning = timers.some(t => t.state === 'running');
  useEffect(() => { if (!anyRunning) return undefined; const h = setInterval(() => tick(x => x + 1), 1000); return () => clearInterval(h); }, [anyRunning]);
  const hms = (s) => `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const n = timers.filter(t => t.state === 'running').length;
  return (
    <section className="panel">
      <div className="panel-head"><h3>Running now</h3><div className="actions"><span className="small muted">{n ? `${n} timer${n === 1 ? '' : 's'} running` : 'No timer running'}</span></div></div>
      {!timers.length ? <Empty small>Start a timer on a task (Sprint Board or the task itself) and it shows here.</Empty> : (
        <ul className="list">
          {timers.map(t => (
            <li key={t.id}>
              <Key k={t.wp_key} color={t.project_color} />
              <div className="grow" style={{ minWidth: 0 }}>
                <Link to={`/wp/${t.wp_id}`} className="ellipsis" style={{ color: 'var(--ink)', display: 'block' }}>{t.subject}</Link>
                <span className="xs muted">{t.project_name}{t.state === 'paused' ? (t.auto_paused_at ? ' · paused at the cut-off' : ' · paused') : ''}</span>
              </div>
              <span className={`mp-clock ${t.state}`}>{hms(liveSeconds(t))}</span>
              <span className="mp-btns">
                {t.state === 'running'
                  ? <button type="button" className="kb-tm-btn pause" disabled={busy === t.id} onClick={() => act(t, 'pause')} title="Pause" aria-label={`Pause timer on ${t.wp_key}`}><Icon name="pause" size={14} /></button>
                  : (!t.assignee_id || t.assignee_id === user.id) && <button type="button" className="kb-tm-btn play" disabled={busy === t.id} onClick={() => act(t, 'resume')} title="Resume" aria-label={`Resume timer on ${t.wp_key}`}><Icon name="play" size={14} /></button>}
                <button type="button" className="kb-tm-btn stop" disabled={busy === t.id} onClick={() => act(t, 'stop')} title="Stop and record the hours" aria-label={`Stop timer on ${t.wp_key}`}><Icon name="stop" size={14} /></button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// Weekly spent with a This week / Last week switch
function WeeklyTile({ thisWeek, lastWeek }) {
  const [w, setW] = useState('this');
  return (
    <div className="figure">
      <div className="n">{fmtHours(Math.round((w === 'this' ? thisWeek : lastWeek) * 100) / 100)}</div>
      <div className="l">Weekly spent</div>
      <div className="fig-switch" role="tablist" aria-label="Week">
        <button type="button" role="tab" aria-selected={w === 'this'} className={w === 'this' ? 'on' : ''} onClick={() => setW('this')}>This week</button>
        <button type="button" role="tab" aria-selected={w === 'last'} className={w === 'last' ? 'on' : ''} onClick={() => setW('last')}>Last week</button>
      </div>
      <Icon name="activity" className="fig-ico" />
    </div>
  );
}

// My hours per day: this week, or across the current sprint
function HoursPanel({ data }) {
  const [view, setView] = useState('week');
  const sprint = data.sprint;
  const t = data.today_ist || data.today;
  let days, rows;
  if (view === 'sprint' && sprint) {
    days = []; for (let d = sprint.start_date; d <= t && d <= sprint.end_date; d = addDays(d, 1)) { const wd = new Date(`${d}T00:00:00Z`).getUTCDay(); if (wd !== 0 && wd !== 6) days.push(d); }
    rows = sprint.hours;
  } else { days = [...Array(5)].map((_, i) => addDays(data.weekStart, i)); rows = data.hours; }
  const hoursFor = (d) => rows.find(h => h.spent_on === d)?.hours || 0;
  const total = days.reduce((a, d) => a + hoursFor(d), 0);
  const label = (d) => (view === 'week' ? DAY_NAMES[new Date(`${d}T00:00:00Z`).getUTCDay()] : `${DAY_NAMES[new Date(`${d}T00:00:00Z`).getUTCDay()].slice(0, 2)} ${Number(d.slice(8))}`);
  return (
    <section className="panel">
      <div className="panel-head">
        <div className="hm-range" role="tablist" aria-label="Hours">
          <button type="button" role="tab" aria-selected={view === 'sprint'} className={view === 'sprint' ? 'on' : ''} disabled={!sprint} onClick={() => setView('sprint')} title={sprint ? `${sprint.code} ${sprint.name}` : 'No sprint is running'}>Current sprint</button>
          <button type="button" role="tab" aria-selected={view === 'week'} className={view === 'week' ? 'on' : ''} onClick={() => setView('week')}>This week</button>
        </div>
        <div className="actions"><b className="num">{fmtHours(Math.round(total * 100) / 100)}</b></div>
      </div>
      <div className="panel-body">
        {view === 'sprint' && sprint && <div className="xs muted" style={{ marginBottom: 8 }}>{sprint.code} {sprint.name} · {fmtDay(sprint.start_date)} – {fmtDay(sprint.end_date)}</div>}
        <div className="chart-bars">
          {days.map(d => (
            <div key={d} className={`b${d === t ? ' today' : ''}`} title={`${fmtDay(d)}: ${fmtHours(hoursFor(d))}`}>
              <small className="num">{hoursFor(d) ? hoursFor(d) : ''}</small>
              <span style={{ height: `${Math.min(hoursFor(d), 10) * 7}px` }} />
              <small>{label(d)}</small>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export default function MyPage() {
  const { user, projects, meta, toast } = useApp();
  const dueOn = meta?.due_dates !== false; // due dates can be switched off
  const { data, error, loading, reload } = useLoad(() => api.get('/dashboard'), []);
  const [modal, setModal] = useState(null);
  if (loading && !data) return <div className="content"><Loading /></div>;
  if (error) return <div className="content"><ErrorBox error={error} /></div>;
  const t = data.today;
  const groups = dueOn ? ORDER.map(k => ({ k, rows: data.myWork.filter(w => bucket(w.due_date, t) === k) })).filter(g => g.rows.length)
    : (data.myWork.length ? [{ k: 'Open work', rows: data.myWork }] : []);
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const weekDays = [...Array(5)].map((_, i) => addDays(data.weekStart, i));
  const hoursFor = (d) => data.hours.find(h => h.spent_on === d)?.hours || 0;
  const weekTotal = data.hours.reduce((s, h) => s + h.hours, 0);

  return (
    <div className="content">
      <div className="page-head">
        <div className="grow">
          <h1>{greeting}, {user.name.split(' ')[0]}</h1>
          <p>{fmtDay(t)}. {!dueOn ? (data.counts.open ? `${data.counts.open} open item${data.counts.open === 1 ? '' : 's'} assigned to you.` : 'You have no open work assigned.') : data.counts.overdue ? `${data.counts.overdue} of your items are overdue.` : data.counts.open ? 'Nothing of yours is overdue.' : 'You have no open work assigned.'}</p>
        </div>
        <div className="head-actions">
          <button className="btn" onClick={() => setModal('time')}><Icon name="clock" />Log time</button>
          {projects.length > 0 && <button className="btn primary" onClick={() => setModal('wp')}><Icon name="plus" />New task</button>}
        </div>
      </div>

      <div className="figures figures-grad mp-figs">
        <Link className="figure" to="/work-packages?assignee_id=me"><div className="n">{data.counts.open}</div><div className="l">Total assigned to me</div><div className="fig-sub">open, in a sprint or not</div><Icon name="list" className="fig-ico" /></Link>
        <Link className="figure" to={data.sprint ? `/board?sprint=${data.sprint.id}&member=me` : '/board'}><div className="n">{data.sprint ? data.sprint.my_tasks.n : 0}{data.sprint && <span className="ov-sub"> · {data.sprint.my_tasks.done || 0} done</span>}</div><div className="l">Current sprint tasks</div><div className="fig-sub">{data.sprint ? `${data.sprint.code} ${data.sprint.name}` : 'No sprint is running'}</div><Icon name="flag" className="fig-ico" /></Link>
        <div className="figure"><div className="n">{fmtHours(data.sprint?.my_spent || 0)}</div><div className="l">Sprint spent</div><div className="fig-sub">your hours on this sprint's tasks</div><Icon name="clock" className="fig-ico" /></div>
        <WeeklyTile thisWeek={weekTotal} lastWeek={data.last_week_hours || 0} />
      </div>

      <div className="split">
        <div className="stack" style={{ gap: 20 }}>
          <section className="panel">
            <div className="panel-head"><h3>My work</h3><div className="actions"><Link to="/work-packages?assignee_id=me" className="small">Open full list</Link></div></div>
            {!groups.length ? <Empty small title="All clear">Nothing is assigned to you right now.</Empty> : groups.map(g => (
              <div key={g.k}>
                <div className={`day-divider${g.k === 'Overdue' ? ' today' : ''}`} style={g.k === 'Overdue' ? { color: 'var(--danger)' } : undefined}>{g.k} <span className="muted">({g.rows.length})</span></div>
                <ul className="list">
                  {g.rows.map(w => (
                    <li key={w.id}>
                      <Key k={w.key} color={w.project_color} />
                      <div className="grow" style={{ minWidth: 0 }}>
                        <Link to={`/wp/${w.id}`} className="ellipsis" style={{ color: 'var(--ink)', display: 'block' }}>{w.subject}</Link>
                        <span className="xs muted"><TypeLabel name={w.type_name} color={w.type_color} />{'  '}{w.project_name}</span>
                      </div>
                      <span className="hide-sm"><StatusPill name={w.status_name} color={w.status_color} /></span>
                      {!data.timers.some(x => x.wp_id === w.id)
                        ? <button type="button" className="kb-tm-btn play mp-start" title="Start the timer" aria-label={`Start timer on ${w.key}`} onClick={async () => { try { await api.post(`/work-packages/${w.id}/timer`, { action: 'start' }); reload(); } catch (e) { toast(e.message, 'error'); } }}><Icon name="play" size={14} /></button>
                        : <span className="mp-start-gap" title="Timer in Running now" />}
                      {dueOn && <span style={{ width: 110, textAlign: 'right' }}><Due date={w.due_date} /></span>}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </section>

          {data.accountable.length > 0 && (
            <section className="panel">
              <div className="panel-head"><h3>I'm accountable for</h3><div className="actions"><span className="small muted">Work others are doing that you answer for</span></div></div>
              <ul className="list">
                {data.accountable.map(w => (
                  <li key={w.id}>
                    <Key k={w.key} color={w.project_color} />
                    <Link to={`/wp/${w.id}`} className="ellipsis grow" style={{ color: 'var(--ink)' }}>{w.subject}</Link>
                    <Person name={w.assignee_name} muted="Unassigned" />
                    <StatusPill name={w.status_name} color={w.status_color} />
                    {dueOn && <span style={{ width: 100, textAlign: 'right' }}><Due date={w.due_date} /></span>}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <div className="stack" style={{ gap: 20 }}>
          <RunningNow timers={data.timers} onChanged={reload} />

          <HoursPanel data={data} />

          <section className="panel">
            <div className="panel-head"><h3>Latest activity</h3></div>
            {!data.activity.length ? <Empty small>No activity yet.</Empty> : <ul className="list">{data.activity.slice(0, 10).map(a => <ActivityItem key={a.id} a={a} />)}</ul>}
          </section>
        </div>
      </div>
      {modal === 'wp' && <NewWpModal onClose={() => setModal(null)} onCreated={reload} defaults={{ assignee_id: user.id }} />}
      {modal === 'time' && <LogTimeModal onClose={() => setModal(null)} onSaved={reload} />}
    </div>
  );
}
