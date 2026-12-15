// Timelines: tasks on a calendar, three ways — by Project, by Sprint, by Product Team. Each task shows its span
// (start → closed, or today while open) with the hours logged on each day, and estimated vs spent hours.
// On the right: estimated and spent hours per project and sprint for the tasks shown.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, qs } from '../api.js';
import { useLoad } from '../context.jsx';
import { Loading, ErrorBox, Empty } from '../components/ui.jsx';
import Icon from '../components/Icon.jsx';
import { useTaskPanel, TaskOpenProvider } from '../components/TaskPanel.jsx';
import { fmtDate } from '../lib/format.js';

const VIEWS = [['project', 'Project'], ['sprint', 'Sprint'], ['team', 'Team']];
const DAY_W = 30; // px per day
const dayList = (from, to) => { const out = []; const d = new Date(`${from}T00:00:00Z`); const end = new Date(`${to}T00:00:00Z`); while (d <= end) { out.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() + 1); } return out; };
const shift = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const hrs = (n) => `${Math.round((n || 0) * 10) / 10}h`;
const sprintCode = (id) => `SPR-${id}`;

// estimated vs spent, as a small bar: fill = spent ÷ estimated (red when over)
function EstSpent({ est, spent, wide }) {
  const pct = est ? Math.round((spent / est) * 100) : (spent ? 100 : 0);
  const over = est ? spent > est : spent > 0;
  return (
    <span className={`tl-es${wide ? ' wide' : ''}`} title={`Estimated ${hrs(est)} · Spent ${hrs(spent)}${est ? ` (${pct}%)` : ''}`}>
      <span className="tl-es-txt"><span className="muted">Est</span> {est ? hrs(est) : '—'} <span className="muted">· Spent</span> <b className={over ? 'danger-text' : ''}>{hrs(spent)}</b></span>
      <span className="tl-es-bar"><span className={over ? 'over' : ''} style={{ width: `${Math.min(100, pct)}%` }} /></span>
    </span>
  );
}

