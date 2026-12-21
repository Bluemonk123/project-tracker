import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, qs } from '../api.js';
import { useApp, useLoad } from '../context.jsx';
import { Loading, ErrorBox, Empty, ProjectStatus, Person, Avatar } from '../components/ui.jsx';
import Icon from '../components/Icon.jsx';
import { KeyPeopleStrip, KeyPeopleLegend } from '../components/KeyPeople.jsx';
import { fmtDate, fmtHours } from '../lib/format.js';
import { ProjectMultiSelect, idList } from './SprintPlanning.jsx';

export function WorkloadTable({ projectId, teamId }) {
  const dueOn = useApp().meta?.due_dates !== false; // due dates can be switched off
  const { data, loading, error } = useLoad(() => api.get('/reports/workload' + qs({ project_id: projectId, team_id: teamId })), [projectId, teamId]);
  if (loading && !data) return <Loading />;
  if (error) return <div className="panel-body"><ErrorBox error={error} /></div>;
  if (!data.length) return <Empty small>No people to show.</Empty>;
  const max = Math.max(1, ...data.map(r => r.open_count));
  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr>
          <th>Person</th><th>Open work</th><th className="num">In-Progress</th>{dueOn && <><th className="num">Overdue</th><th className="num">Due in 7 days</th></>}
          <th className="num hide-sm">High priority</th><th className="num">Remaining estimate</th><th className="num">Logged this week</th>
        </tr></thead>
        <tbody>
          {data.map(r => (
            <tr key={r.id}>
              <td><Person id={r.id} name={r.name} /><div className="xs muted" style={{ paddingLeft: 29 }}>{r.job_title}</div></td>
              <td style={{ minWidth: 160 }}>
                <Link to={`/work-packages?assignee_id=${r.id}${projectId ? `&project_id=${projectId}` : ''}`} className="progress-row" style={{ color: 'var(--ink)' }}>
                  <span className="progress" style={{ flex: 1 }}><span style={{ width: `${(r.open_count / max) * 100}%`, '--c': r.overdue ? 'var(--danger)' : 'var(--accent)' }} /></span>
                  <b className="num" style={{ width: 28, textAlign: 'right' }}>{r.open_count}</b>
                </Link>
              </td>
              <td className="num">{r.in_progress || 0}</td>
              {dueOn && <><td className={`num${r.overdue ? ' danger-text' : ''}`}><b>{r.overdue || 0}</b></td>
              <td className="num">{r.due_week || 0}</td></>}
              <td className="num hide-sm">{r.high_priority || 0}</td>
              <td className="num">{fmtHours(r.remaining_hours || 0)}</td>
              <td className="num">{fmtHours(r.hours_week)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}


const OPEN = ['new', 'design', 'develop', 'testing'];

// Segmented bar of task counts by stage (Task Board columns), with the counts in the tooltip.
function StageBar({ stages, columns, keys = OPEN, height = 8, showTotal }) {
  const cols = columns.filter(c => keys.includes(c.key));
  const total = cols.reduce((a, c) => a + (stages[c.key] || 0), 0);
  const tip = cols.map(c => `${c.name}: ${stages[c.key] || 0}`).join(' · ');
  return (
    <div className="ov-stagebar-wrap" title={tip}>
      <div className="ov-stagebar" style={{ height }} role="img" aria-label={tip}>
        {total ? cols.map(c => (stages[c.key] ? <span key={c.key} style={{ width: `${(stages[c.key] / total) * 100}%`, background: c.color }} /> : null))
          : <span className="empty" />}
      </div>
      {showTotal && <b className="num">{total}</b>}
    </div>
  );
}

// A running sprint: name, dates and tasks done, then spent vs estimate (red when over).
function SprintCard({ s, current, columns }) {
  const est = s.estimated || 0; const over = est && s.spent > est;
  return (
    <div className="ov-sprint2">
      <Link to={`/board?sprint=${s.id}`} className="ov-sprint2-name"><span className="sp-code">{s.code}</span>{s.name}</Link>
      <div className="xs muted">{fmtDate(s.start_date)} – {fmtDate(s.end_date)} · {s.done}/{s.total} done{current ? ` · ${s.days_left <= 0 ? 'last day' : `${s.days_left + 1} days left`}` : ''}</div>
      {current && (
        <div className={`ov-spent${over ? ' over' : ''}`}>
          <span>Spent <b>{fmtHours(s.spent || 0)}</b>{est ? <> of {fmtHours(est)} estimated{over ? ` · over by ${fmtHours(Math.round((s.spent - est) * 10) / 10)}` : ''}</> : ' · no estimates'}</span>
          <span className="ov-qbar"><i style={{ width: `${est ? Math.min(100, (s.spent / est) * 100) : 0}%` }} /></span>
        </div>
      )}
      {/* tasks in the sprint by stage */}
      <div className="ov-sprint2-stages">
        <StageBar stages={s.stages} columns={columns} keys={['new', 'design', 'develop', 'testing', 'closed', 'rejected']} height={10} />
        <div className="ov-sprint-foot">
          {columns.map(c => (s.stages[c.key] ? <span key={c.key} className="ov-chip"><i style={{ background: c.color }} />{c.name} <b>{s.stages[c.key]}</b></span> : null))}
          {!s.total && <span className="xs muted">No tasks yet</span>}
          <span className="spacer" />
          <span className="xs muted">{s.done}/{s.total} done</span>
        </div>
      </div>
    </div>
  );
}

// heatmap cell: hours on a day, coloured against the person's daily capacity (or a project's usual day)
const dayLabel = (d, today) => (d === today ? 'Today' : new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', timeZone: 'UTC' }));
function HeatCell({ h, cap, leave, today, to }) {
  const cls = leave >= 1 && !h ? 'lv' : !h ? 'z' : h > cap * 1.1 ? 'ov' : h >= cap * 0.85 ? 'ok' : 'u';
  const body = <span className={`hm-c ${cls}${today ? ' today' : ''}`} title={leave ? `${leave === 1 ? 'Leave' : 'Half-day leave'}${h ? ` · ${h} h` : ''}` : `${h} h`}>{cls === 'lv' ? 'Leave' : h ? h : '0'}</span>;
  return to ? <Link to={to} className="hm-link">{body}</Link> : body;
}
function RangeSwitch({ range, setRange, hasSprint }) {
  return (
    <div className="hm-range" role="tablist" aria-label="Days shown">
      {[['7', 'Last 7 working days'], ['14', '14 days'], ...(hasSprint ? [['sprint', 'This sprint']] : [])].map(([k, l]) => (
        <button key={k} type="button" role="tab" aria-selected={range === k} className={range === k ? 'on' : ''} onClick={() => setRange(k)}>{l}</button>
      ))}
    </div>
  );
}
const HM_LEGEND = <div className="hm-legend"><span><i className="z" />no time</span><span><i className="u" />under daily capacity</span><span><i className="ok" />on target</span><span><i className="ov" />over capacity</span><span><i className="lv" />leave</span><span><i className="run" />timer running now</span><span>· click a cell for that day's work</span></div>;

// stage heatmap cell: the number of tasks, shaded by how many compared with the busiest cell
function StageCell({ n, max, color, to }) {
  const body = <span className={`hm-c${n ? '' : ' z'}`} style={n ? { background: `color-mix(in srgb, ${color} ${Math.round(15 + (n / Math.max(1, max)) * 55)}%, var(--surface))` } : undefined}>{n}</span>;
  return to && n ? <Link to={to} className="hm-link">{body}</Link> : body;
}

// short names for the type pills
const TYPE_SHORT = { feature: 'Fea', requirement: 'Req', enhancement: 'Enh', bug: 'Bug', milestone: 'Mil' };

export default function Overview() {
  const { can, meta } = useApp();
  const dueOn = meta?.due_dates !== false; // due dates can be switched off
  const [projectIds, setProjectIds] = useState([]);
  const [teamId, setTeamId] = useState('teams');
  const [showAllTeam, setShowAllTeam] = useState(false);
  const [gridSprint, setGridSprint] = useState(''); // hours grid: which running sprint ('' = the biggest)
  const pid = projectIds.join(',');
  const { data, error, loading } = useLoad(() => api.get('/reports/overview' + qs({ project_id: pid || undefined, sprint_id: gridSprint || undefined })), [pid, gridSprint]);
  const peopleRows = useMemo(() => {
    if (!data) return [];
    const byId = new Map(data.people.map(p => [p.id, p]));
    if (teamId === 'all') return [{ title: null, rows: [...data.people].filter(p => p.open_count || p.hours_week || p.closed_30).sort((a, b) => b.open_count - a.open_count) }];
    if (teamId !== 'teams') {
      const t = data.teams.find(x => String(x.id) === teamId);
      return t ? [{ title: null, rows: t.member_ids.map(id => byId.get(id)).filter(Boolean) }] : [];
    }
    const inTeam = new Set(data.teams.flatMap(t => t.member_ids));
    const groups = data.teams.filter(t => t.member_ids.length).map(t => ({ title: t.name, lead: t.lead_id, rows: t.member_ids.map(id => byId.get(id)).filter(Boolean) }));
    const others = data.people.filter(p => !inTeam.has(p.id) && p.open_count);
    if (others.length) groups.push({ title: 'Not in a team', rows: others });
    return groups;
  }, [data, teamId]);

  if (!can('reports.view')) return <div className="content"><Empty title="Managers only">Ask an administrator for a role with “View portfolio and workload reports”.</Empty></div>;
  if (loading && !data) return <div className="content"><Loading /></div>;
  if (error) return <div className="content"><ErrorBox error={error} /></div>;
  const { totals: t, columns, stages, sprints } = data;
  const projQ = pid ? `project_id=${pid}` : '';
  const offSet = new Set(data.off_days || []);
  const stageCols = columns.filter(c => OPEN.includes(c.key));
  const stageMax = Math.max(1, ...data.projects.flatMap(p => stageCols.map(c => p.stages?.[c.key] || 0)));
  // Team members card: everyone in a team or with tasks / time, busiest today first
  const teamList = [...new Map(data.people.map(p => [p.id, p])).values()]
    .filter(p => data.teams.some(t2 => t2.member_ids.includes(p.id)) || p.open_count || p.hours_week)
    .sort((a, b) => (b.running - a.running) || ((b.days?.[data.today_ist] || 0) - (a.days?.[data.today_ist] || 0)) || ((b.hours_week || 0) - (a.hours_week || 0)) || a.name.localeCompare(b.name));
  const uniquePeople = [...new Map(peopleRows.flatMap(g => g.rows).map(r => [r.id, r])).values()]; // a person in two teams counts once in totals
  const openTotal = OPEN.reduce((a, k) => a + (stages[k] || 0), 0);
  const sprintPct = t.sprint_total ? Math.round((t.sprint_done / t.sprint_total) * 100) : 0;
  const typesTotal = data.types.reduce((a, x) => a + x.n, 0);

  return (
    <div className="content wide ov-page">
      <div className="page-head">
        <div className="grow"><h1>Manager overview</h1><p>Projects, tasks, sprints and team members at a glance.</p></div>
        <div className="ov-filter"><ProjectMultiSelect value={projectIds} onChange={setProjectIds} /></div>
      </div>

      {/* four questions a manager asks every day */}
      <div className="ov-q">
        {(() => {
          const sp = [...sprints.current].sort((a, b) => b.total - a.total)[0]; const pct = sp?.total ? Math.round((sp.done / sp.total) * 100) : 0;
          return (
            <Link className="ov-qt" style={{ '--c': '#D97706' }} to={sp ? `/board?sprint=${sp.id}` : '/sprint-planning'}>
              <span className="q">How is the sprint going?</span>
              {sp ? <><b>{pct}% done</b><span className="s">{sp.code} {sp.name} · {sp.done} of {sp.total} tasks · {sp.days_left <= 0 ? 'last day' : `${sp.days_left + 1} days left`}</span>
                <span className="ov-qbar"><i style={{ width: `${pct}%` }} /></span></> : <><b>—</b><span className="s">No sprint is running</span></>}
            </Link>
          );
        })()}
        <Link className="ov-qt" style={{ '--c': '#3E63DD' }} to={`/work-packages?${projQ}`}>
          <span className="q">How much work is open?</span><b>{t.open} tasks</b>
          <span className="s">{t.in_progress} in progress · {t.testing} in testing{t.unpicked ? <> · <span className="danger-text">{t.unpicked} not in a sprint</span></> : null}</span>
        </Link>
        <Link className="ov-qt" style={{ '--c': '#1F9D55' }} to="/user-board">
          <span className="q">How much did the team work?</span><b>{fmtHours(t.week_hours)}</b>
          <span className="s">this week{t.week_capacity ? ` · ${Math.round((t.week_hours / t.week_capacity) * 100)}% of capacity (${fmtHours(t.week_capacity)})` : ''}</span>
          <span className="ov-qbar"><i style={{ width: `${t.week_capacity ? Math.min(100, (t.week_hours / t.week_capacity) * 100) : 0}%` }} /></span>
        </Link>
        <div className="ov-qt" style={{ '--c': '#7C3AED' }}>
          <span className="q">Who is working right now?</span><b>{data.working.length ? `${new Set(data.working.map(w => w.user_id)).size} ${new Set(data.working.map(w => w.user_id)).size === 1 ? 'person' : 'people'}` : 'Nobody'}</b>
          <span className="s ov-working">{data.working.length ? data.working.slice(0, 4).map(w => <Link key={`${w.user_id}-${w.wp_id}`} to={`/wp/${w.wp_id}`} title={`${w.user_name} · ${w.wp_key} ${w.subject}`}><Avatar id={w.user_id} name={w.user_name} /></Link>) : 'no timer running'}{data.working.length > 4 && <span className="xs muted">+{data.working.length - 4}</span>}</span>
        </div>
      </div>

      <div className="ov-grid">
        <section className="panel">
          <div className="panel-head"><h3>Running sprints</h3><div className="actions"><Link className="btn sm ghost" to="/sprint-planning"><Icon name="flag" size={14} />Task Board</Link></div></div>
          <div className="panel-body ov-sprints">
            {!sprints.current.length && <Empty small>No sprint is running{pid ? ' for these projects' : ''}.</Empty>}
            {sprints.current.map(s => <SprintCard key={s.id} s={s} columns={columns} current />)}
            {sprints.planned.length > 0 && <>
              <h4 className="ov-subhead">Coming up</h4>
              <div className="ov-upcoming">
                {sprints.planned.map(s => (
                  <Link key={s.id} to={`/sprint-planning?sprint=${s.id}`} className="ov-up">
                    <span className="sp-code">{s.code}</span><span className="ellipsis grow">{s.name}</span>
                    <span className="xs muted">{fmtDate(s.start_date)} – {fmtDate(s.end_date)}</span><span className="xs"><b>{s.total}</b> tasks</span>
                  </Link>
                ))}
              </div>
            </>}
          </div>
        </section>

        <section className="panel">
          <div className="panel-head"><h3>Team members</h3><div className="actions"><Link className="btn sm ghost" to="/user-board">User Board</Link></div></div>
          <div className="table-wrap">
            <table className="table ov-team">
              <thead><tr><th>Member</th><th className="num">Open</th><th className="num">Closed</th><th className="num tm-hl">Spent today</th><th className="num tm-hl">This week</th></tr></thead>
              <tbody>
                {teamList.slice(0, showAllTeam ? undefined : 8).map(r => (
                  <tr key={r.id}>
                    <td><Link to={`/user-board?member=${r.id}&sprint_id=0&from=${data.today_ist}&to=${data.today_ist}&open=1`} className="tm-name">{r.running ? <i className="hm-run" title="Timer running now" /> : <i className="hm-run off" />}<span className="ellipsis">{r.name}</span></Link></td>
                    <td className="num">{r.open_count || 0}</td>
                    <td className="num">{r.closed_30 || 0}</td>
                    <td className="num tm-hl"><b>{fmtHours(r.days?.[data.today_ist] || 0)}</b></td>
                    <td className="num tm-hl">{fmtHours(r.hours_week || 0)}</td>
                  </tr>
                ))}
                {!teamList.length && <tr><td colSpan={5}><Empty small>No team members to show.</Empty></td></tr>}
              </tbody>
            </table>
          </div>
          <div className="tm-foot"><span><i className="hm-run" /> timer running now · Closed = last 30 days</span>
            {teamList.length > 8 && <button type="button" className="link-btn" onClick={() => setShowAllTeam(v => !v)}>{showAllTeam ? 'Show less' : `View all (${teamList.length})`}</button>}</div>
        </section>
      </div>

      <section className="panel">
        <div className="panel-head">
          <h3>Projects <span className="xs muted">{data.projects.length}</span></h3>
          <div className="actions">
            {sprints.current.length > 1 ? (
              <select value={gridSprint || data.grid_sprint?.id || ''} onChange={(e) => setGridSprint(e.target.value)} style={{ width: 'auto', height: 30, fontSize: 13 }} aria-label="Sprint for the hours grid">
                {sprints.current.map(x => <option key={x.id} value={x.id}>{x.code} · {x.name}</option>)}
              </select>
            ) : data.grid_sprint ? <span className="small muted">{data.grid_sprint.code} · {data.grid_sprint.name}</span> : <span className="small muted">No sprint running: last 7 days</span>}
          </div>
        </div>
        {!data.projects.length ? <Empty small>No projects.</Empty> : (<>
          <h4 className="ov-subhead hm-sub">Open tasks by stage <span className="xs muted">{openTotal} open</span></h4>
          <div className="table-wrap">
            <table className="table ov-table hm-table">
              <thead><tr><th>Project</th>{stageCols.map(c => <th key={c.key} className="hm-h"><i className="hm-dot" style={{ background: c.color }} />{c.name}</th>)}<th className="hm-h">Close (30 days)</th><th className="num">Open</th></tr></thead>
              <tbody>
                {data.projects.map(p => {
                  const open = stageCols.reduce((a, c) => a + (p.stages?.[c.key] || 0), 0);
                  return (
                    <tr key={p.id}>
                      <td><Link to={`/projects/${p.identifier}`} style={{ color: 'var(--ink)', fontWeight: 560 }} className="row"><span className="key" style={{ '--pc': p.color }}>{p.identifier}</span><span className="ellipsis">{p.name}</span></Link></td>
                      {stageCols.map(c => <td key={c.key} className="hm-td"><StageCell n={p.stages?.[c.key] || 0} max={stageMax} color={c.color} to={`/board?sprint=all&project=${p.id}`} /></td>)}
                      <td className="hm-td"><StageCell n={p.closed_30 || 0} max={stageMax} color="#7D8796" /></td>
                      <td className="num"><b>{open}</b></td>
                    </tr>
                  );
                })}
                <tr className="hm-total"><td>All projects</td>{stageCols.map(c => <td key={c.key} className="num">{stages[c.key] || 0}</td>)}<td className="num">{t.closed_30}</td><td className="num"><b>{openTotal}</b></td></tr>
              </tbody>
            </table>
          </div>
          <div className="ov-types hm-types">
            <span className="xs muted" style={{ alignSelf: 'center', marginRight: 4 }}>By type</span>
            {[...data.types].sort((a, b) => (a.name.toLowerCase() === 'task') - (b.name.toLowerCase() === 'task')).map(x => (
              <Link key={x.id} to={`/work-packages?type_id=${x.id}${projQ ? `&${projQ}` : ''}`} className={`ov-type${x.name.toLowerCase() === 'task' ? ' ov-type-task' : ''}`} style={{ '--tc': x.color }}>
                <span title={x.name}>{TYPE_SHORT[x.name.toLowerCase()] || x.name}</span><b>{x.n}</b><small>{typesTotal ? Math.round((x.n / typesTotal) * 100) : 0}%</small>
              </Link>
            ))}
          </div>
          <h4 className="ov-subhead hm-sub">Hours per day</h4>
          <div className="table-wrap">
            <table className="table ov-table hm-table">
              <thead><tr>
                <th>Project</th><th style={{ minWidth: 150 }}>Estimate vs spent</th>
                {data.days.map(d => <th key={d} className={`hm-h${d === data.today_ist ? ' today' : ''}${offSet.has(d) ? ' off' : ''}`} title={offSet.has(d) ? 'Weekend / holiday (Working calendar)' : undefined}>{dayLabel(d, data.today_ist)}</th>)}
                <th className="num">Total</th>
              </tr></thead>
              <tbody>
                {data.projects.map(p => {
                  const usual = Math.max(1, ...data.days.filter(d => !offSet.has(d)).map(d => p.days?.[d] || 0)) * 0.6; // the project's busier days set "on target"
                  const over = p.estimated && p.spent_all > p.estimated;
                  return (
                    <tr key={p.id}>
                      <td>
                        <Link to={`/projects/${p.identifier}`} style={{ color: 'var(--ink)', fontWeight: 560 }} className="row">
                          <span className="key" style={{ '--pc': p.color }}>{p.identifier}</span><span className="ellipsis">{p.name}</span>
                        </Link>
                        <div className="xs muted"><ProjectStatus status={p.status} /></div>
                      </td>
                      <td><div className={`ov-spent compact${over ? ' over' : ''}`}><span className="ov-qbar"><i style={{ width: `${p.estimated ? Math.min(100, (p.spent_all / p.estimated) * 100) : 0}%` }} /></span>
                        <span className="xs">{fmtHours(p.spent_all)} of {fmtHours(p.estimated)}</span></div></td>
                      {data.days.map(d => <td key={d} className="hm-td">{offSet.has(d) && !p.days?.[d] ? <span className="hm-c off" title="Weekend / holiday" /> : d > data.today_ist ? <span className="hm-c future" /> : <HeatCell h={p.days?.[d] || 0} cap={usual} today={d === data.today_ist} to={`/user-board?project=${p.id}&from=${d}&to=${d}&sprint_id=0`} />}</td>)}
                      <td className="num"><b>{fmtHours(p.total || 0)}</b></td>
                    </tr>
                  );
                })}
                <tr className="hm-total"><td colSpan={2}>All projects</td>
                  {data.days.map(d => <td key={d} className="num">{(offSet.has(d) || d > data.today_ist) && !data.projects.some(p => p.days?.[d]) ? '' : Math.round(data.projects.reduce((a, p) => a + (p.days?.[d] || 0), 0) * 10) / 10}</td>)}
                  <td className="num"><b>{fmtHours(Math.round(data.projects.reduce((a, p) => a + (p.total || 0), 0) * 10) / 10)}</b></td></tr>
              </tbody>
            </table>
          </div>
          <div className="hm-legend"><span>Cell colour: that day's hours compared with the project's busier days</span><span>· click a cell for the time logged that day</span></div>
        </>)}
      </section>
    </div>
  );
}
