import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { setupInstall, resetApp } from './lib/install.js';
import { BrowserRouter, Routes, Route, Navigate, useOutletContext, useParams } from 'react-router-dom';
import '@fontsource-variable/instrument-sans';
import './styles.css';
import { AppProvider, useApp } from './context.jsx';
import { ConfirmHost, Loading, Toasts } from './components/ui.jsx';
import Layout from './components/Layout.jsx';
import { Login, Setup, FirstPassword, ResetPassword } from './pages/Auth.jsx';
import UpdateBar from './components/UpdateBar.jsx';
import MyPage from './pages/MyPage.jsx';
import Overview from './pages/Overview.jsx';
import Projects from './pages/Projects.jsx';
import ProjectLayout from './pages/project/ProjectLayout.jsx';
import ProjectOverview from './pages/project/ProjectOverview.jsx';
import WorkPackages from './pages/WorkPackages.jsx';
import WpDetail from './pages/WpDetail.jsx';
import Requirements from './pages/project/Requirements.jsx';
import KanbanBoard from './pages/KanbanBoard.jsx';
import Gantt from './pages/project/Gantt.jsx';
import Calendar from './pages/project/Calendar.jsx';
import Roadmap from './pages/project/Roadmap.jsx';
import Meetings from './pages/Meetings.jsx';
import MeetingDetail from './pages/MeetingDetail.jsx';
import Time from './pages/Time.jsx';
import Wiki from './pages/project/Wiki.jsx';
import DataSecurity from './pages/project/DataSecurity.jsx';
import Technologies from './pages/project/Technologies.jsx';
import TechOverview from './pages/TechOverview.jsx';
import ProjectBoard from './pages/ProjectBoard.jsx';
import Trash from './pages/Trash.jsx';
import SprintPlanning from './pages/SprintPlanning.jsx';
import UserBoard from './pages/UserBoard.jsx';
import Timelines from './pages/Timelines.jsx';
import Members from './pages/project/Members.jsx';
import ProjectSettings from './pages/project/ProjectSettings.jsx';
import Activity from './pages/project/Activity.jsx';
import Teams from './pages/Teams.jsx';
import Notifications from './pages/Notifications.jsx';
import Research from './pages/Research.jsx';
import SignOff from './pages/SignOff.jsx';
import Profile from './pages/Profile.jsx';
import Admin from './pages/Admin.jsx';
import TicketBoard from './pages/tickets/TicketBoard.jsx';
import { TicketPage } from './pages/tickets/TicketScreen.jsx';
import TicketsRaised from './pages/tickets/TicketsRaised.jsx';

// Project tabs reuse the global pages, scoped to the current project.
function InProject({ Component }) {
  const { project, reloadProject } = useOutletContext();
  return <Component project={project} reloadProject={reloadProject} />;
}
function NotFound() {
  return <div className="content"><div className="empty"><h3>Page not found</h3><p>The link may be old, or you may not have access.</p><a className="btn" href="/">Go to my page</a></div></div>;
}
function WikiRoute() {
  const { project } = useOutletContext();
  const { pageId } = useParams();
  return <Wiki project={project} pageId={pageId} />;
}

// Start-up screen: a spinner; if it takes more than 12 s (slow or stuck connection), offer Try again and
// Reset app (clears the installed app's saved copy) so nobody is left on an endless loading screen.
function BootScreen({ error }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => { const t = setTimeout(() => setSlow(true), 12000); return () => clearTimeout(t); }, []);
  return (
    <div className="boot">
      {!error && <span className="spinner" aria-label="Loading" />}
      {error && <div className="boot-msg"><b>Cannot reach the server</b><span>{error}</span></div>}
      {!error && slow && <div className="boot-msg"><b>This is taking longer than usual</b><span>Check the connection, then try again.</span></div>}
      {(error || slow) && (
        <div className="boot-actions">
          <button type="button" className="btn primary" onClick={() => location.reload()}>Try again</button>
          <button type="button" className="btn ghost" onClick={resetApp} title="Clears the app's saved copy and loads it fresh">Reset app</button>
        </div>
      )}
    </div>
  );
}

