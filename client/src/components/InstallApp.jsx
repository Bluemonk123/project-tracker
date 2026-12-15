import { useEffect, useState } from 'react';
import Icon from './Icon.jsx';
import { Modal } from './ui.jsx';
import { useApp } from '../context.jsx';
import { isStandalone, isIos, isAndroid, canPrompt, promptInstall, onInstallChange } from '../lib/install.js';

function useInstallState() {
  const [, bump] = useState(0);
  useEffect(() => onInstallChange(() => bump(x => x + 1)), []);
  return { installed: isStandalone(), promptable: canPrompt() };
}

// How to install, when the browser cannot show its own prompt (iPhone / iPad, or a browser without one)
export function InstallHelp({ onClose }) {
  const ios = isIos(), android = isAndroid();
  return (
    <Modal title="Install Project Tracker" onClose={onClose} footer={<button type="button" className="btn primary" onClick={onClose}>Got it</button>}>
      <div className="install-help">
        <img src="/icon-192.png" alt="" width="64" height="64" />
        <p className="small" style={{ margin: 0 }}>Install it once and it opens from your home screen like any other app, full screen, signed in.</p>
      </div>
      {(ios || !android) && (
        <section className="install-steps">
          <h4><Icon name="phone" size={15} />iPhone / iPad (Safari)</h4>
          <ol>
            <li>Open this site in <b>Safari</b>.</li>
            <li>Tap the <b>Share</b> button (the square with an arrow, at the bottom or top of the screen).</li>
            <li>Choose <b>Add to Home Screen</b>, then <b>Add</b>.</li>
          </ol>
        </section>
      )}
      {(android || !ios) && (
        <section className="install-steps">
          <h4><Icon name="phone" size={15} />Android (Chrome)</h4>
          <ol>
            <li>Open this site in <b>Chrome</b>.</li>
            <li>Tap the <b>⋮</b> menu at the top right.</li>
            <li>Choose <b>Install app</b> (or <b>Add to Home screen</b>), then <b>Install</b>.</li>
          </ol>
        </section>
      )}
      {!ios && !android && (
        <section className="install-steps">
          <h4><Icon name="download" size={15} />Computer (Chrome or Edge)</h4>
          <ol><li>Click the install icon at the right end of the address bar, or ⋮ menu → <b>Install Project Tracker</b>.</li></ol>
        </section>
      )}
    </Modal>
  );
}

// "Install app" in the account menu (hidden once running as the installed app)
export function InstallMenuItem() {
  const { installed, promptable } = useInstallState();
  const [help, setHelp] = useState(false);
  if (installed) return null;
  return (
    <>
      <button type="button" className="menu-item" onClick={async () => { if (!(promptable && await promptInstall())) setHelp(!promptable); }}>
        <Icon name="download" size={16} />Install app
      </button>
      {help && <InstallHelp onClose={() => setHelp(false)} />}
    </>
  );
}

// A one-time bar on phones and tablets offering to install the app
export function InstallBanner() {
  const { toast } = useApp();
  const { installed, promptable } = useInstallState();
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem('pt-install-dismissed') === '1'; } catch { return false; } });
  const [help, setHelp] = useState(false);
  const mobile = isIos() || isAndroid();
  if (installed || hidden || !mobile) return null;
  const dismiss = () => { setHidden(true); try { localStorage.setItem('pt-install-dismissed', '1'); } catch { /* ignore */ } };
  return (
    <div className="install-banner" role="region" aria-label="Install the app">
      <img src="/icon-192.png" alt="" width="36" height="36" />
      <div className="grow"><b>Install Project Tracker</b><span className="xs">Open it from your home screen like an app.</span></div>
      <button type="button" className="btn sm primary" onClick={async () => {
        if (promptable) { if (await promptInstall()) { toast('Installing Project Tracker'); dismiss(); } }
        else setHelp(true);
      }}>Install</button>
      <button type="button" className="icon-btn" aria-label="Not now" onClick={dismiss}><Icon name="x" size={16} /></button>
      {help && <InstallHelp onClose={() => setHelp(false)} />}
    </div>
  );
}
