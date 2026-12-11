# Project Tracker

A self-hosted project management app for an office that builds several applications. It runs on one computer in the office; everyone else opens it in their browser. All data stays in a single folder on that computer.

It covers the same ground as OpenProject for day-to-day work:

| Area | What you get |
|---|---|
| Projects | One project per application, with a short key (CRM, HRMS…), colour, manager, dates, status (on track / at risk / off track) and sub-projects |
| Requirements | Requirement, Epic, Feature and User story types, with a requirements page that shows how far each requirement's tasks have got |
| Tasks | Tasks, bugs, features, milestones. Assignee, accountable person, priority, status, version, category, start and finish dates, estimates, % done, parent/child hierarchy, relations (blocks, precedes, duplicates), watchers, files, comments with @mentions, and a full change history |
| Views | Filterable and sortable list with saved views, grouping, bulk edit, CSV export and print. **Task Board** (Kanban) with the columns New, In Design, In Develop, In Testing, Closed and Rejected (plus a first **Tickets** column of open helpdesk tickets for Ticket Board users; drag a ticket onto a task column to turn it into a linked task, which solves the ticket when the task is closed), filtered by date range (this week Monday–Friday by default), employee and project, with drag and drop between columns (Administration → Types, statuses, priorities decides which Task Board column each status belongs to). Gantt chart (drag to reschedule, dependency arrows). Calendar. Roadmap of versions |
| Priority | P1 - Immediate, P2 - High, P3 - Normal (default), P4 - Low, shown as P1–P4 on Task Board cards; levels edited in Administration → Types, statuses, priorities |
| Source | Every task records where it came from: **Project** (created in the project), **Ticket** (converted from a ticket) or **Email** (converted from a ticket that arrived by email). Shown on the task page and Task Board card, and as a column, filter and CSV field in the work list |
| Working calendar | **Time → Working calendar**: working days allowed per priority (P1 1, P2 3, P3 5, P4 10 by default), weekly off days, daily working hours and holidays. A new task starts the day it is created and is due after its priority's working days (skipping off days and holidays); changing the priority sets the due date again, and a due date changed by hand never changes the priority. Open overdue work stays on the Task Board until done |
| Problem and solution | Each task has its subject, then **Problem** (what is wrong or needed) and **Solution** (how it was solved), shown together on the task page and on the new-task form; both are Markdown and recorded in the history |
| Design / develop / test | Each task can name a **Designer**, **Developer** and **Tester**. When the task moves to In Design, In Develop or In Testing (on the board or by changing its status), it is assigned to that stage's person automatically and they are notified. The task page shows how long it spent in each stage, hours logged per stage, how often it came back from testing, and who moved it when. Time logged on a task defaults to its current stage (Design, Development or Testing) |
| Project Board | One tab per project. Left, in one card: the project brief, then **Go live** (delivered version and phase, or Not Yet), **Delivery** (task count, tasks in UAT testing, latest release notes, all clickable), **Customer** (name and contact details, user personas with pain points, challenges and touch points, and demo / approval / interaction status) and **Tech stack** (development and database technologies with versions, hosting and code repository links for staging and production, environments). Right: the project documents, starting with seven standard ones that can be renamed, added to or deleted per project (01 Product Overview, 02 Business Requirements (BRD, with Business Rules & SOPs), 03 Personas & Journeys, 04 Permission & Security Rules, 05 Technical Architecture, 06 UAT & Disaster Recovery, 07 Design System), each with Download and Upload buttons (uploading again keeps earlier versions), **Release notes** (document name and version with uploaded files, collapsed by default; the newest version also shows under Delivery), an **Approvals** list in sections (each an accordion, newest open; each module has a first and second approver with a Done tick), and the project team (PdM, PM, BA, DT and members by role, collapsed by default). Permissions *Edit project brief, customer and customer user roles* and *Upload project documents* decide who can change them |
| Key people | Every project has a PdM (Product Manager), PM (Project Manager), BA (Business Analyst) and DT (Development Team). Each shows an **active link** when someone is mapped, a **broken link** when the person was removed (from the position or the project, or their account was locked or deleted), and a **question mark** when nobody was ever mapped. Shown on the projects list, manager overview, project overview and members page, with history of who was removed and when |
| Technologies | Each project lists the frameworks, languages, databases and tools it uses with the version in use. The app looks up the latest version, recent releases and support / end-of-life dates online (npm, PyPI, NuGet, Maven, Go, Cargo via deps.dev; Packagist; RubyGems; pub.dev; Flutter; GitHub; endoflife.date) and shows whether each is up to date, behind or out of support. For information only, cached for 12 hours. A company-wide Technologies page lists every project's stack. Two project permissions control changes: *Add, edit and remove technologies* (Project manager, Team lead) and *Update the version used* (also Developer and Business analyst), which lets people change just the version with the pencil next to it; each version shows who last updated it and when. The server needs internet access for this; everything else works offline |
| Teams | Teams of people, added to a project in one step. Drag members up or down to order each team (or use the arrow keys on the handle). Each team is a table: name, job title, **Current role → Future role** (multi-select: Backend Developer, Frontend Developer, Functional Testing, UAT, Product Master, DevOps, Product Manager, Project Manager, Business Analyst, Client Facing, System Admin), **Occupancy** (total % across projects, red above 100) and **Projects** (count; click for the list with each project's Product Manager and Project Manager and their emails). Occupancy is set per person in each project's Members page or on the Project Board's team card. Workload per person and per team |
| Ticket Board | A helpdesk for support tickets. Tickets are raised from the **Raise Ticket** button in the top bar (any signed-in person), from **Contact admin for access/issues** on the sign-in page (no account needed; optional email for replies; 5 per hour per computer), **by email** to the support mailbox (IMAP, checked every few minutes; replies to alert emails go back on their ticket; out-of-office replies and bounces are skipped) or by an agent with **New ticket** on the board. Each gets an 8-digit number from 10000001, starts Open in the Support group, and administrators and engineers are alerted. Up to 2 files of 5 MB (images, PDF, Office, zip), checked by extension and by content; SVG, HTML, scripts and files with macros are refused. The board shows Total / Solved / Unsolved / Unassigned / SLA breached, charts by status, priority and group, seven saved views and a filterable table; a ticket opens in a side panel (or at `/ticket-board/<number>`) with public replies, yellow internal notes, activity lines, **Submit as [status]**, **Take it**, saved replies (macros) and editable properties. Statuses Open, Pending, On hold (pauses the SLA clock) and Solved; SLA hours per priority (4 / 8 / 24 by default). Requesters follow their tickets on **Tickets Raised**, can reply (which reopens a pending or solved ticket) and never see internal notes; administrators see every ticket there and can close one with notes. Engineers are the members and lead of any team named with "Ticket" or "Support". Permissions *Ticket Board: Enable / Add / Edit* (off for every role until ticked). **Administration → Ticket Board** sets SLA hours, groups, saved replies, the outgoing mailbox (SMTP, with a backup mailbox) used to email requesters, and the incoming support mailbox (IMAP) for tickets by email |
| Managers | A manager overview across every project: status, progress, overdue work, next release, next meeting, and who is carrying how much work |
| Meetings | Daily stand-ups and weekly reviews as repeating series. Agendas (including linked tasks), stand-up updates (since last time, today, blockers) with a "fill from my work" button, attendance, outcomes, minutes, action items that become real tasks, and an automatic review summary of the week |
| Time | Estimated hours on every task (and hours spent so far when creating it). Log time against tasks, a weekly timesheet, a **Task hours** view (estimated, logged, logged in a period, remaining, over-estimate) and reports by person, project, activity, day, week or month (CSV export). The Task Board shows logged / estimated hours on each card and column with a quick Log button and totals for the period; the Project Board shows the project's logged vs estimated hours |
| Wiki | Markdown pages per project with sub-pages, version history and attachments, for specs and documentation |
| Roles | Built-in roles plus your own custom roles with fine-grained permissions, both global (e.g. Manager sees every project) and per project (e.g. Developer, QA, Viewer) |
| Other | In-app notifications, project announcements, global search, my page, dark mode, daily automatic backups |

## Requirements

- **Node.js 22.13 or newer** (the LTS version from <https://nodejs.org>). Nothing else: the database is built in.
- Windows 10/11, macOS or Linux.
- About 200 MB of disk space plus your data. 100 users is comfortably within what it handles.

## Install on the office laptop

1. Get **Node.js 22.13 or newer**, either way:
   - **With admin rights:** install the LTS version from <https://nodejs.org> (accept the defaults).
   - **Without admin rights:** download the portable ZIP from <https://nodejs.org/dist/latest-v24.x/> (the file ending in `-win-x64.zip`) and, after step 2, unzip it **into the app folder** so you have e.g. `ProjectTracker\node-v24.22.1-win-x64\node.exe`. `Project Tracker.bat` finds and uses it automatically. Nothing is installed on Windows.
2. Get this project onto the laptop, either:
   - on GitHub, click **Code → Download ZIP** and unzip it somewhere permanent that you can write to, e.g. `C:\ProjectTracker` or `Documents\ProjectTracker`, **or**
   - with Git: `git clone https://github.com/Bluemonk123/project-tracker.git C:\ProjectTracker`
3. Open the folder and double-click **`Project Tracker.bat`**, then press **1** (Start staging). On a computer that should not update itself, use **`tools\start.bat`** instead (Mac/Linux: `./tools/start.sh`).
   The first run installs components and builds the interface, which takes a minute or two and needs internet.
4. A window shows the addresses, for example:

   ```
   On this computer:      http://localhost:4000
   On the office network: http://192.168.1.25:4000
   ```

5. Open `http://localhost:4000` in your browser. The first screen asks you to create the **administrator** account and name the app.
6. Keep the window open while people use the app. Closing it stops the app.

### Letting colleagues in

- Give colleagues the **office network** address shown in the window (e.g. `http://192.168.1.25:4000`).
- The first time, Windows may ask whether to allow Node.js through the firewall. Choose **Allow** for *Private networks*.
- If colleagues cannot connect, check the laptop is on the same network, and that the firewall allows port 4000. Adding a firewall rule needs admin rights; without them, ask IT to allow inbound TCP port 4000 (or `node.exe`) on the private network.
- Laptop IP addresses can change. Ask IT to give the laptop a fixed (reserved) IP address so the link keeps working.

### Adding people

Go to **Administration → Users → New user**. Give each person:

- a **global role**: *Manager* (sees and monitors every project, the manager overview and reports) or *Employee* (sees only projects they are a member of);
- teams they belong to.

Then open a project → **Members → Add members** to add people or a whole team with a project role (*Project manager*, *Team lead*, *Developer*, *QA / Tester*, *Viewer*).

Create your own roles in **Administration → Roles and permissions**, and adjust types, statuses and priorities under **Types, statuses, priorities**.

## Try it with sample data

On a fresh install (before creating any projects) you can load three sample projects, seven people, tasks, meetings and time entries:

```
npm run demo
```

Every sample person signs in with the password `demo12345` (e.g. `priya@office.local` is a manager, `rahul@office.local` a developer). If no admin exists yet it also creates `admin@office.local`. Delete the `data` folder afterwards to start clean.

## Your data and backups

Everything lives in the **`data`** folder next to `Project Tracker.bat`:

| Path | Contents |
|---|---|
| `data/tracker.db` | The database (all projects, tasks, meetings, users…) |
| `data/uploads/` | Uploaded files |
| `data/backups/` | Automatic daily copies of the database (the last 14 are kept) |

- **Automatic copies to another folder:** Administration → Backups → *Copy backups to a folder*. Choose a folder (best on a second drive or USB drive), how often (every 1–24 hours) and how long to keep copies. Each copy holds a compressed database (`database/tracker-….db.gz`) and the uploaded files, plus a *HOW TO RESTORE* note.
- **Back up:** Administration → Backups → *Back up now* and *Download*, or copy the whole `data` folder while the app is stopped. Keep a copy off the laptop (USB drive, shared drive).
- **Move to another computer:** stop the app, copy the `data` folder into the new installation, start it.
- **Restore a backup:** stop the app, replace `data/tracker.db` with the backup file (renamed to `tracker.db`), start it.

## Updating

**Windows (staging, `Project Tracker.bat` option 1):** nothing to do, it installs each new version by itself.

**Windows (`tools\start.bat`):** close the Project Tracker window and double-click **`tools\update.bat`**. It:

1. downloads the latest version from GitHub (no Git or admin rights needed),
2. saves a copy of your database to `data\backups\before-update`,
3. replaces the program files while leaving `data`, `node_modules` and a portable `node-v…` folder alone,
4. starts the app, which reinstalls and rebuilds itself if anything changed.

**Mac:** stop the app, then double-click **`tools/update.command`** (or run `./tools/update.sh` in Terminal). It works the same way: backs up the database, gets the latest version (with Git if the folder is a Git copy, otherwise by ZIP) and starts the app. To just start the app, double-click **`start.command`**.

**Linux:** `./tools/update.sh`.

`tools/start.bat` / `tools/start.sh` always check whether the code changed since the last build and rebuild only when needed, so you never have to delete anything by hand. Your data is never overwritten by an update; the database is upgraded automatically on start.

## Start automatically when the laptop starts (Windows)

1. Press `Win + R`, type `shell:startup`, press Enter.
2. Right-click in that folder → **New → Shortcut**, and point it at `Project Tracker.bat` (or use option 3 in `Project Tracker.bat`, which does this for staging).

The app then starts each time you sign in to Windows.

## Settings

Set these as environment variables if you need to change the defaults:

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `4000` | Port the app listens on |
| `DATA_DIR` | `./data` | Where the database, uploads and backups are kept |
| `MAX_UPLOAD_MB` | `25` | Largest file people can attach. Normally set in **Administration → General** instead; this variable overrides it |
| `DISABLE_TIMERS` | (off) | Set to `1` on hosting that does not allow background timers (e.g. Hostinger Cloud). Then use `CRON_KEY` |
| `CRON_KEY` | (none) | A long random text (16+ characters). Enables `GET /api/cron?key=<CRON_KEY>`, which runs the scheduled jobs that are due: the daily backup, the backup copy and the support-mailbox check. Have the host's Cron Jobs call it every 5 minutes, e.g. `curl -s "https://your-site/api/cron?key=..."` |
| `TRUST_PROXY` | (off) | Set to `1` when the app runs behind the host's proxy (e.g. Hostinger), so visitors' addresses and HTTPS are seen correctly |

On Windows: `set PORT=8080` then `tools\start.bat`, in the same Command Prompt window.

## Branches: staging and production

- `main`: everyday changes. The office copy (staging) runs with **`Project Tracker.bat`** (option 1, Start staging; option 2 copies the live data in; option 3 starts it at sign-in), which checks GitHub every 30 seconds and installs each new `main` version by itself (database backed up first; `data`, `node_modules` and Node.js never touched). A striped STAGING bar marks it.
- `production`: what runs on the live site. Hostinger deploys this branch automatically on every push.
- Releasing: move `production` to the tested `main` (`git push origin main:production`). Check it went live at `https://<domain>/api/health`: `build.commit` shows the deployed commit.

## Hosting on Hostinger Cloud (no VPS)

1. **hPanel → Websites → Add website → Node.js app**, connect GitHub repo `Bluemonk123/project-tracker`, branch `production` (auto-deploy on).
2. Node.js version **22.x** (the app needs 22.13 or newer; with an older one it stops with a clear message in the app log).
3. Build command: `npm ci --include=dev && npm run build` · Start command: `npm start` (or entry file `server/start.js`).
4. Environment variables (do not set `PORT`; Hostinger sets it):
   - `DATA_DIR=/home/<hostinger-user>/tracker-data`: outside `hbuilds`/`public_html`, so redeploys never touch the data
   - `DISABLE_TIMERS=1`
   - `CRON_KEY=<long random text>`
   - `TRUST_PROXY=1`
5. **hPanel → Advanced → Cron Jobs**, every 5 minutes: `curl -s "https://<your-domain>/api/cron?key=<CRON_KEY>" > /dev/null`
6. Open the site. On a new install, create the first administrator; to bring the office data, see below.
7. Upload test: attach a ~20 MB file to a task. If it fails, lower the limit in **Administration → General**.
8. Download a backup from **Administration → Backups** every week and keep it off the server.

**Moving the office data:** close the app on the office PC, then copy `tracker.db` and the `uploads` folder from its `data` folder into `tracker-data` (hPanel File Manager), and restart the Node.js app.
**Updating:** push to GitHub, then redeploy in hPanel. The data folder stays as it is.

## Docker (optional)

```
docker compose up -d
```

Data is kept in `./data` on the host.

## For developers

```
npm install
npm run dev     # API on :4000 with auto-reload, interface on http://localhost:5173
npm test        # API tests on a throwaway database
npm run build   # production build of the interface into client/dist
```

- `server/` Express API on Node's built-in SQLite (`node:sqlite`). `schema.sql` is the data model, `permissions.js` the permission catalogue and default roles, `routes/` the endpoints.
- `client/` React app built with Vite.
- Sessions are HTTP-only cookies; passwords are hashed with scrypt.
- Meeting times are stored as the office's local time; other timestamps are UTC.