export default function Timelines() {
  const [sp, setSp] = useSearchParams();
  const view = VIEWS.some(([k]) => k === sp.get('view')) ? sp.get('view') : 'project';
  const f = { project_id: sp.get('project') || '', sprint_id: sp.get('sprint') || '', team_id: sp.get('team') || '', from: sp.get('from') || '', to: sp.get('to') || '' };
  const set = (patch) => { const p = new URLSearchParams(sp); for (const [k, v] of Object.entries(patch)) { if (v) p.set(k, v); else p.delete(k); } p.delete('task'); setSp(p); };
  const { data, loading, error, reload } = useLoad(() => api.get('/timelines' + qs({ view, ...f })), [view, f.project_id, f.sprint_id, f.team_id, f.from, f.to]);
  const taskPanel = useTaskPanel(() => reload());
  // accordions: one group open at a time (first one to start), and inside a team one member at a time
  const [openGroup, setOpenGroup] = useState(null);
  const [openSub, setOpenSub] = useState(null);
  const scroller = useRef(null);

  // the Sprint tab starts on the current sprint
  useEffect(() => { if (view === 'sprint' && !f.sprint_id && data?.current_sprint_id && !sp.has('all')) set({ sprint: String(data.current_sprint_id) }); }, [view, data?.current_sprint_id]); // eslint-disable-line react-hooks/exhaustive-deps

  const days = useMemo(() => (data ? dayList(data.from, data.to) : []), [data]);
  const groups = useMemo(() => {
    if (!data) return [];
    const by = new Map();
    const put = (key, label, color, t, sub) => {
      if (!by.has(key)) by.set(key, { key, label, color, rows: [], subs: new Map() });
      const g = by.get(key);
      if (sub) { if (!g.subs.has(sub.key)) g.subs.set(sub.key, { ...sub, rows: [] }); g.subs.get(sub.key).rows.push(t); } else g.rows.push(t);
    };
    for (const t of data.tasks) {
      if (view === 'project') put(`p${t.project_id}`, t.project_name, t.project_color, t);
      else if (view === 'sprint') put(`s${t.sprint_id}`, `${sprintCode(t.sprint_id)} · ${t.sprint_name}`, null, t);
      else for (const tid of (t.team_ids.length ? t.team_ids : [0])) {
        const team = data.teams.find(x => x.id === tid);
        put(`t${tid}`, team?.name || 'No team', null, t, { key: `u${t.assignee_id}`, label: t.assignee_name || 'Unassigned' });
      }
    }
    return [...by.values()].map(g => {
      const all = [...g.rows, ...[...g.subs.values()].flatMap(x => x.rows)];
      const uniq = [...new Map(all.map(t => [t.id, t])).values()];
      return { ...g, est: uniq.reduce((s, t) => s + t.estimated, 0), spent: uniq.reduce((s, t) => s + t.spent, 0), count: uniq.length, subs: [...g.subs.values()] };
    });
  }, [data, view]);

  useEffect(() => {
    const g = groups[0];
    setOpenGroup(g?.key || null);
    setOpenSub(g?.subs[0]?.key || null);
  }, [groups]);
  const toggleGroup = (g) => {
    if (openGroup === g.key) { setOpenGroup(null); return; }
    setOpenGroup(g.key); setOpenSub(g.subs[0]?.key || null);
  };

  // scroll so today is in view
  useEffect(() => {
    if (!data || !scroller.current) return;
    const i = days.indexOf(data.today);
    if (i > 8) scroller.current.scrollLeft = (i - 6) * DAY_W;
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const len = days.length || 30;
  const move = (dir) => data && set({ from: shift(data.from, dir * len), to: shift(data.to, dir * len) });
  const sum = (data?.totals || []).reduce((s, x) => ({ est: s.est + x.estimated, spent: s.spent + x.spent }), { est: 0, spent: 0 });
  const byProject = useMemo(() => {
    const m = new Map();
    for (const x of data?.totals || []) {
      if (!m.has(x.project_id)) m.set(x.project_id, { name: x.project_name, color: x.project_color, est: 0, spent: 0, rows: [] });
      const p = m.get(x.project_id); p.est += x.estimated; p.spent += x.spent; p.rows.push(x);
    }
    return [...m.values()];
  }, [data]);

  const months = useMemo(() => {
    const out = [];
    for (const d of days) { const k = d.slice(0, 7); if (out.length && out[out.length - 1].k === k) out[out.length - 1].n += 1; else out.push({ k, n: 1, label: new Date(`${d}T00:00:00Z`).toLocaleString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' }) }); }
    return out;
  }, [days]);

  const Row = ({ t }) => {
    const s = t.start < data.from ? data.from : t.start;
    const e = t.end > data.to ? data.to : t.end;
    const si = days.indexOf(s); const ei = days.indexOf(e);
    return (
      <div className="tl-row">
        <div className="tl-label">
          <button type="button" className="tl-task" onClick={() => taskPanel.open(t.id)} title={`${t.key} · ${t.subject}`}>
            <span className="key plain" style={{ '--pc': t.project_color }}>{t.key}</span> <span className="ellipsis">{t.subject}</span>
          </button>
          <div className="tl-meta">
            <span className="tl-status" style={{ '--sc': t.status_color }}>{t.status_name}</span>
            {view !== 'team' && t.assignee_name && <span className="xs muted ellipsis">{t.assignee_name}</span>}
            <EstSpent est={t.estimated} spent={t.spent} />
          </div>
        </div>
        <div className="tl-track" style={{ width: days.length * DAY_W }}>
          {si >= 0 && ei >= si && (
            <div className={`tl-bar${t.is_closed ? ' closed' : ''}${!t.end_on ? ' open' : ''}`} style={{ left: si * DAY_W + 2, width: (ei - si + 1) * DAY_W - 4, '--pc': t.project_color || '#3B6EA8' }}
              title={`${t.key}: ${fmtDate(t.start, { year: true })} → ${t.end_on ? fmtDate(t.end_on, { year: true }) : 'open'} · Est ${hrs(t.estimated)} · Spent ${hrs(t.spent)}`}
              onClick={() => taskPanel.open(t.id)} />
          )}
          {Object.entries(t.days).map(([d, h]) => {
            const i = days.indexOf(d);
            return i < 0 ? null : <span key={d} className="tl-hours" style={{ left: i * DAY_W }} title={`${fmtDate(d, { year: true })}: ${hrs(h)} logged`}>{Math.round(h * 10) / 10}</span>;
          })}
        </div>
      </div>
    );
  };

  return (
    <TaskOpenProvider value={taskPanel.open}>
      <div className="content wide tl">
        <div className="page-head">
          <div className="grow">
            <h1>Timelines</h1>
            <p className="soft small" style={{ margin: 0 }}>Tasks on a calendar from their start until they close (open tasks run to today). Numbers on a bar are the hours logged that day.</p>
          </div>
          <div className="subtabs board-switch" role="tablist" aria-label="Timeline">
            {VIEWS.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={view === k} className={view === k ? 'active' : ''} onClick={() => set({ view: k === 'project' ? '' : k, from: '', to: '' })}>{l}</button>)}
          </div>
        </div>

        <div className="row wrap tl-filters">
          {(view === 'project' ? ['project', 'sprint', 'team'] : view === 'sprint' ? ['sprint', 'project', 'team'] : ['team', 'sprint', 'project']).map(k => k === 'project' ? (
            <select key={k} value={f.project_id} onChange={(e) => set({ project: e.target.value })} aria-label="Project">
              <option value="">All projects</option>
              {(data?.projects || []).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          ) : k === 'sprint' ? (
            <select key={k} value={f.sprint_id} onChange={(e) => set({ sprint: e.target.value, from: '', to: '', all: e.target.value ? '' : '1' })} aria-label="Sprint">
              <option value="">All sprints</option>
              {(data?.sprints || []).map(s => <option key={s.id} value={s.id}>{sprintCode(s.id)} · {s.name}{s.id === data.current_sprint_id ? ' (current)' : ''}</option>)}
            </select>
          ) : (
            <select key={k} value={f.team_id} onChange={(e) => set({ team: e.target.value })} aria-label="Product team">
              <option value="">{view === 'team' ? 'All product teams' : 'Any product team'}</option>
              {(data?.teams || []).map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          ))}
          <span className="spacer" />
          {data && <>
            <button type="button" className="btn sm icon" onClick={() => move(-1)} aria-label="Earlier" title="Earlier"><Icon name="chevronLeft" size={14} /></button>
            <label className="row small soft" style={{ gap: 6 }}><input type="date" value={data.from} onChange={(e) => e.target.value && set({ from: e.target.value, to: data.to })} aria-label="From" /></label>
            <span className="soft">–</span>
            <label className="row small soft" style={{ gap: 6 }}><input type="date" value={data.to} min={data.from} onChange={(e) => e.target.value && set({ from: data.from, to: e.target.value })} aria-label="To" /></label>
            <button type="button" className="btn sm icon" onClick={() => move(1)} aria-label="Later" title="Later"><Icon name="chevronRight" size={14} /></button>
            {(f.from || f.to) && <button type="button" className="btn sm ghost" onClick={() => set({ from: '', to: '' })}>Reset dates</button>}
          </>}
        </div>

        <ErrorBox error={error} />
        {loading && !data ? <Loading /> : data && (
          <div className="tl-layout">
            <section className="panel tl-main">
              {!data.tasks.length ? <Empty small>No tasks in this time with these filters.</Empty> : (
                <div className="tl-scroll" ref={scroller}>
                  <div className="tl-grid" style={{ '--days': days.length, '--dw': `${DAY_W}px` }}>
                    <div className="tl-head">
                      <div className="tl-label tl-corner">{data.tasks.length} task{data.tasks.length === 1 ? '' : 's'}</div>
                      <div className="tl-cal" style={{ width: days.length * DAY_W }}>
                        <div className="tl-months">{months.map(m => <span key={m.k} style={{ width: m.n * DAY_W }}><em>{m.label}</em></span>)}</div>
                        <div className="tl-days">
                          {days.map(d => { const wd = new Date(`${d}T00:00:00Z`).getUTCDay(); return <span key={d} className={`${wd === 0 || wd === 6 ? 'we' : ''}${d === data.today ? ' today' : ''}`}><b>{Number(d.slice(8))}</b><i>{'SMTWTFS'[wd]}</i></span>; })}
                        </div>
                      </div>
                    </div>
                    <div className="tl-body">
                      <div className="tl-bg" style={{ width: days.length * DAY_W }} aria-hidden="true">
                        {days.map(d => { const wd = new Date(`${d}T00:00:00Z`).getUTCDay(); return <span key={d} className={`${wd === 0 || wd === 6 ? 'we' : ''}${d === data.today ? ' today' : ''}`} />; })}
                      </div>
                      {groups.map(g => (
                        <div key={g.key} className="tl-group">
                          <div className={`tl-row tl-grow${openGroup === g.key ? ' open' : ''}`}>
                            <div className="tl-label"><button type="button" className="tl-acc" onClick={() => toggleGroup(g)} aria-expanded={openGroup === g.key}><Icon name="chevronRight" size={14} className="tl-chev" /><b className="ellipsis" style={{ '--pc': g.color }}>{g.color && <span className="tl-dot" />}{g.label}</b></button><span className="xs muted">{g.count} task{g.count === 1 ? '' : 's'}</span><EstSpent est={g.est} spent={g.spent} /></div>
                            <div className="tl-track" style={{ width: days.length * DAY_W }} />
                          </div>
                          {openGroup === g.key && g.rows.map(t => <Row key={t.id} t={t} />)}
                          {openGroup === g.key && g.subs.map(s => (
                            <div key={s.key}>
                              <div className={`tl-row tl-sub${openSub === s.key ? ' open' : ''}`}><div className="tl-label"><button type="button" className="tl-acc" onClick={() => setOpenSub(k => (k === s.key ? null : s.key))} aria-expanded={openSub === s.key}><Icon name="chevronRight" size={13} className="tl-chev" /><span className="small">{s.label}</span></button><span className="xs muted">{s.rows.length}</span><EstSpent est={s.rows.reduce((a, t) => a + t.estimated, 0)} spent={s.rows.reduce((a, t) => a + t.spent, 0)} /></div><div className="tl-track" style={{ width: days.length * DAY_W }}>
                                {Object.entries(data.leaves?.[s.key.slice(1)] || {}).map(([d, p]) => { const i = days.indexOf(d); return i < 0 ? null : <span key={d} className={`tl-leave${p < 1 ? ' half' : ''}`} style={{ left: i * DAY_W }} title={`On leave ${fmtDate(d, { year: true })}${p < 1 ? ' (half day)' : ''}`}>{p < 1 ? '½' : 'L'}</span>; })}
                              </div></div>
                              {openSub === s.key && s.rows.map(t => <Row key={t.id} t={t} />)}
                            </div>
                          ))}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </section>

            <aside className="panel tl-side">
              <div className="panel-head"><h3>{view === 'team' ? 'Hours by product team' : 'Hours by project and sprint'}</h3></div>
              <div className="panel-body">
                <div className="tl-total"><span className="small">All shown</span><EstSpent est={sum.est} spent={sum.spent} wide /></div>
                {view === 'team' ? (!groups.length ? <p className="muted small">Nothing to total.</p> : groups.map(g => (
                  <div key={g.key} className="tl-proj">
                    <div className="tl-proj-head"><b className="ellipsis">{g.label}</b><span className="xs muted">{g.count} task{g.count === 1 ? '' : 's'}</span></div>
                    <EstSpent est={g.est} spent={g.spent} wide />
                    <table className="tl-tot">
                      <thead><tr><th>Member</th><th className="num">Est</th><th className="num">Spent</th></tr></thead>
                      <tbody>
                        {g.subs.map(x => { const e = x.rows.reduce((a, t) => a + t.estimated, 0); const sp2 = x.rows.reduce((a, t) => a + t.spent, 0); return (
                          <tr key={x.key}>
                            <td className="ellipsis" title={x.label}>{x.label} <span className="xs muted">{x.rows.length}</span></td>
                            <td className="num">{hrs(e)}</td>
                            <td className={`num${e && sp2 > e ? ' danger-text' : ''}`}>{hrs(sp2)}</td>
                          </tr>
                        ); })}
                      </tbody>
                    </table>
                  </div>
                ))) : !byProject.length && <p className="muted small">Nothing to total.</p>}
                {view !== 'team' && byProject.map(p => (
                  <div key={p.name} className="tl-proj">
                    <div className="tl-proj-head"><span className="tl-dot" style={{ '--pc': p.color }} /><b className="ellipsis">{p.name}</b></div>
                    <EstSpent est={p.est} spent={p.spent} wide />
                    <table className="tl-tot">
                      <thead><tr><th>Sprint</th><th className="num">Est</th><th className="num">Spent</th></tr></thead>
                      <tbody>
                        {p.rows.map(x => (
                          <tr key={x.sprint_id || 0}>
                            <td className="ellipsis" title={x.sprint_name || 'Not in a sprint'}>{x.sprint_id ? <><span className="xs muted">{sprintCode(x.sprint_id)}</span> {x.sprint_name}</> : <span className="muted">Not in a sprint</span>}</td>
                            <td className="num">{hrs(x.estimated)}</td>
                            <td className={`num${x.estimated && x.spent > x.estimated ? ' danger-text' : ''}`}>{hrs(x.spent)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}
              </div>
            </aside>
          </div>
        )}
      </div>
      {taskPanel.panel}
    </TaskOpenProvider>
  );
}
