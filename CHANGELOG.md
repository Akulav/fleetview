# Changelog

All notable changes to FleetView are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).
Older versions are described on the [releases page](https://github.com/Akulav/fleetview/releases).

## [Unreleased]

### Changed

- README in the shared layout (Features, Credits).

## [0.8.1] - 2026-12-21

### Added

- [docs/API.md](docs/API.md): the full API reference (console API, agent wire protocol, setup file format, configuration).
- [docs/RELEASING.md](docs/RELEASING.md): versions, the changelog and how a tag becomes a release with checksums.

### Changed

- Releases follow the convention shared by every Akulav app ([docs/RELEASING.md](docs/RELEASING.md)): pushing a `vX.Y.Z` tag publishes the source archives with `fleetview-X.Y.Z-SHA256SUMS.txt`. The `FleetView-X.Y.Z.zip` attachment is gone: the master runs from the source and compiles the agent itself.
- The root `package.json` carries the release version (it said 1.0.0); CI checks it equals the `Cargo.toml` workspace version.
- Links point at the repository's current name, `Akulav/fleetview`.

## [0.8.0] - 2026-12-12

### Changed
- **New console layout.** The web console is rebuilt around one workspace that fits on a single screen: the
  computer list on the left, the fleet or the picked computers in the middle, and actions plus activity on the
  right. Click a computer to open it in place, Ctrl/Shift-click to pick several; the same actions panel then works
  on one PC, the picked PCs or the whole fleet (all online, or all and wait for offline ones).
- **One PC, one page.** The PC view shows live CPU/memory/disk/internet/security, a performance chart, programs,
  startup apps, accounts, history and a screenshot side by side with the clean checklist, system details and notes,
  so everyday work on a PC needs no switching between pages.
- **Progress stays on the page.** Jobs, batches, installs and uploads show their progress in the activity panel
  next to the controls, with per-PC results, retry and cancel inline. Pop-up windows, drawers (except the password
  vault), the command palette and browser confirm dialogs are gone: risky buttons ask for a second click instead.
- Tasks, presets and multi-step runs are built in the actions panel (reorder, stop on failure, restart at the end);
  Scripts, Startup apps and Settings are single pages with the same activity panel. The login page is unchanged.

## [0.7.0] - 2026-11-30

### Security
- **PowerShell quoting fixed.** Values put into the scripts agents run as SYSTEM (account names and passwords,
  startup-entry names and commands, rename targets, task options, uninstall strings) were quoted by doubling only
  the ASCII `'`. PowerShell also ends a single-quoted string at the typographic quotes ‘ ’ ‚ ‛, so a value such as
  `x’; <command>; ‘` ran `<command>` as SYSTEM. Startup-entry names come from the PC itself, so a local user could
  plant one that runs when an admin disables or enables it in the console. All six copies of the quoting helper
  are now one (`master/src/ps.js`) that doubles every quote character and drops NUL; a test runs the quoted values
  through the real PowerShell and checks they come back unchanged.

### Added
- **Hardware inventory:** every graphics adapter (NVIDIA, AMD, Intel, Qualcomm, virtual/remote adapters marked as
  such) with its dedicated VRAM, driver version and whether it is discrete or integrated, and the PC's NPUs
  (Intel AI Boost, AMD Ryzen AI, Qualcomm Hexagon). Read from Windows' list of present devices (SetupAPI), shown on
  the PC's page.

### Changed — less traffic, less disk
- **Readings-only telemetry:** after a full report, agents send only what changes between reports (CPU, memory,
  free disk space, uptime, user): 107 bytes instead of 453 per report (−76 %). A full report still goes out
  whenever anything else changes (IPs, disks, hostname, GPUs…), when the master asks, and every 30 minutes.
  The master announces support in its `HelloAck`; older masters keep getting full reports, and older agents keep
  working with this master.
- **The master writes `agents.json` at most once a minute for telemetry** (other changes still within half a
  second). Before, every agent's report rewrote the whole file: with 50 PCs (about 1.7 MB) that was up to ~100
  rewrites, roughly 150 MB written per minute. `metrics.json` likewise from every 5 s to every 60 s.
- **CPU usage** is the average since the previous report, from one sampler kept between reports, instead of a
  250 ms snapshot (which also slept a quarter of a second every report). GPUs/NPUs are looked up every 10 minutes.
- **Heartbeats only when the connection is quiet** (anything else sent in the last 20 s already proves it is alive).
- **Reconnect back-off has jitter** (±25 %), so after a master restart the fleet doesn't reconnect in the same second.
- **Console look:** the AutoNode / AkulavBox palette (background `#f4f6fa` / `#0a0c11`, accent `#2d6fe8`, the blue →
  indigo brand gradient on primary buttons, Geist / Segoe UI Variable), light and dark.

### Fixed
- The end-to-end test for the e-Management URL sync could fail when the agent restarted (to apply the URL) before
  its answer arrived; the re-check after reconnecting then correctly reports "ok", which the test now accepts.

## [0.6.0] - unreleased

### Added — password vault and two-step sign-in
- **Passwords tab:** a zero-knowledge password vault (PBKDF2-SHA256 600k → AES-256-GCM in the browser; the
  server stores only ciphertext and rejects anything else). Folder tree, instant search (Ctrl+K), favorites and
  recently used, one-click copy with a 30-second clipboard clear, password generator, add / edit / move / delete,
  "connect" for servers (.rdp file or ssh command, never the password), auto-lock after 5 minutes, encrypted
  backup and restore, unencrypted CSV export behind the master password, change master password, metadata-only
  activity log. Works on phones.
- **Import from KeePassXC** in the browser: `.kdbx` (KDBX 4 with Argon2d/id or AES-KDF, AES-256 or ChaCha20)
  and CSV exports, with a preview and duplicate skipping. Argon2, BLAKE2b, ChaCha20 and the KDBX reader are
  written here (no third-party code) and tested against Node's own implementations and a real KeePassXC file.
- **Two-step sign-in (TOTP)** in Settings → Security with a QR code; required for the vault. Codes work once;
  turning 2FA on or off signs out other sessions; failures count toward the sign-in lockout.
- **Recovery codes:** turning on 2FA gives 10 one-time codes (copy / download / print) that replace an
  authenticator code at sign-in or for sensitive actions. Stored as hashes, each use logged with the count left,
  a new set (password + code) voids the old one.

### Added — PC management
- **Rename PCs** from a PC's page or in bulk from the selection bar with a pattern (`PC-###` → PC-001, PC-002…),
  with a live preview and the NetBIOS rules checked as you type (15 characters, letters/digits/hyphens, not
  all digits, no leading/trailing hyphen; names in use are refused). Runs `Rename-Computer -Force` as SYSTEM, with
  an optional restart after a warning. PCs show *restart pending* until they come back under the new name, and a
  rename already pending on the PC is detected.
- **Startup apps** tab on each PC: Run/RunOnce keys (HKLM, WOW6432Node, every loaded user hive), the common and
  per-user Startup folders, and logon/boot scheduled tasks, with source, command and state. **Disable/Enable**
  the way Task Manager does (`StartupApproved` values; `Disable-ScheduledTask` for tasks).
- **Startup** page: scans the online PCs and shows which startup entries are on how many PCs and how many have
  them enabled, with "disable on all".
- **Scripts** page: a library of saved PowerShell scripts (create, edit, delete) to run on one PC, the selection,
  all online or all PCs (offline ones when they connect), with each PC's result (the script's last line) in
  Activity. A script can run **automatically once on every new PC**. Starts with a commented, conservative
  Windows 10/11 debloat example (consumer apps, consumer features and suggestions, telemetry to the minimum;
  never the Store, Defender, Windows Update or Edge).
