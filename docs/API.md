# API reference

FleetView manages Windows PCs from a web console. The **master** (Node.js, `master/`) serves the console and its
**JSON API**, and talks to the **agents** (Rust service on each PC, `agent/`) over a pinned-TLS **wire protocol**. This
page documents both, plus the master's **configuration** and the **release files**: what each does, how and why. The
design is in [ARCHITECTURE.md](ARCHITECTURE.md), the trust model in [SECURITY.md](SECURITY.md), running it in
[SETUP.md](SETUP.md).

| Interface | Where |
|---|---|
| [Console API](#console-api) | `master/src/web.js`, `auth.js`, `vault.js`, `jobs.js` |
| [Agent connection](#agent-connection) | `shared/src/protocol.rs`, `shared/src/discovery.rs`, `master/src/agents.js`, `ws.js` |
| [Agent setup file](#agent-setup-file) | `shared/src/package.rs`, `master/src/agentpkg.js`, `builder.js` |
| [Configuration](#configuration) | `master/src/config.js` |
| [Releases](#releases) | `.github/workflows/release.yml`, [RELEASING.md](RELEASING.md) |

---

## Console API

The master listens on `127.0.0.1:8080` by default (behind an HTTPS reverse proxy such as Cloudflare or nginx), or
serves HTTPS itself when given a certificate. Everything is JSON. Errors answer `{"error": "…"}` with the status.

**Rules for every `/api/` call**

- **Sign-in:** `POST /api/login` with `{user, password, code?}` sets the `fv_session` cookie (HMAC-signed, valid
  `FLEETVIEW_SESSION_HOURS`, 12 by default). When two-step sign-in is on and no code was sent, the answer is
  `{"need_code": true}`. Other calls without a valid session get `401 sign in first`. Failed sign-ins are rate limited
  per address and logged.
- **`X-FleetView: 1`** is required on every call except `GET`, else `403`. Why: a header a cross-site form can't send
  blocks request forgery without CSRF tokens.
- **Audit:** every action that changes a PC is written to the master's log with who did it, and the agent keeps its own
  `audit.log` of every command it ran.
- Security headers on every response: `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`,
  `X-Frame-Options: DENY`, HSTS with secure cookies.

`GET /healthz` (no sign-in) answers `{"ok": true}` for monitoring.

### Session and two-step sign-in

| Method | Path | Body | Purpose |
|---|---|---|---|
| `GET` | `/api/me` | | Who is signed in, whether this session passed two-step, recovery codes left |
| `POST` | `/api/logout` | | Ends the session |
| `POST` | `/api/2fa/setup` | `password` | Starts TOTP setup (secret and QR); `409` if already on |
| `POST` | `/api/2fa/confirm` | `code` | Turns it on with a first code; returns one-time recovery codes (`XXXX-XXXX-XXXX-XXXX`, only their SHA-256 is stored) |
| `POST` | `/api/2fa/recovery` | `password`, `code` | New recovery codes |
| `POST` | `/api/2fa/disable` | `password`, `code` | Turns it off |

### Live state

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/state` | Everything the console shows at load: master info, PCs, jobs, installers, installer presets and warnings, the task catalog, account actions, saved scripts, recent log |
| `GET` | `/api/events` | Server-sent events (`retry: 3000`): `agent` (one PC changed), `reload`, `job`, `log`, `master`, `scripts`, `installers`. Why SSE: one-way pushes over plain HTTP pass every proxy |

### PCs

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/agents/{id}` | One PC: summary, full telemetry, installed programs, addresses |
| `PATCH` | `/api/agents/{id}` | `{tags?: [..≤20], notes?: "…"}` |
| `DELETE` | `/api/agents/{id}` | Forget a PC (only while offline; `409` otherwise) |
| `GET` | `/api/agents/{id}/metrics` | Its metrics history |
| `POST` | `/api/agents/{id}/refresh` | Ask for fresh telemetry and programs now |
| `POST` | `/api/agents/{id}/cleaned` | `{cleaned?: false, note?}`: mark (or unmark) as cleaned |
| `POST` | `/api/agents/{id}/accounts` | Read its local user accounts now |
| `GET`, `POST` | `/api/agents/{id}/startup` | The last startup-items scan / scan now |
| `POST` | `/api/agents/{id}/name` | Check a pending rename |
| `POST` | `/api/agents/{id}/screenshot` | One screenshot of the signed-in session (JPEG); `409` offline, `504` when nobody is signed in |
| `POST` | `/api/cleaned` | `{targets, cleaned?, note?}` for many PCs |
| `GET` | `/api/metrics/fleet`, `PUT /api/settings/metrics` | Fleet-wide metrics / their settings |
| `GET` | `/api/startup/fleet`, `POST /api/startup/scan` | Startup items across the fleet / scan the online PCs (8 at a time) |

`targets` is `"all"`, `"online"` or a list of PC ids.

### Jobs (changes on PCs)

**`POST /api/jobs`** with `{kind, targets, payload, wait_offline?}` creates a job that runs on every target PC (an
offline PC gets it when it comes back if `wait_offline`). Answer: `{job}`.

| `kind` | `payload` |
|---|---|
| `install` | `installer_id`, `args` (silent switches; empty refused unless `allow_no_args`), `is_msi`, `skip_if` |
| `update` | none: updates the targets that run an older agent than the uploaded package (`400` if none do) |
| `script`, `saved_script` | `script` (PowerShell, run as LocalSystem) / a saved script's id |
| `rename` | `names: {pcId: newName}` |
| `startup` | A startup item to turn on or off (registry entry or scheduled task) |
| `uninstall` | A program's name and its uninstall command |
| `message` | `title`, `body`: a notification to the signed-in user |
| `task` | A catalog task (`task`, `options` such as a restart delay and message) |
| `batch` | Steps of type `task`, `saved_script` or `mark_cleaned`, run in order |
| `account` | `action` (`set_password`, `rename`, `enable`, `disable`, `add_admin`, `remove_admin`, `create`, `delete`), `user`, `new_name`, `full_name`, `password`. The password is kept in memory only, never saved with the job |

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/jobs/{id}` | Job with per-PC results |
| `DELETE` | `/api/jobs/{id}` | Remove a finished job (`409` while running) |
| `POST` | `/api/jobs/{id}/cancel`, `/api/jobs/{id}/retry` | Cancel / retry the PCs that failed |

### Installers and scripts

| Method | Path | Purpose |
|---|---|---|
| `PUT` | `/api/installers?name=<file>` | Upload an `.exe` or `.msi` as the raw body (up to `FLEETVIEW_MAX_UPLOAD_MB`, 2048). Recognised installer types get preset silent switches. Answer: `{item, duplicate, warning}` |
| `PATCH`, `DELETE` | `/api/installers/{id}` | Edit (name, switches) / remove |
| `GET`, `POST` | `/api/scripts` | Saved PowerShell scripts / add one |
| `PUT`, `DELETE` | `/api/scripts/{id}` | Edit / remove |

### Password vault

Zero-knowledge: the browser encrypts the vault (PBKDF2-SHA256 with at least 600 000 iterations → AES-256-GCM) with a
master password that never leaves it. The master stores only what the browser sent, after checking it is exactly an
encrypted record (base64 salt, IVs and ciphertext plus KDF parameters, nothing else). **Requires a session that passed
two-step sign-in** (`403` otherwise).

| Method | Path | Purpose |
|---|---|---|
| `GET`, `PUT` | `/api/vault` | The encrypted record / save it (`{record, base_revision}`; a stale revision is refused, so two tabs can't overwrite each other) |
| `GET`, `POST` | `/api/vault/audit` | Recent vault events / record one (`unlocked`, `unlock_failed`, `locked`, `imported`, `exported_plain`, `password_changed`). Never a secret or an entry name |
| `GET` | `/api/vault/backup` | Download the encrypted record |
| `POST` | `/api/vault/restore`, `/api/vault/reset` | Replace it / delete it, after re-entering the password and code |

### Master settings and the agent package

| Method | Path | Purpose |
|---|---|---|
| `PUT` | `/api/settings/emanagement` | `{url}`: link to an external management page (`409` when set by the environment) |
| `PUT` | `/api/agent-package` | Upload an agent exe; its embedded `FLEETVIEW_AGENT_VERSION` becomes the version agents are compared with |
| `POST` | `/api/agent-package/build` | Compile the agent from the repository now |
| `GET` | `/api/agent-package/setup` | Download the agent setup file with this master's trust settings attached (see below) |
| `POST` | `/api/import-desktop-master` | `{settings, known}`: take over the identity and known PCs of an older desktop master, so its agents keep trusting this one |

## Agent connection

Agents **dial out**, so PCs need no inbound firewall rules.

- **Web address (default):** a WebSocket to `wss://<public URL>/agent`, through the proxy. Inside it the agent runs its
  own TLS session **pinned to the master's certificate**, so the proxy (or Cloudflare) only sees ciphertext and can't
  impersonate the master.
- **Direct port 48620** (optional): the same pinned TLS without the WebSocket, for LAN setups and agents before 0.6.
- **Discovery** (optional, UDP 48621, off by default): the agent broadcasts a `DiscoveryQuery` (datagrams start with
  `FLEETVIEW/1`); the master answers with a `DiscoveryBeacon` **signed by its identity key**, carrying the control port
  and TLS fingerprint, and also broadcasts one every 15 s. The agent checks the signature against the pinned key.

**Frames** are length-delimited MessagePack values (at most 64 MiB each), one `Envelope` per frame, protocol version 1.

| Master → agent | Purpose |
|---|---|
| `HelloAck {accepted, reason, features}` | Enrollment answer; `features` lists what the master understands beyond protocol 1 (e.g. live metrics) |
| `RequestTelemetry`, `RequestSoftware` | Fresh telemetry / installed programs |
| `RunPowerShell {command_id, script}` | Run a script as LocalSystem |
| `FileBegin {transfer_id, file_name, total_len, run_after?}`, `FileChunk {transfer_id, data}`, `FileEnd` | Push a file in chunks (installers are never buffered whole), optionally running it after (`args`, or `msiexec /i` for MSI) |
| `InstallFromUrl {command_id, url, run}` | Download and run an installer |
| `RequestScreenshot`, `StartScreenStream {interval_ms, jpeg_quality}`, `StopScreenStream` | Screenshots / live view |
| `NotifyUser {title, body}` | A notification to the signed-in user |
| `SetConfig {command_id, updates}` | Change allowed config keys; trust material (master key, fingerprint, enrollment secret, agent id) is ignored |
| `Ping` | Keep-alive / rediscover |

| Agent → master | Purpose |
|---|---|
| `Hello` | Enrollment: agent id, version, the enrollment secret, and a **per-PC agent key** whose hash the master pins to the id the first time, so the shared secret alone can't impersonate an enrolled PC |
| `Telemetry`, `Metrics` | Full snapshot / live readings only |
| `Software` | Installed programs |
| `CommandResult` | Result of a command (exit code, output) |
| `ScreenFrame {command_id?, width, height, jpeg}` | A screenshot |
| `FileAck {transfer_id, received}` | Transfer progress |
| `Heartbeat`, `Log {level, message}` | Keep-alive; a line for the console's log |

## Agent setup file

The agent exe carries its version as the string `FLEETVIEW_AGENT_VERSION=x.y.z` (so the master can read it without
running the file). The setup file the console hands out is that exe with the master's trust settings appended:

```text
[exe bytes][config JSON][u32 LE length of the JSON][CONFIG_TRAILER_MAGIC]
```

The JSON holds the master's public key, certificate fingerprint, enrollment secret and address. Installed, it becomes
`%ProgramData%\FleetView\agent.config.json` (readable only by SYSTEM and Administrators). The master compiles the
agent itself (`cargo build --release` of `agent/`, cached in the data folder and redone when the sources change)
unless `FLEETVIEW_AGENT_BUILD=false`.

## Configuration

From environment variables or a `.env` file next to `master/package.json`. Secrets that aren't set are generated on the
first run and kept in the data folder.

| Variable | Default | Meaning |
|---|---|---|
| `FLEETVIEW_PUBLIC_URL` | `https://fleetview.akulav.com` | Address the console and agents use |
| `FLEETVIEW_HTTP_HOST` / `HOST`, `FLEETVIEW_HTTP_PORT` / `PORT` | `127.0.0.1`, `8080` | Where the console listens |
| `FLEETVIEW_HTTPS_CERT`, `FLEETVIEW_HTTPS_KEY` | none | Serve HTTPS directly |
| `FLEETVIEW_TRUST_PROXY` | on when listening on loopback | Take the visitor address from `X-Forwarded-For` |
| `FLEETVIEW_AGENT_HOST`, `FLEETVIEW_AGENT_PORT` | `0.0.0.0`, `48620` | Direct agent port (`off` disables it) |
| `FLEETVIEW_AGENT_ADDRESS` | the public URL | What new agents connect to (`discovery` for LAN-only) |
| `FLEETVIEW_DISCOVERY`, `FLEETVIEW_DISCOVERY_PORT` | `false`, `48621` | UDP discovery |
| `FLEETVIEW_DATA_DIR` / `DATA_DIR` | `master/data` | Data folder |
| `FLEETVIEW_MASTER_NAME`, `FLEETVIEW_EMANAGEMENT_URL` | none | Display name; external management link |
| `FLEETVIEW_ADMIN_USER` | `admin` | Console user |
| `FLEETVIEW_ADMIN_PASSWORD_HASH` / `FLEETVIEW_ADMIN_PASSWORD` | generated | Console password (scrypt hash, or plain text hashed at start) |
| `FLEETVIEW_SESSION_SECRET`, `FLEETVIEW_SESSION_HOURS` | generated, `12` | Cookie signing key and lifetime |
| `FLEETVIEW_MAX_UPLOAD_MB`, `FLEETVIEW_PARALLEL_TRANSFERS` | `2048`, `4` | Installer upload limit; PCs receiving a file at once |
| `FLEETVIEW_AGENT_BUILD`, `FLEETVIEW_AGENT_SOURCE`, `FLEETVIEW_AGENT_TARGET`, `FLEETVIEW_CARGO` | on, the repository's `agent/`, default target, `cargo` on PATH | How the master compiles the agent |

Master data: `master.settings.json` (identity key, TLS certificate, enrollment secret), `agents.json` (every PC with
its pinned agent-key hash, last telemetry and programs), `jobs.json` and `installers/` (history without passwords,
uploads), `console.secrets.json` (generated password hash and session key), the encrypted vault and logs.

## Releases

Pushing a tag `vX.Y.Z` (the workspace version in `Cargo.toml`, mirrored in the root `package.json`) publishes a GitHub
release with the default source archives and `fleetview-X.Y.Z-SHA256SUMS.txt` (SHA-256 of
`fleetview-X.Y.Z.zip` and `fleetview-X.Y.Z.tar.gz`). The master runs from the source; agents are built by the master
itself. See [RELEASING.md](RELEASING.md).