function Root() {
  const { loading, me, meta, needsSetup, error } = useApp();
  if (loading || (me && !meta)) return <BootScreen />;
  if (error) return <BootScreen error={error} />;
  if (needsSetup) return <Setup />;
  if (location.pathname === '/reset-password') return <ResetPassword />;
  if (!me) return <Login />;
  if (me.user?.must_change_password) return <FirstPassword />;
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<MyPage />} />
        <Route path="overview" element={<Overview />} />
        <Route path="projects" element={<Projects />} />
        <Route path="projects/:key" element={<ProjectLayout />}>
          <Route index element={<ProjectOverview />} />
          <Route path="work-packages" element={<InProject Component={WorkPackages} />} />
          <Route path="requirements" element={<InProject Component={Requirements} />} />
          <Route path="board" element={<InProject Component={KanbanBoard} />} />
          <Route path="gantt" element={<InProject Component={Gantt} />} />
          <Route path="calendar" element={<InProject Component={Calendar} />} />
          <Route path="roadmap" element={<InProject Component={Roadmap} />} />
          <Route path="meetings" element={<InProject Component={Meetings} />} />
          <Route path="time" element={<InProject Component={Time} />} />
          <Route path="wiki" element={<WikiRoute />} />
          <Route path="wiki/:pageId" element={<WikiRoute />} />
          <Route path="technologies" element={<InProject Component={Technologies} />} />
          <Route path="security" element={<InProject Component={DataSecurity} />} />
          <Route path="members" element={<InProject Component={Members} />} />
          <Route path="activity" element={<InProject Component={Activity} />} />
          <Route path="settings" element={<InProject Component={ProjectSettings} />} />
        </Route>
        <Route path="work-packages" element={<WorkPackages />} />
        <Route path="board" element={<KanbanBoard />} />
        <Route path="project-board" element={<ProjectBoard />} />
        <Route path="sprint-planning" element={<SprintPlanning />} />
        <Route path="trash" element={<Trash />} />
        <Route path="user-board" element={<UserBoard />} />
        <Route path="timelines" element={<Timelines />} />
        <Route path="technologies" element={<TechOverview />} />
        <Route path="ticket-board" element={<TicketBoard />} />
        <Route path="ticket-board/:no" element={<TicketPage />} />
        <Route path="tickets-raised" element={<TicketsRaised />} />
        <Route path="wp/:id" element={<WpDetail />} />
        <Route path="meetings" element={<Meetings />} />
        <Route path="meetings/:id" element={<MeetingDetail />} />
        <Route path="time" element={<Time />} />
        <Route path="teams" element={<Teams />} />
        <Route path="research" element={<Research />} />
        <Route path="signoff" element={<SignOff />} />
        <Route path="notifications" element={<Notifications />} />
        <Route path="profile" element={<Profile />} />
        <Route path="admin/*" element={<Admin />} />
        <Route path="login" element={<Navigate to="/" replace />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}

// A bar across the top on the testing copy (APP_ENV=staging), so nobody mistakes it for the live site.
function StagingBar() {
  const [info, setInfo] = useState(null);
  useEffect(() => {
    fetch('/api/health', { cache: 'no-store' }).then(r => r.json()).then(h => {
      if (h.env === 'staging') { setInfo(h); document.title = `STAGING · ${document.title.replace(/^STAGING · /, '')}`; }
    }).catch(() => {});
  }, []);
  if (!info) return null;
  return <div className="staging-bar">STAGING: test copy on this computer, not the live site{info.build?.commit ? ` · version ${info.build.commit}` : ''}</div>;
}

// the theme chosen in the account menu (Light / Dark), applied before the first paint
try { const t = localStorage.getItem('pt-theme'); if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t); } catch { /* ignore */ }

setupInstall();
createRoot(document.getElementById('root')).render(
  <StrictMode>
    <AppProvider>
      <BrowserRouter>
        <StagingBar />
        <UpdateBar />
        <Root />
        <ConfirmHost />
        <Toasts />
      </BrowserRouter>
    </AppProvider>
  </StrictMode>,
);