- Tests: unit and API tests for all of the above (`test/manage.test.js`, including a PowerShell syntax check of
  every generated script) and end-to-end tests with the real agent.

### Added — bulk changes, security, performance
- **Apply** tab: pick changes (tasks, saved scripts, *mark as cleaned*), order them, pick computers (filters:
  online, not cleaned, cleaned, search), run. Each PC runs the list in order as one action (`batch` job) with a
  result per step; Retry resumes at the failed step. Ready-made lists: New PC setup, Clean-up, Secure, Health
  check, Fix & install updates.
- **Security baseline** task: every Defender module on (and the policies that disabled them removed), firewall,
  SmartScreen, UAC, SMBv1/AutoRun/Guest off, RDP with NLA; attack surface reduction rules (standard / audit /
  block all / leave), optional Controlled folder access; Defender left alone behind another antivirus.
  **Security check** task (read-only).
- **Adblocker in all browsers**: uBlock Origin Lite (Chrome, Edge, Brave) and uBlock Origin (Firefox) through
  browser policies, and a task to remove it.
- **Repair Windows Update** task.
- **Cleaned** mark per PC (date, who, note, history), on the PC's page, in a run, or for the selection; a
  *Not cleaned* filter.
- **Performance history**: CPU/memory from telemetry (hourly 14 days, daily 6 months), **snapshots** (30 s CPU,
  memory, commit, processes, boot time, top programs), **internet speed tests** (on demand or scheduled, one PC
  at a time), and a before/after comparison around the cleaned mark, per PC and for the fleet.
