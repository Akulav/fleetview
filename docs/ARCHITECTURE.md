# FleetView — Architecture

## Overview

```
                         ┌─────────────────────────────┐
                         │           MASTER            │
                         │  node server.js  (+ HTTPS)  │
                         │  ┌───────────────────────┐  │
   UDP 48621 (signed)    │  │ discovery responder   │  │
 ◄───────────────────────┼──┤ TLS server :48620     │  │
                         │  │ per-agent tasks        │  │
                         │  └───────────────────────┘  │
                         └──────────▲──────────────────┘
          TLS 48620 (agent dials out, cert-pinned)
                                    │
             ┌──────────────────────┼───────────────────────┐
             │                      │                        │
   ┌─────────┴─────────┐  ┌─────────┴─────────┐    ┌─────────┴─────────┐
   │     AGENT PC       │  │     AGENT PC       │    │     AGENT PC       │
   │  service (SYSTEM)  │  │  service (SYSTEM)  │ …  │  service (SYSTEM)  │
   │   └─ loopback IPC  │  │                    │    │                    │
   │  helper (user)     │  │  helper (user)     │    │  helper (user)     │
   │   tray · splash ·  │  │                    │    │                    │
   │   screen capture   │  │                    │    │                    │
   └────────────────────┘  └────────────────────┘    └────────────────────┘
```

Agents **dial out** to the master, so agent machines need no inbound firewall
rules; only the master exposes a port.

## Crates

- **`shared`** — no Windows/async code; unit-testable.
  - `protocol` — `AgentMsg` / `MasterMsg` enums, telemetry & inventory types.
    Frames are length-delimited **MessagePack**.
  - `crypto` — master identity (Ed25519), beacon signing/verification, TLS cert
    fingerprinting, enrollment-secret comparison.
  - `discovery` — the `DiscoveryQuery` / signed `DiscoveryBeacon` format.
- **`agent`** — see below.
- **`master`** — Node.js (no dependencies). `src/agents.js` is the TLS server
  and agent registry (same framing and MessagePack encoding as the Rust side,
  checked byte-for-byte by the unit tests), `src/discovery.js` the signed UDP
  responder, `src/jobs.js` the job engine (per-PC install queue, streamed file
  transfers with flow control, results matched by command id, offline PCs
  served when they reconnect), `src/web.js` the console API + server-sent
  events, `public/` the console UI.

## Telemetry

Every `telemetry_interval_secs` (30 s by default) the agent gathers a report: CPU usage (the average since the
previous report, from one `sysinfo` sampler kept between reports), memory, disks, addresses, the user, and its
hardware inventory: graphics adapters (`agent/src/hardware.rs`: every present device of the Display class via
SetupAPI, with vendor from the PCI id, dedicated VRAM and driver version from the driver key, and
discrete / integrated / virtual) and NPUs (the ComputeAccelerator class), looked up every 10 minutes.

`shared::protocol::TelemetryDelta` decides what travels: the full `Telemetry` the first time, whenever anything
besides the live readings changed, when the master sends `RequestTelemetry`, and every 60th report; otherwise
`Metrics` (CPU, memory, free disk space, uptime, user — about a quarter of the bytes), which the master merges into
the last full report (`mergeMetrics`). The master announces this in `HelloAck.features` (`live-metrics`); agents
talking to an older master send full reports. Heartbeats go out only when nothing else was sent for 20 s.

The master keeps live readings in memory and writes `agents.json` / `metrics.json` at most once a minute for them
(`JsonFile.touch(delay)`); enrollments, renames and other real changes are written within half a second.

## How an install travels

1. The admin uploads the installer (HTTP PUT, streamed to `data/installers/`);
   the master detects its type and proposes the silent switches.
2. `POST /api/jobs` creates one target per PC. Offline PCs wait (optional).
3. For each online PC (one install at a time per PC, a few PCs at once), the
   master sends `FileBegin` with a `RunSpec` (command id, args, msi flag), then
   256 KiB `FileChunk`s, never more than 8 MiB ahead of the agent's
   `FileAck`s, then `FileEnd`.
4. The agent stages the file in `ProgramData\FleetView\staging\<random>`,
   checks the length, and runs it (`msiexec /i` for MSI) with no window, one
   installer at a time, killing the process tree after 60 min. MSI and Inno
   Setup runs write a log.
