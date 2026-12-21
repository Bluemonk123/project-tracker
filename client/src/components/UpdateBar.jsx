// When a new version of the app is installed on the server (staging updates itself; production after a release),
// open tabs and the installed app load it by themselves: the page compares its own script with the server's
// (every 30 s and when the tab comes back into view) and reloads. It waits while someone is typing or has a
// window open, so nothing they are writing is lost, then reloads as soon as they're done.
import { useEffect, useState } from 'react';

const CHECK_MS = 30_000;
const currentScript = () => document.querySelector('script[type="module"][src*="/assets/index-"]')?.getAttribute('src') || null;

// busy = typing in a field / editor, or a pop-up window is open
function busy() {
  const a = document.activeElement;
  if (a && (a.isContentEditable || (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && !['checkbox', 'radio', 'button', 'submit'].includes(a.type)))) return true;
  return !!document.querySelector('.modal, [role="dialog"]');
}

export default function UpdateBar() {
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    const mine = currentScript();
    if (!mine) return undefined; // development mode
    const check = async () => {
      try {
        const html = await fetch('/', { cache: 'no-store' }).then(r => (r.ok ? r.text() : ''));
        const now = (html.match(/src="(\/assets\/index-[^"]+\.js)"/) || [])[1];
        if (now && now !== mine) setFresh(true);
      } catch { /* server restarting or offline: try again at the next check */ }
    };
    const t = setInterval(check, CHECK_MS);
    const onShow = () => { if (!document.hidden) check(); };
    document.addEventListener('visibilitychange', onShow);
    check();
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onShow); };
  }, []);
  // a new version is there: reload as soon as nobody is typing or in a pop-up window
  useEffect(() => {
    if (!fresh) return undefined;
    const go = () => { if (!busy()) window.location.reload(); };
    go();
    const t = setInterval(go, 3000);
    return () => clearInterval(t);
  }, [fresh]);
  if (!fresh) return null;
  return (
    <div className="update-bar" role="status">
      <span>A new version of Project Tracker is ready. It loads as soon as you finish what you're typing.</span>
      <button type="button" className="btn sm primary" onClick={() => window.location.reload()}>Load now</button>
    </div>
  );
}