- **Accounts** separate people's accounts from Windows defaults and setup leftovers (`defaultuser0`).

### Changed — new console design
- **New layout:** a sidebar with icons (Home; Devices: Computers, Apply changes, Activity; Configure: Scripts,
  Startup apps; Security: Passwords; Admin: Settings) that collapses to icons, with a slide-out menu on phones;
  a header with the page title and search. Every page has its own address (`#/computers`…), so Back and
  bookmarks work.
- **Home dashboard:** online, need attention, actions running, cleaned and average internet speed at a glance;
  a *Needs attention* list (long offline, disk ≥ 90 %, memory ≥ 92 %, security check failed, recent failures,
  MoldSign bridge, agent update, pending restart), fleet health bars, recent activity and quick actions.
- **Search everything with Ctrl+K** (or `/`): computers, pages and actions, from anywhere.
- **Computers** is a sortable grid (click a column) with a status column, issue badges, a *Needs attention*
  filter, a tag filter, and a tidier selection bar (main actions plus *More*).
- **PC page** is a full page with its own address (`#/pc/<id>/<tab>`, so Back and bookmarks work) instead of a
  panel: the computer list on the left (↑/↓ to switch), a header with the PC's status, user, IP and Windows,
  four main actions and a *More* menu, and tabs Overview, Programs, Startup apps, Accounts, History and a new
  **Settings** tab with everything for that PC: name, tags and notes (edited in place), cleaned mark, security
  baseline, adblocker, Windows Update check/install/repair, clean-up, snapshot and speed test, screenshot,
  message, PowerShell, saved scripts, restart/shut down/cancel, agent version/update/settings/refresh, and
  removing it from the list.
- **Stay on the page:** an **Activity column** on the right of every page shows what is running (with
  progress) and the latest results; a job expands in place with each PC's result, its output, Retry and
  Cancel. Starting something no longer opens a panel or pops a notification — it appears at the top of the
  column (which slides over the page on narrow screens; a notification only when the column is hidden). The
  Maintenance panel is gone: one PC → its Maintenance tab, where tasks with options (security baseline,
  restart…) open them inside their own row; several PCs → Apply changes, where every task has a ▶ to run it
  at once.
- **Even layout:** equal columns and card heights on Home, the PC page and its tabs, Apply changes; grids
  follow the space they actually get (one column when the activity column makes the page narrow). Home's
  recent-activity card moved into the Activity column.
- **No stale "Failed" badges:** a failure no longer flags a PC once the same action succeeded there
  afterwards, and an uninstall that reports an error but whose program is gone from the PC's program list is
  recorded as uninstalled.
- **Clean checklist, and automatic "cleaned":** a PC is marked cleaned by itself (by *auto*) the moment all of
  these hold: security baseline applied, a security check done, adblocker installed (and not removed since),
  Windows Update repaired, checked and installed, the clean-up run, and exactly two accounts besides Windows'
  own, one of them named *Admin*. The checklist (x/8, green ✓ per item, what's missing) is on the PC's
  Overview and Maintenance tabs and in the Cleaning page; **Run what's missing** opens Apply changes with
  exactly the missing tasks, for one PC or many. A mark set by hand is never removed.
- Each PC keeps its last result per task (and its last account list) on the master, so statuses survive the
  Activity history being trimmed; they are filled from the existing history on the first start.
- New **Read local accounts** task (for batches and the checklist). *New PC setup* now runs everything the
  checklist needs.
- **Check for Windows updates** no longer reports "updates waiting" as a failure: the check worked; the result
  says how many are waiting.
- **Cleaning** page (sidebar): every PC cleaned or not, with when, who and the note, CPU / memory before → after
  and boot time before → after per PC and on average; filters, tick PCs to *Clean up…* (snapshot, debloat, temp
  files, mark) or *Mark cleaned*. The Computers list has a *Cleaned* filter next to *Not cleaned*.
- **Packet loss** in the internet speed test: 30 pings to the office router and 40 to the internet before the
  line is loaded, so loss on the local network / Wi-Fi is told apart from loss on the provider's line (with
  average ping and jitter). Shown on the PC page with a plain explanation, as a badge in the list, red in the
  speed history, and 2 % or more puts the PC in *Needs attention*.
