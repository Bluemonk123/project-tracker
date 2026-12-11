// Sprint Board / User Board switcher, shown in the same spot on both pages, for everyone who can open the Sprint Board.
import { useNavigate } from 'react-router-dom';
import { useApp } from '../context.jsx';

export default function BoardSwitch({ current }) {
  const nav = useNavigate();
  const { me } = useApp();
  if (me?.canSeeTasks === false) return null; // same rule as the Sprint Board in the menu
  const tabs = [['sprint', 'Sprint Board', '/board'], ['user', 'User Board', '/user-board']];
  return (
    <div className="subtabs board-switch" role="tablist" aria-label="Board">
      {tabs.map(([k, label, to]) => (
        <button key={k} type="button" role="tab" aria-selected={current === k} className={current === k ? 'active' : ''}
          onClick={() => { if (current !== k) nav(to); }}>{label}</button>
      ))}
    </div>
  );
}
