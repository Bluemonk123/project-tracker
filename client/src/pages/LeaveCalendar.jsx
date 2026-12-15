// Time → Leave: who is away when, a month at a time. People add and remove their own leave (whole or half days);
// administrators and managers can do it for anyone. Capacity on the User Board, Task Board and Timelines leaves
// these days out for the person.
import { useMemo, useState } from 'react';
import { api, qs } from '../api.js';
import { useApp, useLoad } from '../context.jsx';
import Icon from '../components/Icon.jsx';
import { Loading, ErrorBox, Modal, Field, useAsync, confirmDialog } from '../components/ui.jsx';
import { fmtDate } from '../lib/format.js';

const TYPE_COLOR = { Casual: '#3B6EA8', Sick: '#C25B6B', Planned: '#2D7F14', Other: '#7A4FA3' };
const pad = (n) => String(n).padStart(2, '0');
const monthDays = (ym) => { const [y, m] = ym.split('-').map(Number); const n = new Date(Date.UTC(y, m, 0)).getUTCDate(); return Array.from({ length: n }, (_, i) => `${ym}-${pad(i + 1)}`); };
const shiftMonth = (ym, d) => { const [y, m] = ym.split('-').map(Number); const x = new Date(Date.UTC(y, m - 1 + d, 1)); return `${x.getUTCFullYear()}-${pad(x.getUTCMonth() + 1)}`; };