- **Results you can't miss:** anything started from the console pops up a notification when it finishes — green
  done / red failed / amber waiting, with the result line and *Show result*. The result panel opens with a
  coloured outcome banner, each PC's result in colour, and the full output already open for one PC or for
  failures. Activity and the dashboard show every job's result line, not just a state.
- **Fewer clicks:** the Maintenance panel lists every task with its own **Run** button (tasks with options
  open them inline), stays open, and shows each started task's live result in its row; every row of the
  Computers list has a **⋯** menu with the usual tasks (updates, security check, speed test, snapshot,
  clean-up), Maintenance, Apply, Install, Restart and Open.
- **Reload** button on a PC's Programs tab.
- A failed Chromium-style uninstall (Copilot, Edge…) shows the end of the installer's own log, and when the
  first attempt fails it closes the app's running processes, allows the uninstall for that one attempt
  (`EdgeUpdateDev\AllowUninstall`, removed again afterwards) and tries once more.
- **Maintenance tab** on each PC's page: every task by group with how it last went on that PC — green when done
  (security baseline applied, adblocker installed, updates checked…), amber when it found something (protection
  off, updates waiting), red when it failed — with Run / Run again and Details. "x of y done on this PC" at the
  top. The Settings tab shows the same colours.
- New colours, type and icons (drawn in the app, no external files; the CSP is unchanged), light and dark.
- **Sign-in** page redesigned.

### Changed
- **The PC page** is a wide panel with the computer list on the left (search, click, ↑/↓ or J/K, ◀ ▶) and
  cards for the PC, performance, cleaning, internet, security and recent actions.
- The Computers list shows the last internet speed and a *cleaned* badge.

### Fixed
- **Uninstalls that hung forever (e.g. AnyDesk):** an uninstaller that asks for a click waited invisibly as
  SYSTEM until the agent's 4-hour limit. Uninstalls now use the program's own MSI product code or
  QuietUninstallString when it has one, know AnyDesk (`--silent --remove`) and Chromium browsers
  (`--force-uninstall`), stop an uninstaller still running after 15 minutes, and check afterwards that the
  program is really gone (many uninstallers return before they finish). NSIS `uninst.exe` no longer gets Inno
  Setup switches.
- **Copilot, Edge, Chrome and other Chromium-installed apps failed to uninstall (exit 20):** any uninstaller run
  with `--uninstall` gets `--force-uninstall` instead of `/S`, whatever its exe is called (`copilot_setup.exe`…),
  and their "uninstalled" code 19 counts as success.
- **Repair Windows Update on PCs with an update blocker:** tools like Windows Update Blocker lock the update
  services' permissions so even SYSTEM gets "access denied" (`sc.exe exit 5`). The repair now takes the
  service's registry key back, restores Windows' usual permissions on it and on the service, then re-enables it;
  it also reports a service pointing to an unexpected program. Check / Install updates say when a service is
  locked and point to the repair.
- **Windows Update "did not respond in a timely fashion" (0x8007041D):** the repair now also puts back what
  blockers change besides the start type — the service's program (ImagePath), its DLL (ServiceDll, under
  Parameters or on the service key), the account it runs as and its place in the svchost group — and runs
  `sfc /scannow` when an update DLL is missing. When a service still won't start, the repair and the update
  tasks quote Windows' own reason from the event log. The repair may now take up to an hour (sfc).
- **Performance snapshots failed** on PCs where one measurement wasn't readable: each part is now measured on its
  own (CPU falls back to the processor load when the performance counters are broken), and the output says
  what couldn't be read.
- **Check / Install Windows updates failed with "The service cannot be started, either because it is disabled…"**
  (0x80070422) on PCs where a debloat tool had disabled the update services: they are re-enabled (manual start,
  as Windows ships them) before searching, and common error codes are explained.

### Fixed
- New agent installers had no `emanagement_url` (so no MoldSign bridge) after moving from the desktop master:
  it kept the URL in `master.settings.json`, which the web master ignored unless `FLEETVIEW_EMANAGEMENT_URL`
  was set. The saved value is now used, shown and editable in Settings, and **Agent settings** can push it to
  PCs that are missing it.
- **Agents are kept in sync with the master's e-Management URL automatically:** on every connect (and for all
  online PCs when it changes in Settings) the master sends it; a PC that already has it changes nothing, one
  that lacks it or has another gets it and restarts once. Each PC's page shows the result ("MoldSign bridge"),
  the list flags PCs it couldn't fix, and **Maintenance → Show agent settings** reads the setting on every PC.
