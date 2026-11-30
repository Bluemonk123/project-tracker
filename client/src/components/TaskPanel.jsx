// The task side panel: a task opens over the page from the right (?task=<id> in the address, so Back closes it),
// used on the Task Board, Sprint Board and Sign-off pages. Cards deep inside a page open it with useOpenTask().
import { createContext, useContext, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import WpDetail from '../pages/WpDetail.jsx';

const OpenTask = createContext(null);
export const TaskOpenProvider = OpenTask.Provider;

// open a task: in the panel when the page has one, otherwise on its own page
export function useOpenTask() {
  const open = useContext(OpenTask);
  const nav = useNavigate();
  return open || ((id) => nav(`/wp/${id}`));
}

// onChanged: called when the task is changed in the panel (the page reloads its list)
export function useTaskPanel(onChanged) {
  const [sp, setSp] = useSearchParams();
  const id = Number(sp.get('task')) || null;
  const open = (tid) => { const p = new URLSearchParams(window.location.search); p.set('task', String(tid)); setSp(p); };
  const close = () => { const p = new URLSearchParams(window.location.search); p.delete('task'); setSp(p); };
  useEffect(() => {
    if (!id) return undefined;
    const onKey = (e) => { if (e.key === 'Escape' && !document.querySelector('.modal-backdrop, .modal-wrap, .modal')) close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const panel = id ? (
    <div className="tk-drawer-wrap" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="tk-drawer so-drawer" role="dialog" aria-label="Task">
        <WpDetail key={id} wpId={id} embedded onClose={close} onChanged={onChanged} />
      </div>
    </div>
  ) : null;
  return { open, close, panel, id };
}

// a task link that opens the panel (Ctrl / Cmd / middle click still open the full page)
export function TaskLink({ id, children, ...rest }) {
  const open = useOpenTask();
  return <a href={`/wp/${id}`} {...rest} onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); open(id); }}>{children}</a>;
}