export default function LeaveCalendar() {
  const { activeUsers, me } = useApp();
  const now = new Date();
  const [ym, setYm] = useState(`${now.getFullYear()}-${pad(now.getMonth() + 1)}`);
  const days = useMemo(() => monthDays(ym), [ym]);
  const { data, loading, error, reload } = useLoad(() => api.get('/leaves' + qs({ from: days[0], to: days[days.length - 1] })), [ym]);
  const cal = useLoad(() => api.get('/work-calendar'), []);
  const [form, setForm] = useState(null);
  const [busy, run] = useAsync();
  const myId = data?.me || me?.user?.id || me?.id;
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

  const byUser = useMemo(() => {
    const m = new Map();
    for (const l of data?.leaves || []) { if (!m.has(l.user_id)) m.set(l.user_id, new Map()); m.get(l.user_id).set(l.day, l); }
    return m;
  }, [data]);
  const holidays = new Map((cal.data?.holidays || []).map(h => [h.day, h.name]));
  const off = new Set(cal.data?.off_days || [0, 6]);
  const people = useMemo(() => {
    const list = [...(activeUsers || [])];
    // people with leave this month first, then everyone else; me at the very top
    return list.sort((a, b) => (b.id === myId) - (a.id === myId) || (byUser.has(b.id) - byUser.has(a.id)) || a.name.localeCompare(b.name));
  }, [activeUsers, byUser, myId]);
  const canEdit = (uid) => uid === myId || data?.can_manage_others;
  const openAdd = (uid, day) => setForm({ user_id: String(uid || myId), from: day || today, to: day || today, portion: 'full', type: 'Casual', note: '' });
  const save = async (e) => {
    e.preventDefault();
    const ok = await run(() => api.post('/leaves', form), 'Leave saved');
    if (ok) { setForm(null); reload(); }
  };
  const remove = async (l) => {
    if (await confirmDialog({ message: `Remove ${l.user_name}'s leave on ${fmtDate(l.day, { year: true })}?`, confirmLabel: 'Remove', danger: true })
      && await run(() => api.del(`/leaves/${l.id}`), 'Leave removed')) reload();
  };
  const monthLabel = new Date(`${ym}-01T00:00:00Z`).toLocaleString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const totalFor = (uid) => [...(byUser.get(uid)?.values() || [])].reduce((s, l) => s + l.portion, 0);

  return (
    <div className="stack" style={{ gap: 14 }}>
      <div className="row wrap" style={{ gap: 8 }}>
        <button type="button" className="btn sm icon" onClick={() => setYm(shiftMonth(ym, -1))} aria-label="Previous month"><Icon name="chevronLeft" size={14} /></button>
        <b style={{ minWidth: 150, textAlign: 'center' }}>{monthLabel}</b>
        <button type="button" className="btn sm icon" onClick={() => setYm(shiftMonth(ym, 1))} aria-label="Next month"><Icon name="chevronRight" size={14} /></button>
        <span className="lv-legend">{Object.entries(TYPE_COLOR).map(([t, c]) => <span key={t}><i style={{ background: c }} />{t}</span>)}<span><i className="half" />Half day</span></span>
        <span className="spacer" />
        <button type="button" className="btn primary" onClick={() => openAdd(myId)}><Icon name="plus" />Add leave</button>
      </div>
      <p className="soft small" style={{ margin: 0 }}>Leave is left out of each person's capacity on the User Board, Task Board and Timelines. Week off days and holidays (shaded) come from the Working calendar. Click a day to add leave, or a leave to remove it.</p>
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : (
        <div className="panel lv-wrap">
          <div className="lv-scroll">
            <table className="lv-table">
              <thead>
                <tr>
                  <th className="lv-name">Person</th>
                  {days.map(d => { const wd = new Date(`${d}T00:00:00Z`).getUTCDay(); return (
                    <th key={d} className={`${off.has(wd) ? 'off' : ''}${holidays.has(d) ? ' hol' : ''}${d === today ? ' today' : ''}`} title={holidays.get(d) || undefined}><b>{Number(d.slice(8))}</b><i>{'SMTWTFS'[wd]}</i></th>
                  ); })}
                  <th className="num">Days</th>
                </tr>
              </thead>
              <tbody>
                {people.map(u => (
                  <tr key={u.id} className={u.id === myId ? 'me' : ''}>
                    <td className="lv-name">{u.name}{u.id === myId && <span className="xs muted"> (you)</span>}</td>
                    {days.map(d => {
                      const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
                      const closed = off.has(wd) || holidays.has(d);
                      const l = byUser.get(u.id)?.get(d);
                      return (
                        <td key={d} className={`${closed ? 'off' : ''}${d === today ? ' today' : ''}`}>
                          {l ? (
                            <button type="button" className={`lv-chip${l.portion < 1 ? ' half' : ''}`} style={{ '--lc': TYPE_COLOR[l.type] || '#3B6EA8' }}
                              title={`${l.type}${l.portion < 1 ? ' · half day' : ''}${l.note ? ` · ${l.note}` : ''}${canEdit(u.id) ? ' — click to remove' : ''}`}
                              onClick={() => canEdit(u.id) && remove(l)} disabled={!canEdit(u.id) || busy}>{l.portion < 1 ? '½' : l.type[0]}</button>
                          ) : !closed && canEdit(u.id) ? (
                            <button type="button" className="lv-add" onClick={() => openAdd(u.id, d)} aria-label={`Add leave for ${u.name} on ${fmtDate(d)}`} />
                          ) : null}
                        </td>
                      );
                    })}
                    <td className="num small">{totalFor(u.id) || ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {form && (
        <Modal title="Add leave" onClose={() => setForm(null)} footer={<>
          <button type="button" className="btn" onClick={() => setForm(null)}>Cancel</button>
          <button type="submit" form="leave-form" className="btn primary" disabled={busy}>Save leave</button>
        </>}>
          <form id="leave-form" className="form-grid" onSubmit={save}>
            <Field label="Person">
              <select value={form.user_id} disabled={!data?.can_manage_others} onChange={(e) => setForm({ ...form, user_id: e.target.value })}>
                {(data?.can_manage_others ? activeUsers : activeUsers.filter(u => u.id === myId)).map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </Field>
            <Field label="Type">
              <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>{(data?.types || Object.keys(TYPE_COLOR)).map(t => <option key={t}>{t}</option>)}</select>
            </Field>
            <Field label="From"><input type="date" value={form.from} required onChange={(e) => setForm({ ...form, from: e.target.value, to: form.to < e.target.value ? e.target.value : form.to })} /></Field>
            <Field label="To"><input type="date" value={form.to} min={form.from} required onChange={(e) => setForm({ ...form, to: e.target.value })} /></Field>
            <Field label="Length">
              <div className="row" style={{ gap: 14 }}>
                <label className="check"><input type="radio" checked={form.portion === 'full'} onChange={() => setForm({ ...form, portion: 'full' })} />Whole day{form.from !== form.to ? 's' : ''}</label>
                <label className="check"><input type="radio" checked={form.portion === 'half'} onChange={() => setForm({ ...form, portion: 'half' })} />Half day{form.from !== form.to ? 's' : ''}</label>
              </div>
            </Field>
            <Field label="Note (optional)"><input type="text" value={form.note} maxLength={300} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
            <p className="xs muted" style={{ gridColumn: '1 / -1', margin: 0 }}>Week off days and holidays in these dates are skipped.</p>
          </form>
        </Modal>
      )}
    </div>
  );
}