- **Agent settings** is also on each PC's page.
- A `console`-mode agent (development, tests) no longer restarts the installed agent service on this PC when a
  setting changes.

### Changed
- **The master is now a Node.js web app** (`master/`, no dependencies), meant to run at
  https://fleetview.akulav.com behind an HTTPS proxy, configured with `.env`. It speaks the same agent protocol,
  so 0.4/0.5 agents connect unchanged; `npm run import-desktop-master` brings over the desktop master's identity
  and PCs. The egui desktop master and its Inno Setup installer are removed.
- **Simpler console:** one "Install software" screen (file → computers → options), a bottom bar for actions on
  the ticked PCs, live per-PC progress and results under Activity, light/dark themes, new blue look.
- **New icons:** app icon and four tray states (connected, searching, installing, screen viewed), drawn per size
  for 16–48 px; the tray loads the exact size for the screen's DPI.

- **Agents connect to the web address, not the LAN:** new installers point at the public URL
  (`wss://fleetview.akulav.com/agent`, the agent's pinned TLS inside a WebSocket), so only HTTPS is needed and
  Cloudflare can stay proxied. LAN discovery is off by default; port 48620 remains for older agents.
- **The master compiles the agent itself** from the repository's sources (at start and whenever they change)
  with its own address built in; Settings shows the build and offers the download. GitHub releases no longer
  ship an agent exe.
- Agents whose config has no master address (set up by the desktop master) use the built-in web address, and
  keep trying LAN discovery while it doesn't answer, so updating them from the desktop master moves them over.

### Added
- **Move PCs from the desktop master** in Settings: upload its `master.settings.json` (and `known_agents.json`)
  and its agents trust this master, without shell access to the server.
- **Maintenance tasks** for one PC or the fleet: Windows Update check/install, sfc /scannow, DISM RestoreHealth,
  Defender update + quick scan, temp cleanup, disk health, gpupdate, DNS flush, restart/shutdown with warning.
- **Local accounts:** list per PC; rename, set password, enable/disable, add/remove administrator, create,
  delete, on one PC or many. Passwords stay in memory until delivered; the last administrator is protected.
- Installs for offline PCs wait and run when the PC connects; *Retry n not done*.
- Agent: Inno Setup installs write a log whose tail is reported on failure; results include the exact command
  line; a timed-out installer is killed with its whole process tree; the tray shows "installing".
- Agent `console` mode honours `FLEETVIEW_DATA_DIR` (development/tests).
- End-to-end test: the real agent against the master, pushing installers through the API (`npm run test:e2e`).

### Fixed
- **Pushed installers that "never arrived" (e.g. MoldSign):** every queued installer got an automatic
  "skip if installed" name from its file name, checked against a software list only refreshed at connect, so PCs
  with any (or a just-uninstalled) MoldSign were silently skipped. Skipping is now opt-in and checks a fresh list.
- Installer pushes stream from disk with flow control instead of queueing the whole file in memory per PC.
- Silent switches with quoted values (`/D="C:\Program Files\X"`) are no longer split apart.
- Scripts run by the agent may take up to 4 h (was 30 min), enough for sfc, DISM and Windows updates.

## [0.5.0] - 2026-11-21

### Security
- **Each agent has its own key.** On first start an agent creates `agent.key` in its locked-down data folder and
  sends it when it connects; the master pins the key's SHA-256 to that PC's id and from then on refuses the id
  without the same key. Holding the shared enrollment secret is no longer enough to pose as an enrolled PC. Agents
  older than 0.5.0 still connect and are pinned once they update.
- The agent's data folder is owned by Administrators, and links (junctions, symlinks) planted in it are deleted
  before its permissions are reset, so a standard user who created the folder first can't redirect what the
  SYSTEM service writes there.

### Changed
- **New look:** the master uses Windows 11's dark and light themes: flat layers with hairline borders, the Windows
  accent blue (black text on it in dark mode), 4 px controls and 8 px cards, Segoe UI.

## [0.4.1] - 2026-11-20

### Changed
- **License:** FleetView is now source-available under the Akulav Source-Available License, like Akulav's other
  apps (it was MIT). The programs' file details say so too.
- README in the style of Akulav's other apps, with links to the setup, security and architecture docs.

### Fixed
- Pushing a file named like a Windows device (`nul.exe`, `COM1`, `LPT2.msi`…) no longer fails in a confusing way:
  the agent saves it under a safe name.