5. The agent answers with a `CommandResult` (exit code, the command line that
   ran, the log tail on failure). The master maps the exit code (0, 3010, 1641
   = success) and refreshes the PC's program list.

## Agent process model

One executable, several modes (first arg):

| Mode | Runs as | Role |
|------|---------|------|
| `run-service` | LocalSystem (SCM) | background worker |
| `install` / `uninstall` | admin (once) | service management |
| `console` | current user | foreground debug run |
| `helper` | interactive user | tray, splash, screen capture |

### Why a split service + helper?

A service lives in **session 0** and cannot draw UI to, or capture the screen of,
the interactive desktop. So the LocalSystem service launches a **helper** into the
active session with `CreateProcessAsUserW` (grabbing the console session's token
via `WTSQueryUserToken` + `DuplicateTokenEx`). The helper owns the tray icon,
shows the splash, and does screen capture. It is relaunched whenever it exits or
the active session changes (logoff / fast user switch / RDP).

### Service ↔ helper IPC

The service binds an authenticated **loopback** TCP channel (`127.0.0.1:<random>`)
and passes the port + a random token to the helper on its command line. The helper
authenticates, then:

- service → helper: capture-once, start/stop stream, notify user, show splash,
  connection status;
- helper → service: screen frames (JPEG), the logged-in user, log lines.

Screen frames are relayed by the service to the master over TLS. Nothing touches
the network except through the pinned TLS channel.

### Async task layout (service)

`worker_main` supervises three tasks:

1. **IPC server** for the helper.
2. **Helper supervisor** (session watcher + relaunch).
3. **Connection loop** — discover master → TLS connect → enroll → message loop,
   with exponential backoff (2 → 30 s, ±25 % jitter so a fleet spreads out after a master restart) and
   automatic reconnect on IP change.

## Discovery flow

1. Agent broadcasts a `DiscoveryQuery` (UDP 48621) to the broadcast address and
   any configured subnet targets.
2. Master replies (unicast) with a `DiscoveryBeacon` signed by its identity key,
   carrying the control port and TLS fingerprint. It also broadcasts a beacon
   every 15 s so fresh agents converge quickly.
3. Agent verifies the signature (pinned public key) and the fingerprint, then
   connects to `source-ip:control_port` over TLS and enrolls.

Discovery is only used with `master_address: "discovery"`, or as a fallback for
agents with no address while their built-in web address doesn't answer. The
normal path is the web address:

## Web address (default)

1. The agent opens a WebSocket to `wss://<public URL>/agent` (TLS to the proxy /
   Cloudflare, checked against the public roots).
2. Inside it, the agent runs its usual TLS session, pinned to the master's own
   certificate, and enrolls as on the direct port. The proxy sees only
   ciphertext and can't impersonate the master.
3. The master terminates the inner TLS in `src/ws.js` and hands the socket to
   the same agent hub as direct connections.

The master compiles the agent itself (`src/builder.js`): `cargo build --release`
of the repository's `agent/` with `FLEETVIEW_DEFAULT_MASTER_URL` set to its
public URL, cached in the data folder and redone when the sources change.

## Reliability

- The service is `AutoStart` and has `sc failure` recovery actions (restart after
  5 s, repeatedly), so a crash or kill brings it back.
- The helper is restarted by the service; the tray has no *Exit* for users.
- A local administrator can still stop the service via `services.msc` — this is
  intentional and not worked around.

## Data & persistence

| Location | Contents |
|----------|----------|
| Master `data/master.settings.json` | identity key, TLS cert/key, enrollment secret |
| Master `data/agents.json` | every PC ever seen, its pinned agent-key hash, last telemetry and programs |
| Master `data/jobs.json`, `data/installers/` | action history (no passwords), uploaded installers |
| Master `data/console.secrets.json` | generated console password hash / session key (when not set in `.env`) |
| Agent `%ProgramData%\FleetView\agent.config.json` | pinned master identity (ACL: SYSTEM+Admins) |
| Agent `%ProgramData%\FleetView\audit.log` | every remotely-run command |
| Agent `%ProgramData%\FleetView\logs\` | service logs |
