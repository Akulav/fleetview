import { icon } from "./icons.js";

// FleetView console. Vanilla JS, no build step. All text is inserted as text
// nodes (never innerHTML), so hostnames / program names can't inject markup.
//
// One screen, no popups: the computer list on the left; in the middle what you
// look at (the whole fleet, a selection, or one PC); on the right what you can
// do to it and the live progress of everything that runs. Picking computers in
// the list picks what the actions apply to.

// ---------------------------------------------------------------- helpers --
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "style") Object.assign(el.style, v);
    else if (k === "value") el.value = v;
    else if (k === "checked" || k === "disabled" || k === "selected") el[k] = !!v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of nodes(kids)) el.append(kid);
  return el;
}
function nodes(kids) {
  return kids
    .flat(Infinity)
    .filter((k) => k !== null && k !== undefined && k !== false)
    .map((k) => (k instanceof Node ? k : document.createTextNode(String(k))));
}
const $ = (sel, root = document) => root.querySelector(sel);
/** Replace an element's children, keeping the scroll position of [data-scroll] boxes. */
function put(el, ...kids) {
  if (!el) return;
  const keep = new Map();
  for (const x of el.querySelectorAll("[data-scroll]")) keep.set(x.dataset.scroll, x.scrollTop);
  const top = el.scrollTop;
  el.replaceChildren(...nodes(kids));
  if (top) el.scrollTop = top;
  for (const x of el.querySelectorAll("[data-scroll]")) {
    const v = keep.get(x.dataset.scroll);
    if (v) x.scrollTop = v;
  }
}
const EDITABLE = "input:not([type=checkbox]):not([type=radio]):not([type=file]), textarea, select";
const editing = (el) => {
  const a = document.activeElement;
  return !!(a && el?.contains(a) && a.matches(EDITABLE));
};
/** Repaint a region for a live update — but never under the user's typing or
 * an armed (click-again-to-confirm) button; then repaint once they're done. */
let pointerDown = false;
document.addEventListener("pointerdown", () => (pointerDown = true), true);
document.addEventListener("pointerup", () => setTimeout(() => (pointerDown = false), 80), true);
function paint(el, fn) {
  if (!el?.isConnected) return;
  const typing = editing(el);
  if (typing || pointerDown || el.querySelector(".armed")) {
    if (!el._later) {
      el._later = true;
      const again = () => {
        el._later = false;
        paint(el, fn);
      };
      if (typing) el.addEventListener("focusout", () => setTimeout(again, 0), { once: true });
      else setTimeout(again, pointerDown ? 150 : 1200);
    }
    return;
  }
  fn();
}

const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const fmtSize = (n) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`);
const r1 = (x) => (x == null ? "—" : String(Math.round(Number(x) * 10) / 10));
const fmtPct = (x) => (x == null ? "—" : `${Math.round(x)}%`);
const shortUser = (u) => (u ? u.split("\\").pop() : "");
const byHost = (a, b) => a.hostname.localeCompare(b.hostname, undefined, { numeric: true, sensitivity: "base" });
function ago(iso) {
  if (!iso) return "never";
  const s = Math.max(0, (Date.now() - new Date(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}
function uptime(sec) {
  if (sec == null) return "—";
  const d = Math.floor(sec / 86400), hh = Math.floor((sec % 86400) / 3600);
  return d ? `${d} d ${hh} h` : `${hh} h ${Math.floor((sec % 3600) / 60)} min`;
}
function safeGet(k) {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function safeSet(k, v) {
  try {
    localStorage.setItem(k, v);
  } catch {}
}

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: { "X-FleetView": "1", ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: "same-origin",
  });
  if (res.status === 401 && path !== "/api/login") {
    showLogin();
    throw new Error("sign in first");
  }
  const ct = res.headers.get("content-type") ?? "";
  const data = ct.includes("json") ? await res.json() : await res.blob();
  if (!res.ok) throw new Error(data?.error ?? `HTTP ${res.status}`);
  return data;
}

function toast(text, bad = false) {
  let box = $(".toasts");
  if (!box) document.body.append((box = h("div", { class: "toasts" })));
  const t = h("div", { class: `toast${bad ? " bad" : ""}` }, text);
  box.append(t);
  setTimeout(() => t.remove(), bad ? 7000 : 3000);
}
const fail = (e) => toast(e.message ?? String(e), true);

/** A button that asks for a second click instead of a confirm() dialog. */
function armBtn({ label, confirm, cls = "", ic = null, disabled = false, title = "", run }) {
  let armed = false;
  let timer = null;
  const face = (text) => [ic ? icon(ic, 14) : null, text];
  const reset = () => {
    armed = false;
    b.classList.remove("armed");
    put(b, face(label));
  };
  const b = h("button", {
    class: `btn ${cls}`,
    disabled,
    title,
    onclick: async (e) => {
      e.stopPropagation();
      if (!armed) {
        armed = true;
        b.classList.add("armed");
        put(b, face(confirm ?? `Click again: ${label}`));
        timer = setTimeout(reset, 4000);
        return;
      }
      clearTimeout(timer);
      reset();
      b.disabled = true;
      try {
        await run();
      } finally {
        b.disabled = false;
      }
    },
  }, face(label));
  return b;
}
const btn = (label, onclick, { cls = "", ic = null, disabled = false, title = "" } = {}) =>
  h("button", { class: `btn ${cls}`, disabled, title, onclick }, ic ? icon(ic, 14) : null, label);
const iconBtn = (ic, title, onclick, disabled = false) => h("button", { class: "icon-btn", title, disabled, onclick }, icon(ic, 16));

function meter(pct) {
  if (pct == null) return h("span", { class: "meter empty" });
  return h("span", { class: `meter${pct >= 90 ? " hot" : pct >= 75 ? " warm" : ""}` }, h("i", { style: { width: `${Math.min(100, pct)}%` } }));
}

// ------------------------------------------------------------------ state --
const S = {
  user: null,
  master: null,
  agents: new Map(),
  jobs: new Map(),
  installers: [],
  presets: {},
  warnings: {},
  tasks: [],
  accountActions: {},
  scripts: [],
  log: [],
  page: "computers",
  sel: new Set(), // picked PCs; exactly one = that PC's view
  anchor: null, // for shift-click ranges
  filter: "all",
  tag: "",
  query: "",
  fleetView: safeGet("fv-fleet") === "table" ? "table" : "tiles",
  sort: { key: "status", dir: 1 },
  scope: "online", // what actions go to with nothing picked: "online" | "all"
  waitOffline: true,
  tool: "tasks",
  actAll: false, // Activity: every job instead of the picked PCs'
  actOpen: null, // job expanded in Activity
  showLog: false,
  flash: null,
  drawer: null,
};

const STATE_LABEL = {
  queued: ["Queued", "", true],
  waiting: ["Waiting for PC", "warn", false],
  preparing: ["Preparing", "blue", true],
  sending: ["Sending", "blue", true],
  installing: ["Installing", "blue", true],
  running: ["Running", "blue", true],
  succeeded: ["Done", "ok", false],
  failed: ["Failed", "bad", false],
  skipped: ["Skipped", "", false],
  cancelled: ["Cancelled", "", false],
};
function statePill(state) {
  const [label, cls, spin] = STATE_LABEL[state] ?? [state, "", false];
  return h("span", { class: `pill ${cls}${spin ? " spin" : ""}` }, label);
}
const RUNNING = new Set(["queued", "waiting", "preparing", "sending", "installing", "running"]);
const ACTIVE = ["queued", "preparing", "sending", "installing", "running"];
const POWER = new Set(["restart", "shutdown", "cancel_power"]);
const ORDER = ["failed", "sending", "installing", "running", "preparing", "queued", "waiting", "skipped", "cancelled", "succeeded"];
const order = (s) => ORDER.indexOf(s);

let JOBS = null; // newest first, rebuilt when jobs change
const jobsSorted = () => (JOBS ??= [...S.jobs.values()].sort((a, b) => b.created_at.localeCompare(a.created_at)));
let ISS = new Map(); // issues per PC, rebuilt on every update

/** One-glance outcome of a job: { tone, headline, text, done }. */
function jobResult(j) {
  const ts = Object.values(j.targets);
  const n = ts.length;
  const c = j.counts;
  const one = n === 1 ? ts[0] : null;
  const active = ACTIVE.reduce((s, k) => s + (c[k] ?? 0), 0);
  if (active) {
    const done = (c.succeeded ?? 0) + (c.failed ?? 0);
    return { tone: "running", done: false, headline: one ? `Running on ${one.hostname}` : `Running — ${done} of ${n} finished`, text: one?.message ?? "" };
  }
  const failed = ts.filter((t) => t.state === "failed");
  const ok = c.succeeded ?? 0;
  const waiting = c.waiting ?? 0;
  if (failed.length) {
    return {
      tone: "bad",
      done: true,
      headline: one ? `Failed on ${one.hostname}` : `Failed on ${failed.length} of ${n}${ok ? `, done on ${ok}` : ""}`,
      text: one ? one.message : `${failed[0].hostname}: ${failed[0].message}${failed.length > 1 ? ` (+${failed.length - 1} more)` : ""}`,
    };
  }
  if (waiting && !ok) return { tone: "warn", done: true, headline: `Waiting for ${plural(waiting, "offline computer")}`, text: "Runs when they connect." };
  if (ok === n) return { tone: "ok", done: true, headline: one ? `Done on ${one.hostname}` : `Done on all ${n}`, text: one ? one.message : "" };
  const other = n - ok - waiting;
  return { tone: "warn", done: true, headline: `Done on ${ok} of ${n}`, text: [waiting && `${waiting} waiting for the PC`, other && `${other} skipped or cancelled`].filter(Boolean).join(", ") };
}
function progressBar(j) {
  const c = j.counts;
  const total = Object.values(c).reduce((a, b) => a + b, 0) || 1;
  const seg = (cls, n) => (n ? h("i", { class: cls, style: { width: `${(n / total) * 100}%` } }) : null);
  return h("div", { class: "bar" },
    seg("s-ok", c.succeeded ?? 0),
    seg("s-bad", c.failed ?? 0),
    seg("s-run", (c.sending ?? 0) + (c.installing ?? 0) + (c.running ?? 0) + (c.preparing ?? 0)),
    seg("s-wait", (c.queued ?? 0) + (c.waiting ?? 0)));
}
/** The newest job on a PC whose title (or a batch step) is `label`. */
function lastRun(id, label) {
  for (const j of jobsSorted()) {
    const t = j.targets[id];
    if (!t) continue;
    if (j.title === label) return { job: j, state: t.state, message: t.message, at: t.finished_at ?? j.created_at };
    const st = t.steps?.find((s) => s.label === label && s.state !== "queued");
    if (st) return { job: j, state: st.state, message: st.message, at: t.finished_at ?? j.created_at };
  }
  return null;
}
/** Something running on this PC right now: { j, t }. */
function activeOn(id) {
  for (const j of jobsSorted()) {
    const t = j.targets[id];
    if (t && RUNNING.has(t.state) && t.state !== "waiting") return { j, t };
  }
  return null;
}
/** How a task last went on a PC: done / warn ("found something") / bad / running. */
function runState(id, label, failMeaning = null) {
  const live = lastRun(id, label);
  const tid = S.tasks.find((t) => t.label === label)?.id;
  const kept = tid ? S.agents.get(id)?.task_runs?.[tid] : null;
  let r = live;
  if (kept && !(live && RUNNING.has(live.state)) && (!live || String(kept.at) >= String(live.at))) r = { state: kept.state, at: kept.at, message: kept.message, job: live?.job ?? null };
  if (!r) return { r: null, cls: "", text: "Never run" };
  if (RUNNING.has(r.state)) return { r, cls: "running", text: `${STATE_LABEL[r.state]?.[0] ?? r.state}…` };
  if (r.state === "succeeded") return { r, cls: "done", text: `Done ${ago(r.at)}` };
  if (r.state === "failed") return { r, cls: failMeaning ? "warn" : "bad", text: `${failMeaning ? "Needs attention" : "Failed"} ${ago(r.at)}` };
  return { r, cls: "", text: `${STATE_LABEL[r.state]?.[0] ?? r.state} ${ago(r.at)}` };
}

/** What needs a look on a PC, most serious first. */
function issuesOf(a) {
  if (ISS.has(a.id)) return ISS.get(a.id);
  const out = [];
  const days = (iso) => (Date.now() - Date.parse(iso)) / 86400_000;
  if (!a.online && a.last_seen && days(a.last_seen) > 7) out.push({ level: 1, icon: "wifiOff", text: `Offline for ${Math.floor(days(a.last_seen))} days` });
  if (a.disk != null && a.disk >= 90) out.push({ level: 2, icon: "hardDrive", text: `Disk ${a.disk}% full` });
  if (a.online && a.mem != null && a.mem >= 92) out.push({ level: 1, icon: "gauge", text: `Memory ${a.mem}% used` });
  if (a.emanagement && ["error", "unsupported"].includes(a.emanagement.state)) out.push({ level: 2, icon: "alert", text: "MoldSign bridge not working" });
  if (a.outdated) out.push({ level: 0, icon: "download", text: "Agent update available" });
  if (a.pending_name) out.push({ level: 0, icon: "refresh", text: `Restart needed to become ${a.pending_name}` });
  if ((a.speed?.loss_gw ?? 0) >= 2) out.push({ level: 1, icon: "wifiOff", text: `${a.speed.loss_gw}% packet loss on the local network / Wi-Fi` });
  else if ((a.speed?.loss ?? 0) >= 2) out.push({ level: 1, icon: "wifi", text: `${a.speed.loss}% packet loss on the internet line` });
  const sec = lastRun(a.id, "Security check");
  if (sec?.state === "failed") out.push({ level: 1, icon: "shield", text: sec.message?.replace(/^Off: /, "Protection off: ") || "Security check found protection off", job: sec.job.id });
  // A failure in the last day, unless the same action succeeded here afterwards.
  const lastOk = new Map();
  for (const j of S.jobs.values()) {
    const t = j.targets[a.id];
    if (t?.state === "succeeded") lastOk.set(j.title, Math.max(lastOk.get(j.title) ?? 0, Date.parse(t.finished_at ?? j.created_at)));
  }
  for (const j of jobsSorted()) {
    const t = j.targets[a.id];
    if (t?.state !== "failed" || !t.finished_at || days(t.finished_at) >= 1 || j.title === "Security check") continue;
    if ((lastOk.get(j.title) ?? 0) > Date.parse(t.finished_at)) continue;
    const task = j.kind === "task" ? S.tasks.find((x) => x.label === j.title) : null;
    const kept = task ? a.task_runs?.[task.id] : null;
    if (kept?.state === "succeeded" && String(kept.at) > String(t.finished_at)) continue;
    out.push({ level: 2, icon: "alert", text: `Failed: ${j.title}`, job: j.id });
    break;
  }
  out.sort((x, y) => y.level - x.level);
  ISS.set(a.id, out);
  return out;
}

// ------------------------------------------------------------------- boot --
async function boot() {
  const theme = safeGet("fv-theme");
  if (theme) document.documentElement.dataset.theme = theme;
  try {
    S.user = (await api("GET", "/api/me")).user;
  } catch {
    return;
  }
  await loadState();
  connectEvents();
  setInterval(() => dirty(), 30_000); // refresh "x min ago"
}

async function loadState() {
  const st = await api("GET", "/api/state");
  S.master = st.master;
  S.agents = new Map(st.agents.map((a) => [a.id, a]));
  S.jobs = new Map(st.jobs.map((j) => [j.id, j]));
  JOBS = null;
  S.installers = st.installers;
  S.presets = st.presets;
  S.warnings = st.warnings;
  S.tasks = st.tasks;
  S.accountActions = st.account_actions;
  S.scripts = st.scripts ?? [];
  S.log = st.log;
  fromHash();
  renderShell();
}

let es = null;
function connectEvents() {
  es?.close();
  es = new EventSource("/api/events");
  es.addEventListener("agent", (e) => {
    const a = JSON.parse(e.data);
    S.agents.set(a.id, a);
    dirty();
  });
  es.addEventListener("job", (e) => {
    const j = JSON.parse(e.data);
    S.jobs.set(j.id, j);
    JOBS = null;
    jobChanged(j);
    dirty();
  });
  es.addEventListener("job-removed", (e) => {
    S.jobs.delete(JSON.parse(e.data).id);
    JOBS = null;
    dirty();
  });
  es.addEventListener("installers", (e) => {
    S.installers = JSON.parse(e.data);
    dirty();
  });
  es.addEventListener("scripts", (e) => {
    S.scripts = JSON.parse(e.data);
    dirty();
  });
  es.addEventListener("master", (e) => {
    S.master = JSON.parse(e.data);
    const card = document.getElementById("agent-card");
    if (card) fillAgentCard(card, card._pkgInput);
    dirty();
  });
  es.addEventListener("log", (e) => {
    S.log.push(JSON.parse(e.data));
    if (S.log.length > 300) S.log.shift();
    if (S.showLog) dirty();
  });
  es.addEventListener("reload", () => loadState().catch(fail));
  es.onerror = () => {
    api("GET", "/api/me").catch(() => {}); // a 401 means the session ended
  };
}

let queued = false;
function dirty() {
  ISS = new Map();
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    renderLive();
  });
}
function renderLive() {
  ISS = new Map();
  if (!$("#top")) return;
  renderTop();
  if (S.page === "computers") {
    paintList();
    paintCenter();
    paintActions();
  }
  if (S.page === "scripts") paintScriptList();
  if (S.page === "startup") paintFleetStartup();
  paintActivity();
  S.drawer?.live?.();
}

// ------------------------------------------------------------------ login --
function showLogin() {
  es?.close();
  S.user = null;
  const err = h("div", { class: "err" });
  const user = h("input", { type: "text", autocomplete: "username", value: "admin" });
  const pw = h("input", { type: "password", autocomplete: "current-password" });
  const code = h("input", { type: "text", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "6", placeholder: "123456", class: "code-input" });
  const codeLabel = h("label", { class: "field" }, "Code from your authenticator app");
  const useRecovery = h(
    "a",
    {
      href: "#",
      class: "sub",
      onclick: (e) => {
        e.preventDefault();
        const toRecovery = code.getAttribute("maxlength") === "6";
        code.value = "";
        code.classList.toggle("code-input", !toRecovery);
        code.style.width = toRecovery ? "100%" : "";
        if (toRecovery) {
          code.removeAttribute("maxlength");
          code.setAttribute("inputmode", "text");
          code.setAttribute("autocomplete", "off");
          code.placeholder = "XXXX-XXXX-XXXX-XXXX";
          codeLabel.textContent = "Recovery code (each one works once)";
          useRecovery.textContent = "Use the authenticator app instead";
        } else {
          code.setAttribute("maxlength", "6");
          code.setAttribute("inputmode", "numeric");
          code.setAttribute("autocomplete", "one-time-code");
          code.placeholder = "123456";
          codeLabel.textContent = "Code from your authenticator app";
          useRecovery.textContent = "Lost your phone? Use a recovery code";
        }
        code.focus();
      },
    },
    "Lost your phone? Use a recovery code",
  );
  const codeRow = h("div", { class: "hidden" }, codeLabel, code, h("div", { style: { marginTop: "6px" } }, useRecovery));
  const go = h("button", { class: "btn primary big", type: "submit" }, "Sign in");
  const form = h(
    "form",
    {
      onsubmit: async (e) => {
        e.preventDefault();
        go.disabled = true;
        err.textContent = "";
        try {
          const r = await api("POST", "/api/login", { user: user.value, password: pw.value, code: code.value.trim() || undefined });
          if (r.need_code) {
            codeRow.classList.remove("hidden");
            go.disabled = false;
            go.textContent = "Verify";
            setTimeout(() => code.focus(), 0);
            return;
          }
          S.user = r.user;
          await loadState();
          connectEvents();
          if (r.used_recovery) {
            toast(
              r.recovery_left
                ? `Signed in with a recovery code — ${plural(r.recovery_left, "code")} left. If you lost your phone, set up two-step sign-in again in Settings.`
                : "That was your last recovery code. Make new ones in Settings → Security now.",
              true,
            );
          }
        } catch (ex) {
          err.textContent = ex.message;
          go.disabled = false;
        }
      },
    },
    h("label", { class: "field" }, "User"),
    user,
    h("label", { class: "field" }, "Password"),
    pw,
    codeRow,
    err,
    h("div", { style: { marginTop: "12px" } }, go),
  );
  put($("#app"),
    h("div", { class: "login" },
      h("div", { class: "login-art" },
        h("div", { class: "login-brand" }, h("img", { src: "/favicon.png", alt: "" }), "FleetView"),
        h("div", { class: "login-pitch" },
          h("h2", {}, "Every computer in the office, from one place."),
          h("ul", {},
            [["download", "Install software silently on one PC or all of them"], ["shieldCheck", "Security baseline, updates and health checks"], ["layers", "Apply many changes to many PCs at once"], ["key", "A shared, end-to-end encrypted password vault"]]
              .map(([ic, t]) => h("li", {}, h("span", { class: "li-ico" }, icon(ic, 16)), t)))),
        h("div", { class: "login-foot" }, location.host)),
      h("div", { class: "login-panel" },
        h("div", { class: "login-box" }, h("img", { class: "login-logo", src: "/favicon.png", alt: "" }), h("h1", {}, "Sign in"), h("p", {}, "Use your FleetView administrator account."), form))),
  );
  setTimeout(() => pw.focus(), 0);
}

// ------------------------------------------------------------------ shell --
const PAGES = {
  computers: { label: "Computers", icon: "monitor" },
  scripts: { label: "Scripts", icon: "terminal" },
  startup: { label: "Startup apps", icon: "zap" },
  passwords: { label: "Passwords", icon: "key" },
  settings: { label: "Settings", icon: "settings" },
};
/** #/computers, #/computers/<id> (one PC), #/scripts… (#/pc/<id> still works). */
function fromHash() {
  const p = location.hash.replace(/^#\/?/, "").split("/").map((x) => decodeURIComponent(x));
  const page = p[0] === "pc" ? "computers" : p[0] === "vault" ? "passwords" : PAGES[p[0]] ? p[0] : "computers";
  S.page = page;
  const id = page === "computers" && (p[0] === "pc" || p[0] === "computers") ? p[1] : null;
  if (id && S.agents.has(id)) S.sel = new Set([id]);
  else if (page === "computers" && S.sel.size === 1 && location.hash.split("/").length <= 2) S.sel = new Set();
}
window.addEventListener("hashchange", () => {
  if (!S.user) return;
  const before = S.page;
  fromHash();
  if (before !== S.page) mountPage();
  else if (S.page === "computers") selChanged(false);
  renderTop();
});
function go(page) {
  if (location.hash !== `#/${page}`) location.hash = `#/${page}`;
  else {
    S.page = page;
    mountPage();
    renderTop();
  }
}
function themeNow() {
  return document.documentElement.dataset.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
}
function toggleTheme() {
  const next = themeNow() === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  safeSet("fv-theme", next);
  renderTop();
}

function renderShell() {
  put($("#app"), h("div", { class: "app" }, h("header", { class: "top", id: "top" }), h("div", { class: "page", id: "page" })), h("div", { id: "drawer-root" }));
  renderTop();
  mountPage();
}

function renderTop() {
  const top = $("#top");
  if (!top) return;
  const agents = [...S.agents.values()];
  const online = agents.filter((a) => a.online).length;
  const attention = agents.filter((a) => issuesOf(a).length).length;
  const running = jobsSorted().filter((j) => !jobResult(j).done).length;
  const dark = themeNow() === "dark";
  put(top,
    h("a", { class: "brand", href: "#/computers" }, h("img", { src: "/favicon.png", alt: "" }), h("b", {}, "FleetView"), S.master?.name ? h("span", { class: "brand-sub" }, S.master.name) : null),
    h("nav", { class: "topnav" }, Object.entries(PAGES).map(([id, p]) => h("a", { href: `#/${id}`, class: S.page === id ? "active" : "" }, icon(p.icon, 15), h("span", {}, p.label)))),
    h("span", { class: "spacer" }),
    h("div", { class: "topstats" },
      h("span", { class: "ts", title: "Online computers" }, h("span", { class: "dot on" }), `${online}/${agents.length} online`),
      attention ? h("button", { class: "ts warn", title: "Show the computers that need attention", onclick: () => { S.filter = "attention"; S.sel.clear(); go("computers"); selChanged(false); } }, icon("alert", 13), `${attention} need attention`) : null,
      running ? h("span", { class: "ts run" }, h("span", { class: "spin" }), `${running} running`) : null),
    iconBtn(dark ? "sun" : "moon", dark ? "Light theme" : "Dark theme", toggleTheme),
    h("span", { class: "who", title: "Signed in" }, icon("user", 14), S.user),
    iconBtn("logout", "Sign out", async () => {
      lockVault();
      await api("POST", "/api/logout").catch(() => {});
      showLogin();
    }),
  );
  const one = S.page === "computers" && S.sel.size === 1 ? S.agents.get([...S.sel][0]) : null;
  document.title = `${one?.hostname ?? PAGES[S.page]?.label ?? "FleetView"} · FleetView`;
}

function mountPage() {
  closeDrawer();
  const page = $("#page");
  if (!page) return;
  page.dataset.page = S.page;
  if (S.page === "computers") return mountComputers(page);
  if (S.page === "scripts") return mountScripts(page);
  if (S.page === "startup") return mountStartup(page);
  if (S.page === "settings") return mountSettings(page);
  if (S.page === "passwords") return mountVault(page);
}

// --------------------------------------------------------------- vault --
let vaultModule = null;
async function mountVault(page) {
  const main = h("section", { class: "scroll-page", id: "main" });
  put(page, main);
  vaultModule ??= await import("./vault/ui.js");
  if (S.page !== "passwords") return;
  vaultModule.renderVault(main, { h, put, api, toast, fail, openDrawer, closeDrawer, openSecurity: () => go("settings") });
}
function lockVault() {
  vaultModule?.lockVault("signed out");
}
// The vault's own edit forms use a side panel; nothing else does.
function openDrawer(d) {
  S.drawer = d;
  const root = $("#drawer-root");
  const header = h("header", {}, h("h2", { class: "grow" }, d.title), d.headTools?.(), h("button", { class: "btn ghost", onclick: closeDrawer, title: "Close (Esc)" }, "✕"));
  d.body = h("div", { class: "body" });
  d.footer = h("footer", {});
  put(root, h("div", { class: "scrim", onclick: closeDrawer }), h("aside", { class: `drawer${d.wide ? " wide" : ""}` }, header, d.body, d.footer));
  d.render();
}
function closeDrawer() {
  S.drawer = null;
  $("#drawer-root")?.replaceChildren();
}

// ======================================================= computers page ==
function mountComputers(page) {
  const search = h("input", {
    type: "search",
    id: "list-search",
    placeholder: "Search name, user, IP, tag…  ( / )",
    value: S.query,
    oninput: (e) => {
      S.query = e.target.value;
      paintList(true);
      if (S.sel.size !== 1) paintCenter(true);
    },
  });
  put(page,
    h("div", { class: "ws" },
      h("aside", { class: "list" },
        h("div", { class: "list-head" }, h("div", { class: "input-ico" }, icon("search", 15), search), h("div", { class: "chips", id: "list-chips" })),
        h("div", { class: "list-body", id: "list-body" }),
        h("div", { class: "list-foot", id: "list-foot" })),
      h("section", { class: "center", id: "center" }),
      h("aside", { class: "side" }, h("div", { class: "side-act", id: "actions" }), h("div", { class: "side-log", id: "activity" }))),
  );
  ACT_KEY = "";
  paintList(true);
  paintCenter(true);
  paintActions(true);
  paintActivity(true);
}

// ---- the computer list ----
function listAgents() {
  const q = S.query.trim().toLowerCase();
  return [...S.agents.values()]
    .filter((a) => {
      if (S.filter === "online" && !a.online) return false;
      if (S.filter === "offline" && a.online) return false;
      if (S.filter === "attention" && !issuesOf(a).length) return false;
      if (S.filter === "dirty" && a.cleaned) return false;
      if (S.filter === "outdated" && !a.outdated) return false;
      if (S.tag && !(a.tags ?? []).includes(S.tag)) return false;
      return !q || [a.hostname, a.user, a.ip, a.os, ...(a.tags ?? [])].some((x) => String(x ?? "").toLowerCase().includes(q));
    })
    .sort((a, b) => (b.online - a.online) || byHost(a, b));
}
function setFilter(f) {
  S.filter = S.filter === f && f !== "all" ? "all" : f;
  paintList(true);
  paintCenter(true);
}
function paintList(force = false) {
  for (const id of [...S.sel]) if (!S.agents.has(id)) S.sel.delete(id);
  const chips = $("#list-chips");
  const body = $("#list-body");
  const foot = $("#list-foot");
  if (!body) return;
  const agents = [...S.agents.values()];
  const count = (f) => agents.filter(f).length;
  const chip = (id, label, n) => (n || id === "all" || S.filter === id ? h("button", { class: `chip${S.filter === id ? " active" : ""}`, onclick: () => setFilter(id) }, label, h("span", { class: "n" }, n)) : null);
  const tags = [...new Set(agents.flatMap((a) => a.tags ?? []))].sort();
  const drawChips = () =>
    put(chips,
      chip("all", "All", agents.length),
      chip("online", "Online", count((a) => a.online)),
      chip("offline", "Offline", count((a) => !a.online)),
      chip("attention", "Attention", count((a) => issuesOf(a).length)),
      chip("dirty", "Not cleaned", count((a) => !a.cleaned)),
      chip("outdated", "Old agent", count((a) => a.outdated)),
      tags.length
        ? h("select", { class: "chip-select", title: "Only computers with this tag", onchange: (e) => { S.tag = e.target.value; paintList(true); paintCenter(true); } },
            h("option", { value: "" }, "All tags"), tags.map((t) => h("option", { value: t, selected: S.tag === t }, t)))
        : null);
  force ? drawChips() : paint(chips, drawChips);

  const list = listAgents();
  const online = agents.filter((a) => a.online).length;
  put(body,
    h("button", { class: `li li-all${S.sel.size ? "" : " active"}`, onclick: () => selectNone() },
      h("span", { class: "li-ico" }, icon("layers", 15)),
      h("span", { class: "li-main" }, h("b", {}, "All computers"), h("small", {}, `${online} online of ${agents.length}`))),
    list.length
      ? list.map((a) => {
          const iss = issuesOf(a);
          const act = activeOn(a.id);
          const on = S.sel.has(a.id);
          return h("div", { class: `li${on ? " sel" : ""}${S.sel.size === 1 && on ? " focus" : ""}${a.online ? "" : " off"}`, onclick: (e) => rowClick(e, a.id), title: [a.hostname, shortUser(a.user), a.ip, a.os].filter(Boolean).join(" · ") },
            h("input", { type: "checkbox", checked: on, title: "Pick (Ctrl+click a row also adds it)", onclick: (e) => { e.stopPropagation(); toggleSel(a.id); } }),
            h("span", { class: `dot${a.online ? " on" : ""}` }),
            h("span", { class: "li-main" }, h("b", {}, a.hostname), h("small", {}, a.online ? shortUser(a.user) || a.ip || "online" : `offline · ${ago(a.last_seen)}`)),
            act
              ? h("span", { class: "spin", title: `${act.j.title}: ${STATE_LABEL[act.t.state]?.[0] ?? act.t.state}` })
              : iss.length
                ? h("span", { class: `li-flag lvl${iss[0].level}`, title: iss.map((i) => i.text).join("\n") }, icon(iss[0].icon, 13))
                : null,
            a.online ? h("span", { class: "li-bars", title: `CPU ${a.cpu ?? "—"}% · memory ${a.mem ?? "—"}% · disk ${a.disk ?? "—"}%` }, [a.cpu, a.mem, a.disk].map((v) => h("i", { class: v >= 90 ? "hot" : v >= 75 ? "warm" : "", style: { height: `${Math.max(8, Math.min(100, v ?? 0))}%` } }))) : null);
        })
      : h("div", { class: "list-empty" }, S.agents.size ? "No computers match." : "No computers yet — get the agent installer in Settings."));
  const shownAll = list.length > 0 && list.every((a) => S.sel.has(a.id));
  put(foot,
    S.sel.size ? h("span", { class: "grow" }, h("b", {}, S.sel.size), " picked") : h("span", { class: "grow sub" }, "Click a PC · Ctrl/Shift+click to pick several"),
    list.length && !shownAll ? h("button", { class: "linkish", onclick: () => { list.forEach((a) => S.sel.add(a.id)); selChanged(); } }, `Pick ${list.length === S.agents.size ? "all" : `these ${list.length}`}`) : null,
    S.sel.size ? h("button", { class: "linkish", onclick: () => selectNone() }, "Clear") : null);
}
function rowClick(e, id) {
  if (e.ctrlKey || e.metaKey) return toggleSel(id);
  if (e.shiftKey && S.anchor) {
    const ids = listAgents().map((a) => a.id);
    const i = ids.indexOf(S.anchor), j = ids.indexOf(id);
    if (i >= 0 && j >= 0) {
      const [x, y] = i < j ? [i, j] : [j, i];
      ids.slice(x, y + 1).forEach((k) => S.sel.add(k));
      return selChanged();
    }
  }
  S.sel = new Set([id]);
  S.anchor = id;
  selChanged();
}
function toggleSel(id) {
  S.sel.has(id) ? S.sel.delete(id) : S.sel.add(id);
  S.anchor = id;
  selChanged();
}
function selectNone() {
  S.sel.clear();
  selChanged();
}
function selChanged(push = true) {
  const one = S.sel.size === 1 ? [...S.sel][0] : null;
  const hash = one ? `#/computers/${encodeURIComponent(one)}` : "#/computers";
  if (push && location.hash !== hash) history[one ? "pushState" : "replaceState"](null, "", hash);
  if (S.page !== "computers") return;
  S.actAll = false;
  paintList(true);
  paintCenter(true);
  paintActions(true);
  paintActivity(true);
  renderTop();
  $("#list-body .li.focus")?.scrollIntoView({ block: "nearest" });
}
function stepPc(dir) {
  const ids = listAgents().map((a) => a.id);
  if (!ids.length) return;
  const cur = S.sel.size === 1 ? ids.indexOf([...S.sel][0]) : -1;
  const next = ids[(cur < 0 ? (dir > 0 ? 0 : ids.length - 1) : cur + dir + ids.length) % ids.length];
  S.sel = new Set([next]);
  S.anchor = next;
  selChanged();
}

document.addEventListener("keydown", (e) => {
  if (!S.user) return;
  if (e.key === "Escape" && S.drawer) return closeDrawer();
  const typing = e.target.closest?.("input, textarea, select, [contenteditable]");
  if (typing || e.ctrlKey || e.metaKey || e.altKey || S.page !== "computers" || S.drawer) return;
  if (e.key === "/") {
    e.preventDefault();
    $("#list-search")?.focus();
  } else if (e.key === "ArrowDown" || e.key === "j") {
    e.preventDefault();
    stepPc(1);
  } else if (e.key === "ArrowUp" || e.key === "k") {
    e.preventDefault();
    stepPc(-1);
  } else if (e.key === "Escape" && S.sel.size) {
    selectNone();
  }
});

// ---- the middle: fleet, a selection or one PC ----
function paintCenter(force = false) {
  const el = $("#center");
  if (!el) return;
  const run = () => {
    const one = S.sel.size === 1 ? S.agents.get([...S.sel][0]) : null;
    put(el, one ? pcView(one) : fleetView());
  };
  force ? run() : paint(el, run);
}

const FILTER_TITLE = { all: "All computers", online: "Online computers", offline: "Offline computers", attention: "Computers that need attention", dirty: "Not cleaned yet", outdated: "Computers with an old agent" };
function fleetView() {
  const multi = S.sel.size > 1;
  const list = multi ? [...S.sel].map((id) => S.agents.get(id)).filter(Boolean).sort(byHost) : listAgents();
  const on = list.filter((a) => a.online).length;
  const viewSeg = h("div", { class: "seg" },
    ["tiles", "table"].map((v) => h("button", { class: S.fleetView === v ? "active" : "", onclick: () => { S.fleetView = v; safeSet("fv-fleet", v); paintCenter(true); } }, icon(v === "tiles" ? "layers" : "menu", 14), v === "tiles" ? "Tiles" : "Table")));
  return h("div", { class: "fleet" },
    h("div", { class: "c-head" },
      h("div", { class: "c-title" },
        h("h1", {}, multi ? `${list.length} computers picked` : `${FILTER_TITLE[S.filter] ?? "Computers"}${S.tag ? ` · ${S.tag}` : ""}${S.query ? ` matching “${S.query}”` : ""}`),
        h("div", { class: "sub" }, `${on} online · ${list.length - on} offline${multi ? " — actions on the right go to these" : ""}`)),
      h("span", { class: "spacer" }),
      multi ? btn("Clear the pick", selectNone, { cls: "ghost small", ic: "x" }) : null,
      viewSeg),
    multi ? null : kpis(),
    h("div", { class: "fleet-body", "data-scroll": "fleet" },
      !list.length
        ? h("div", { class: "empty" }, S.agents.size ? "No computers match the filter." : "No computers yet. Download the agent installer in Settings and run it on each PC — they appear here within seconds.")
        : S.fleetView === "table"
          ? fleetTable(list)
          : h("div", { class: "tiles" }, list.map(tile))),
  );
}

function kpis() {
  const agents = [...S.agents.values()];
  const n = agents.length;
  const online = agents.filter((a) => a.online).length;
  const attention = agents.filter((a) => issuesOf(a).length).length;
  const cleaned = agents.filter((a) => a.cleaned).length;
  const current = agents.filter((a) => !a.outdated).length;
  const speeds = agents.map((a) => a.speed?.down).filter((x) => x != null);
  const avgDown = speeds.length ? Math.round(speeds.reduce((s, x) => s + x, 0) / speeds.length) : null;
  const running = jobsSorted().filter((j) => !jobResult(j).done).length;
  const k = (label, value, foot, tone, filter, onclick) =>
    h("button", { class: `kpi ${tone}${filter && S.filter === filter ? " active" : ""}`, onclick: onclick ?? (filter ? () => setFilter(filter) : null), disabled: !onclick && !filter },
      h("span", { class: "kpi-l" }, label), h("b", {}, value), h("span", { class: "kpi-f" }, foot));
  return h("div", { class: "kpis" },
    k("Online", `${online} / ${n}`, n - online ? `${n - online} offline` : "all online", "blue", "online"),
    k("Need attention", attention, attention ? "click to list them" : "nothing to fix", attention ? "warn" : "ok", "attention"),
    k("Running", running, running ? "progress on the right" : "nothing running", "violet", null, () => { S.actAll = true; S.showLog = false; paintActivity(true); }),
    k("Cleaned", `${cleaned} / ${n}`, n - cleaned ? `${n - cleaned} to go` : "all cleaned", "ok", "dirty"),
    k("Internet ↓ avg", avgDown != null ? `${avgDown} Mbps` : "—", speeds.length ? `from ${plural(speeds.length, "PC")}` : "no speed tests yet", "teal", null),
    k("Agent current", `${current} / ${n}`, n - current ? `${n - current} to update` : "all up to date", "violet", "outdated"));
}

function tile(a) {
  const iss = issuesOf(a);
  const act = activeOn(a.id);
  const on = S.sel.has(a.id);
  const bar = (label, v) => h("div", { class: "tb" }, h("span", { class: "tb-l" }, label), meter(v), h("span", { class: "tb-n" }, v == null ? "—" : `${v}%`));
  return h("div", { class: `tile${on ? " sel" : ""}${a.online ? "" : " off"}`, onclick: (e) => rowClick(e, a.id) },
    h("div", { class: "tile-top" },
      h("input", { type: "checkbox", checked: on, onclick: (e) => { e.stopPropagation(); toggleSel(a.id); } }),
      h("span", { class: `dot${a.online ? " on" : ""}` }),
      h("b", { class: "ell" }, a.hostname),
      h("span", { class: "spacer" }),
      a.cleaned ? h("span", { class: "t-clean", title: `Cleaned ${ago(a.cleaned.at)}` }, icon("sparkles", 13)) : null),
    h("div", { class: "tile-sub ell" }, a.online ? [shortUser(a.user), a.ip].filter(Boolean).join(" · ") || "online" : `offline · ${ago(a.last_seen)}`),
    h("div", { class: "tile-bars" }, bar("CPU", a.online ? a.cpu : null), bar("MEM", a.online ? a.mem : null), bar("DISK", a.disk)),
    h("div", { class: `tile-foot ell${act ? " run" : iss.length ? ` lvl${iss[0].level}` : ""}`, title: act ? act.t.message || act.j.title : iss.map((i) => i.text).join("\n") },
      act
        ? [h("span", { class: "spin" }), act.t.steps ? `${act.j.title} · step ${act.t.steps.filter((s) => s.state === "succeeded" || s.state === "failed").length + 1}/${act.t.steps.length}` : act.j.title]
        : iss.length
          ? [icon(iss[0].icon, 12), iss[0].text, iss.length > 1 ? ` +${iss.length - 1}` : ""]
          : a.speed?.down != null
            ? h("span", { class: "sub" }, `↓ ${Math.round(a.speed.down)} ↑ ${Math.round(a.speed.up ?? 0)} Mbps`)
            : h("span", { class: "sub" }, a.os?.replace(/^Microsoft /, "") ?? "")),
    act?.t.state === "sending" ? h("div", { class: "progress" }, h("i", { style: { width: `${Math.round((act.t.progress ?? 0) * 100)}%` } })) : null);
}

// Before/after cleaning, for the table (CPU and memory averages).
const FM = { data: null, key: "", loading: false };
function fleetMetrics() {
  const key = [...S.agents.values()].map((a) => `${a.id}:${a.cleaned?.at ?? ""}`).join(",");
  if (key !== FM.key && !FM.loading) {
    FM.key = key;
    FM.loading = true;
    api("GET", "/api/metrics/fleet")
      .then((d) => (FM.data = d))
      .catch(() => (FM.data = null))
      .finally(() => {
        FM.loading = false;
        if (S.page === "computers" && S.fleetView === "table") paintCenter();
      });
  }
  return new Map((FM.data?.rows ?? []).map((r) => [r.id, r]));
}
const SORTS = {
  name: byHost,
  status: (a, b) => (b.online - a.online) || issuesOf(b).length - issuesOf(a).length,
  user: (a, b) => String(a.user ?? "~").localeCompare(String(b.user ?? "~")),
  cpu: (a, b) => (a.online ? a.cpu ?? -1 : -1) - (b.online ? b.cpu ?? -1 : -1),
  mem: (a, b) => (a.mem ?? -1) - (b.mem ?? -1),
  disk: (a, b) => (a.disk ?? -1) - (b.disk ?? -1),
  net: (a, b) => (a.speed?.down ?? -1) - (b.speed?.down ?? -1),
  clean: (a, b) => (a.clean?.done ?? -1) - (b.clean?.done ?? -1),
  agent: (a, b) => String(a.agent_version).localeCompare(String(b.agent_version), undefined, { numeric: true }),
};
function delta(before, after, unit = "%") {
  if (before == null || after == null) return null;
  const d = Math.round((after - before) * 10) / 10;
  if (Math.abs(d) < 0.5) return h("span", { class: "delta" }, "±0");
  return h("span", { class: `delta ${d < 0 ? "good" : "worse"}` }, `${d > 0 ? "+" : ""}${d}${unit}`);
}
function fleetTable(list) {
  const fm = fleetMetrics();
  const sorted = [...list].sort((a, b) => S.sort.dir * (SORTS[S.sort.key] ?? SORTS.status)(a, b) || byHost(a, b));
  const th = (key, label, cls = "") =>
    h("th", { class: `${cls}${key ? " sortable" : ""}${S.sort.key === key ? " sorted" : ""}`, onclick: key ? () => { S.sort = { key, dir: S.sort.key === key ? -S.sort.dir : key === "name" || key === "user" ? 1 : -1 }; paintCenter(true); } : null },
      label, key && S.sort.key === key ? icon(S.sort.dir > 0 ? "chevronUp" : "chevronDown", 12) : null);
  const pct = (x) => (x == null ? "—" : `${r1(x)}%`);
  const ba = (b, x) => (b == null && x == null ? h("span", { class: "sub" }, "—") : [`${pct(b)} → ${pct(x)} `, delta(b, x) ?? ""]);
  const allOn = sorted.every((a) => S.sel.has(a.id));
  return h("table", { class: "grid" },
    h("thead", {}, h("tr", {},
      h("th", { class: "cb" }, h("input", { type: "checkbox", checked: allOn, title: "Pick all shown", onclick: () => { sorted.forEach((a) => (allOn ? S.sel.delete(a.id) : S.sel.add(a.id))); selChanged(); } })),
      th("name", "Computer"), th("status", "Status"), th("user", "User", "hide-md"), th("cpu", "CPU"), th("mem", "Memory"), th("disk", "Disk"), th("net", "Internet", "hide-md"),
      th("clean", "Checklist"), th(null, "CPU before → after", "hide-lg"), th(null, "Memory before → after", "hide-lg"), th("agent", "Agent", "hide-md"))),
    h("tbody", {}, sorted.map((a) => {
      const iss = issuesOf(a);
      const act = activeOn(a.id);
      const r = fm.get(a.id);
      const m = (v) => h("span", { class: "mcell" }, meter(v), h("span", {}, v == null ? "—" : `${v}%`));
      return h("tr", { class: S.sel.has(a.id) ? "sel" : "", onclick: (e) => rowClick(e, a.id) },
        h("td", { class: "cb" }, h("input", { type: "checkbox", checked: S.sel.has(a.id), onclick: (e) => { e.stopPropagation(); toggleSel(a.id); } })),
        h("td", {}, h("span", { class: `dot${a.online ? " on" : ""}` }), h("b", {}, a.hostname), (a.tags ?? []).slice(0, 2).map((t) => h("span", { class: "tag" }, t))),
        h("td", {}, act ? h("span", { class: "run-txt" }, h("span", { class: "spin" }), act.j.title) : iss.length ? h("span", { class: `badge ${iss[0].level >= 2 ? "bad" : "warn"}`, title: iss.map((i) => i.text).join("\n") }, iss.length === 1 ? iss[0].text : `${iss.length} issues`) : a.online ? h("span", { class: "sub" }, "OK") : h("span", { class: "sub" }, `offline · ${ago(a.last_seen)}`)),
        h("td", { class: "hide-md" }, shortUser(a.user) || h("span", { class: "sub" }, "—")),
        h("td", {}, m(a.online ? a.cpu : null)),
        h("td", {}, m(a.online ? a.mem : null)),
        h("td", {}, m(a.disk)),
        h("td", { class: "hide-md" }, a.speed?.down != null ? `${Math.round(a.speed.down)} / ${Math.round(a.speed.up ?? 0)}` : h("span", { class: "sub" }, "—")),
        h("td", {}, a.clean ? h("span", { class: `ck-count${a.clean.ok ? " ok" : ""}`, title: a.clean.items.map((i) => `${i.ok ? "✓" : "✗"} ${i.label}${i.ok ? "" : ` — ${i.detail}`}`).join("\n") }, `${a.clean.done}/${a.clean.total}`) : "—", a.cleaned ? h("span", { class: "t-clean", title: `Cleaned ${ago(a.cleaned.at)}` }, icon("sparkles", 12)) : null),
        h("td", { class: "hide-lg" }, a.cleaned ? ba(r?.before?.cpu, r?.after?.cpu) : h("span", { class: "sub" }, "—")),
        h("td", { class: "hide-lg" }, a.cleaned ? ba(r?.before?.mem, r?.after?.mem) : h("span", { class: "sub" }, "—")),
        h("td", { class: "hide-md mono" }, a.agent_version || "—", a.outdated ? h("span", { class: "badge warn" }, "old") : null));
    })));
}

// ---- one PC ----
const PCX = new Map(); // per-PC data that isn't in the live state
function pcx(id) {
  let c = PCX.get(id);
  if (!c) {
    c = {
      loaded: false,
      detail: null,
      met: null,
      metKey: "",
      seg: "programs",
      swq: "",
      swLoading: false,
      shot: null,
      acc: { list: null, at: null, loading: false, error: "", form: null },
      su: { list: null, at: null, loading: false, error: "", showMs: false, pending: new Map() },
    };
    PCX.set(id, c);
  }
  return c;
}
function repaintPc(id) {
  if (S.page === "computers" && S.sel.size === 1 && S.sel.has(id)) paintCenter();
}
function metricsKey(id) {
  const a = S.agents.get(id);
  const finished = [...S.jobs.values()].filter((j) => j.targets[id]?.finished_at).length;
  return [a?.speed?.at, a?.cleaned?.at, finished].join("|");
}
async function loadMetrics(id) {
  const c = pcx(id);
  try {
    c.met = await api("GET", `/api/agents/${id}/metrics`);
  } catch {
    c.met = null;
  }
  repaintPc(id);
}
async function loadDetail(id) {
  const c = pcx(id);
  try {
    c.detail = await api("GET", `/api/agents/${id}`);
  } catch (e) {
    fail(e);
  }
  repaintPc(id);
}
async function loadAccounts(id) {
  const acc = pcx(id).acc;
  acc.loading = true;
  acc.error = "";
  repaintPc(id);
  try {
    const r = await api("POST", `/api/agents/${id}/accounts`);
    acc.list = r.accounts;
    acc.at = r.at;
  } catch (e) {
    acc.error = e.message;
  }
  acc.loading = false;
  repaintPc(id);
}
async function loadStartup(id) {
  const su = pcx(id).su;
  su.loading = true;
  su.error = "";
  repaintPc(id);
  try {
    const r = S.agents.get(id)?.online ? await api("POST", `/api/agents/${id}/startup`) : await api("GET", `/api/agents/${id}/startup`);
    su.list = r.startup;
    su.at = r.at;
  } catch (e) {
    su.error = e.message;
  }
  su.loading = false;
  repaintPc(id);
}
async function reloadPrograms(id) {
  const c = pcx(id);
  const before = c.detail?.software_at ?? null;
  c.swLoading = true;
  repaintPc(id);
  try {
    await api("POST", `/api/agents/${id}/refresh`);
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      const fresh = await api("GET", `/api/agents/${id}`);
      if (fresh.software_at !== before) {
        c.detail = fresh;
        break;
      }
    }
  } catch (e) {
    fail(e);
  }
  c.swLoading = false;
  repaintPc(id);
}
async function takeShot(id) {
  const c = pcx(id);
  toast("Taking a screenshot — the user is notified");
  try {
    const blob = await api("POST", `/api/agents/${id}/screenshot`);
    if (c.shot) URL.revokeObjectURL(c.shot.url);
    c.shot = { url: URL.createObjectURL(blob), at: new Date().toISOString() };
    c.seg = "screen";
    repaintPc(id);
  } catch (e) {
    fail(e);
  }
}
/** Startup toggles finish as jobs: pick up their outcome. */
function settleToggles(id) {
  const su = pcx(id).su;
  for (const [jid, p] of su.pending) {
    const t = S.jobs.get(jid)?.targets[id];
    if (!t || !["succeeded", "failed", "skipped", "cancelled"].includes(t.state)) continue;
    su.pending.delete(jid);
    if (t.state === "succeeded") p.entry.enabled = p.enable;
    else toast(`${p.entry.name}: ${t.message || t.state}`, true);
  }
}

function pcView(a) {
  const c = pcx(a.id);
  if (!c.loaded) {
    c.loaded = true;
    c.metKey = metricsKey(a.id);
    loadDetail(a.id);
    loadMetrics(a.id);
  } else {
    const k = metricsKey(a.id);
    if (k !== c.metKey) {
      c.metKey = k;
      loadMetrics(a.id);
    }
  }
  settleToggles(a.id);
  return h("div", { class: "pc" },
    pcHead(a, c),
    pcStats(a, c),
    h("div", { class: "pc-body" },
      h("div", { class: "pc-left" }, perfCard(a, c), dataCard(a, c)),
      h("div", { class: "pc-right", "data-scroll": "pcr" }, checklistCard(a, c), systemCard(a, c), notesCard(a, c))));
}

function pcHead(a, c) {
  const iss = issuesOf(a);
  return h("div", { class: "pc-head" },
    h("div", { class: "pc-title" },
      h("h1", {}, a.hostname),
      h("span", { class: `status ${a.online ? "on" : "off"}` }, h("span", { class: "sdot" }), a.online ? "Online" : `Offline · seen ${ago(a.last_seen)}`),
      a.cleaned ? h("span", { class: "badge ok", title: `Cleaned ${new Date(a.cleaned.at).toLocaleString()} by ${a.cleaned.by || "—"}` }, icon("sparkles", 12), "Cleaned") : null,
      a.pending_name ? h("span", { class: "badge warn", title: "Takes effect when the PC restarts" }, `→ ${a.pending_name} after restart`) : null,
      iss.filter((i) => i.level >= 1).slice(0, 2).map((i) => h("span", { class: `badge ${i.level >= 2 ? "bad" : "warn"}`, title: i.text, onclick: i.job ? () => showJob(i.job) : null }, icon(i.icon, 12), i.text)),
      h("span", { class: "spacer" }),
      btn("Screenshot", () => takeShot(a.id), { cls: "small", ic: "camera", disabled: !a.online, title: a.online ? "The signed-in user is notified" : "The PC is offline" }),
      btn("Refresh", () => api("POST", `/api/agents/${a.id}/refresh`).then(() => { toast("Asked the PC for fresh data"); setTimeout(() => loadDetail(a.id), 1500); }).catch(fail), { cls: "small", ic: "refresh", disabled: !a.online, title: "Read hardware and programs again" }),
      !a.online ? armBtn({ label: "Remove", confirm: "Remove from the list?", cls: "small ghost danger", ic: "trash", title: "It comes back if its agent connects again", run: () => api("DELETE", `/api/agents/${a.id}`).then(selectNone).catch(fail) }) : null,
      h("span", { class: "pc-step" }, iconBtn("chevronUp", "Previous computer (↑ or K)", () => stepPc(-1)), iconBtn("chevronDown", "Next computer (↓ or J)", () => stepPc(1)))),
    h("div", { class: "pc-meta" },
      a.user ? h("span", {}, icon("user", 13), shortUser(a.user)) : null,
      a.ip ? h("span", {}, icon("globe", 13), a.ip) : null,
      a.os ? h("span", {}, icon("monitor", 13), a.os.replace(/^Microsoft /, "")) : null,
      h("span", {}, icon("clock", 13), `up ${uptime(a.uptime_secs)}`),
      h("span", {}, icon("package", 13), `agent ${a.agent_version || "—"}`, a.outdated ? h("span", { class: "badge warn" }, "update available") : null),
      (a.tags ?? []).map((t) => h("span", { class: "tag" }, t))));
}

function pcStats(a, c) {
  const t = c.detail?.telemetry;
  const met = c.met;
  const stat = (label, value, bar, foot, tool) =>
    h("div", { class: "stat" }, h("div", { class: "stat-top" }, h("span", { class: "stat-l" }, label), tool ?? null), h("b", {}, value), bar ?? null, h("div", { class: "stat-f" }, foot));
  const disks = t?.disks ?? [];
  const sp = a.speed?.down != null ? a.speed : (met?.speed ?? []).filter((s) => s.down != null).at(-1);
  const spRun = lastRun(a.id, "Internet speed test");
  const sec = runState(a.id, "Security check", S.tasks.find((x) => x.id === "security_status")?.fail_meaning);
  const secRunning = sec.cls === "running";
  return h("div", { class: "stats" },
    stat("CPU", a.online ? fmtPct(a.cpu) : "—", meter(a.online ? a.cpu : null), `7-day avg ${fmtPct(met?.week?.cpu)}${t?.cpu_cores ? ` · ${t.cpu_cores} cores` : ""}`),
    stat("Memory", a.online ? fmtPct(a.mem) : "—", meter(a.online ? a.mem : null), `${t ? `${Math.round(t.mem_total_mb / 1024)} GB · ` : ""}7-day avg ${fmtPct(met?.week?.mem)}`),
    stat("Disk", fmtPct(a.disk), meter(a.disk), disks.length ? disks.map((x) => `${x.mount} ${Math.round(x.available_gb)} GB free`).join(" · ") : "—"),
    stat("Internet",
      sp ? `↓ ${r1(sp.down)}  ↑ ${r1(sp.up)}` : "—",
      null,
      sp ? `Mbps · ${r1(sp.ping)} ms${sp.loss != null ? ` · loss ${r1(Math.max(sp.loss ?? 0, sp.loss_gw ?? 0))}%` : ""} · ${ago(sp.at)}` : a.speed?.error ? `last test failed: ${a.speed.error}` : "no speed test yet",
      h("button", { class: "linkish", disabled: !a.online || (spRun && RUNNING.has(spRun.state)), onclick: () => runTask(target(), taskById("speed_test")) }, spRun && RUNNING.has(spRun.state) ? "testing…" : "test")),
    stat("Security",
      h("span", { class: `sec ${sec.cls}` }, sec.cls === "done" ? "Protected" : sec.cls === "warn" || sec.cls === "bad" ? "Check failed" : secRunning ? "Checking…" : "Not checked"),
      null,
      sec.r ? `${sec.text}${sec.r.message ? ` — ${sec.r.message}` : ""}` : "run a security check",
      h("button", { class: "linkish", disabled: !a.online || secRunning, onclick: () => runTask(target(), taskById("security_status")) }, "check")));
}

const SVG = "http://www.w3.org/2000/svg";
function svg(tag, attrs, ...kids) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs ?? {})) el.setAttribute(k, String(v));
  for (const k of kids) if (k) el.append(k);
  return el;
}
/** CPU (blue) and memory (amber) per hour over the last days, 0–100 %. */
function sparkChart(hours, days = 7) {
  const W = 600, H = 100, now = Date.now(), from = now - days * 86400_000;
  const pts = hours.filter((p) => Date.parse(p.t) >= from);
  if (pts.length < 2) return h("div", { class: "spark-empty sub" }, "Not enough history yet — it builds up while the PC is on.");
  const x = (t) => ((Date.parse(t) - from) / (now - from)) * W;
  const y = (v) => H - 3 - (Math.max(0, Math.min(100, v)) / 100) * (H - 6);
  const path = (key) => {
    let d = "", prev = 0;
    for (const p of pts) {
      const t = Date.parse(p.t);
      d += `${!d || t - prev > 2 * 3600_000 ? "M" : "L"}${x(p.t).toFixed(1)},${y(p[key]).toFixed(1)}`;
      prev = t;
    }
    return d;
  };
  const grid = [25, 50, 75].map((v) => svg("line", { x1: 0, x2: W, y1: y(v), y2: y(v), class: "spark-grid" }));
  const dayLines = [];
  for (let i = 1; i < days; i++) dayLines.push(svg("line", { x1: (i / days) * W, x2: (i / days) * W, y1: 0, y2: H, class: "spark-grid" }));
  return svg("svg", { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "none", class: "spark", role: "img", "aria-label": "CPU and memory, last 7 days" },
    ...grid, ...dayLines, svg("path", { d: path("mem"), class: "spark-mem" }), svg("path", { d: path("cpu"), class: "spark-cpu" }));
}
function perfCard(a, c) {
  const snap = c.met?.snaps?.at(-1);
  const snapRun = lastRun(a.id, "Performance snapshot");
  const measuring = snapRun && RUNNING.has(snapRun.state);
  return h("section", { class: "card perf" },
    h("div", { class: "card-h" },
      h("h3", {}, "Last 7 days"),
      h("span", { class: "legend" }, h("i", { class: "k cpu" }), "CPU", h("i", { class: "k mem" }), "Memory"),
      h("span", { class: "spacer" }),
      snap ? h("span", { class: "sub ell", title: snap.top?.length ? `Most memory: ${snap.top.map((p) => `${p.name} ${p.mb} MB`).join(", ")}` : "" }, `Snapshot ${ago(snap.at)}: ${snap.processes ?? "?"} processes${snap.boot_ms ? ` · boot ${Math.round(snap.boot_ms / 1000)} s` : ""}`) : null,
      h("button", { class: "linkish", disabled: !a.online || measuring, onclick: () => runTask(target(), taskById("perf_snapshot")) }, measuring ? "measuring… (30 s)" : "take snapshot")),
    c.met ? sparkChart(c.met.hours ?? []) : h("div", { class: "spark-empty sub" }, "Loading history…"));
}

// The data card: programs, startup, accounts, history — the lists you act on.
function dataCard(a, c) {
  const segs = [
    ["programs", `Programs${c.detail ? ` (${c.detail.software?.length ?? 0})` : a.software_count ? ` (${a.software_count})` : ""}`],
    ["startup", "Startup"],
    ["accounts", "Accounts"],
    ["history", "History"],
    c.shot ? ["screen", "Screenshot"] : null,
  ].filter(Boolean);
  if (c.seg === "startup" && !c.su.list && !c.su.loading && !c.su.error) loadStartup(a.id);
  if (c.seg === "accounts" && !c.acc.list && !c.acc.loading && !c.acc.error && a.online) loadAccounts(a.id);
  const body =
    c.seg === "startup" ? startupSeg(a, c)
    : c.seg === "accounts" ? accountsSeg(a, c)
    : c.seg === "history" ? historySeg(a)
    : c.seg === "screen" && c.shot ? [h("div", { class: "seg-tools sub" }, `Taken ${ago(c.shot.at)}`, h("span", { class: "spacer" }), h("button", { class: "linkish", onclick: () => { URL.revokeObjectURL(c.shot.url); c.shot = null; c.seg = "programs"; repaintPc(a.id); } }, "discard")), h("img", { class: "shot", src: c.shot.url, alt: "Screenshot" })]
    : programsSeg(a, c);
  return h("section", { class: "card data" },
    h("div", { class: "card-h" }, h("div", { class: "seg" }, segs.map(([k, label]) => h("button", { class: c.seg === k ? "active" : "", onclick: () => { c.seg = k; repaintPc(a.id); paintCenter(true); } }, label)))),
    h("div", { class: "data-body", "data-scroll": `data-${c.seg}` }, body));
}

function programsSeg(a, c) {
  const rows = () => {
    const q = c.swq.toLowerCase();
    const list = (c.detail?.software ?? []).filter((s) => !q || `${s.name} ${s.publisher ?? ""}`.toLowerCase().includes(q)).sort((x, y) => x.name.localeCompare(y.name));
    if (!c.detail) return [h("div", { class: "empty" }, "Loading…")];
    if (!list.length) return [h("div", { class: "empty" }, q ? "No program matches." : "No program list from this PC yet.")];
    return list.map((s) =>
      h("div", { class: "row-item" },
        h("div", { class: "grow ell" }, h("b", {}, s.name), h("span", { class: "sub" }, `  ${[s.version, s.publisher].filter(Boolean).join(" · ")}`)),
        s.uninstall_string
          ? armBtn({ label: "Uninstall", confirm: `Uninstall ${s.name}?`, cls: "small ghost danger", run: () => createJob({ kind: "uninstall", targets: [a.id], payload: { name: s.name } }) })
          : null));
  };
  const listBox = h("div", { class: "rows" }, rows());
  return [
    h("div", { class: "seg-tools" },
      h("input", { type: "search", class: "sm", placeholder: "Search programs…", value: c.swq, oninput: (e) => { c.swq = e.target.value; put(listBox, rows()); } }),
      h("span", { class: "sub ell" }, c.swLoading ? "Asking the PC…" : c.detail?.software_at ? `list from ${ago(c.detail.software_at)}` : ""),
      h("button", { class: "linkish", disabled: !a.online || c.swLoading, onclick: () => reloadPrograms(a.id) }, "reload"),
      h("button", { class: "linkish", onclick: () => { S.tool = "install"; paintActions(true); } }, "install new…")),
    listBox,
  ];
}

const STARTUP_KIND = { run: "Registry Run", runonce: "Run once", folder: "Startup folder", task: "Scheduled task" };
function startupWhere(e) {
  if (e.kind === "task") return `${e.trigger === "boot" ? "at boot" : "at sign-in"}${e.user ? ` · as ${e.user}` : ""}`;
  if (e.scope === "user") return e.user ? shortUser(e.user) : "each user";
  return e.scope === "machine32" ? "all users (32-bit)" : "all users";
}
function startupSeg(a, c) {
  const su = c.su;
  const head = h("div", { class: "seg-tools" },
    h("span", { class: "sub grow" }, su.loading ? "Asking the PC…" : su.at ? `Read ${ago(su.at)} · disabling works like Task Manager` : ""),
    h("label", { class: "check inline" }, h("input", { type: "checkbox", checked: su.showMs, onchange: (e) => { su.showMs = e.target.checked; repaintPc(a.id); } }), "Windows tasks"),
    h("button", { class: "linkish", disabled: !a.online || su.loading, onclick: () => loadStartup(a.id) }, "reload"));
  if (su.error) return [head, h("div", { class: "note" }, su.error)];
  if (!su.list) return [head, h("div", { class: "empty" }, su.loading ? "Loading…" : "The PC is offline and was never scanned.")];
  const shown = su.list.filter((e) => su.showMs || !e.microsoft);
  const toggle = async (e, enable) => {
    const job = await createJob({ kind: "startup", targets: [a.id], payload: { kind: e.kind, scope: e.scope, sid: e.sid, name: e.name, task_path: e.task_path, enable } });
    if (job) su.pending.set(job.id, { key: e.key, sid: e.sid, enable, entry: e });
    repaintPc(a.id);
  };
  return [
    head,
    !a.online ? h("div", { class: "note" }, "The PC is offline — this is the last list it sent.") : null,
    shown.length
      ? h("div", { class: "rows" }, shown.map((e) => {
          const busy = [...su.pending.values()].some((p) => p.key === e.key && p.sid === e.sid);
          return h("div", { class: `row-item${e.enabled === false ? " dim" : ""}` },
            h("div", { class: "grow ell" },
              h("b", {}, e.name), " ",
              h("span", { class: "pill" }, STARTUP_KIND[e.kind]), " ",
              h("span", { class: "sub" }, startupWhere(e)),
              h("div", { class: "sub mono ell", title: e.location }, e.command || "—")),
            e.enabled === null ? h("span", { class: "pill", title: "This user is signed out" }, "unknown") : null,
            e.can_toggle
              ? h("button", { class: `toggle${e.enabled === false ? "" : " on"}`, disabled: !a.online || busy, title: e.enabled === false ? "Disabled — click to enable" : "Enabled — click to disable", onclick: () => toggle(e, e.enabled === false) }, h("i"))
              : null);
        }))
      : h("div", { class: "empty" }, "Nothing starts automatically on this PC."),
  ];
}

function accountsSeg(a, c) {
  const acc = c.acc;
  const head = h("div", { class: "seg-tools" },
    h("span", { class: "sub grow" }, acc.loading ? "Asking the PC…" : acc.at ? `Read ${ago(acc.at)}` : ""),
    h("button", { class: "linkish", disabled: !a.online || acc.loading, onclick: () => loadAccounts(a.id) }, "reload"),
    h("button", { class: "linkish", disabled: !a.online, onclick: () => { acc.form = { ...newAccountState("create"), fixedUser: false }; repaintPc(a.id); } }, "new account"));
  const form = (st) =>
    h("div", { class: "inline-form" },
      accountForm(st, () => repaintPc(a.id)),
      h("div", { class: "row" },
        st.action === "delete"
          ? armBtn({ label: `Delete ${st.user}`, confirm: "Click again to delete", cls: "danger small", run: () => submitAccount(st, [a.id], false).then(() => { acc.form = null; repaintPc(a.id); setTimeout(() => loadAccounts(a.id), 4000); }).catch(fail) })
          : btn("Apply", () => submitAccount(st, [a.id], false).then(() => { acc.form = null; repaintPc(a.id); setTimeout(() => loadAccounts(a.id), 4000); }).catch(fail), { cls: "primary small" }),
        btn("Cancel", () => { acc.form = null; repaintPc(a.id); }, { cls: "ghost small" })));
  if (!a.online && !acc.list) return [head, h("div", { class: "empty" }, "The PC is offline. Use Local accounts on the right to queue a change for when it connects.")];
  if (acc.error) return [head, h("div", { class: "note" }, acc.error)];
  if (!acc.list) return [head, h("div", { class: "empty" }, "Loading…")];
  const kindOf = (u) => u.default_kind ?? (u.builtin ? "builtin" : null);
  const row = (u) => {
    const kind = kindOf(u);
    const act = (action) => () => { acc.form = newAccountState(action, u.name); repaintPc(a.id); };
    return [
      h("div", { class: `row-item${kind ? " dim" : ""}` },
        h("div", { class: "grow ell" },
          h("b", {}, u.name), " ",
          u.admin ? h("span", { class: "pill blue" }, "Admin") : null, " ",
          !u.enabled ? h("span", { class: "pill" }, "Disabled") : null, " ",
          kind === "builtin" ? h("span", { class: "pill" }, "Windows") : kind === "setup" ? h("span", { class: "pill warn", title: "Left over from Windows setup; usually safe to delete" }, "Setup leftover") : null,
          h("div", { class: "sub ell" }, [u.full_name || u.description, u.last_logon ? `signed in ${ago(u.last_logon)}` : "never signed in", u.password_last_set ? `password set ${ago(u.password_last_set)}` : null].filter(Boolean).join(" · "))),
        h("span", { class: "row-btns" },
          h("button", { class: "linkish", onclick: act("set_password") }, "password"),
          h("button", { class: "linkish", onclick: act("rename") }, "rename"),
          h("button", { class: "linkish", onclick: act(u.enabled ? "disable" : "enable") }, u.enabled ? "disable" : "enable"),
          h("button", { class: "linkish", onclick: act(u.admin ? "remove_admin" : "add_admin") }, u.admin ? "not admin" : "make admin"),
          kind === "builtin" ? null : h("button", { class: "linkish danger", onclick: act("delete") }, "delete"))),
      acc.form?.fixedUser && acc.form.user === u.name ? form(acc.form) : null,
    ];
  };
  const people = acc.list.filter((u) => !kindOf(u));
  const defaults = acc.list.filter(kindOf);
  return [
    head,
    acc.form && !acc.form.fixedUser ? form(acc.form) : null,
    h("div", { class: "rows" },
      h("div", { class: "rows-h" }, `People and programs (${people.length})`),
      people.length ? people.map(row) : h("div", { class: "sub pad" }, "Only Windows' own accounts on this PC."),
      h("div", { class: "rows-h" }, `Windows defaults (${defaults.length})`),
      defaults.map(row)),
  ];
}

function historySeg(a) {
  const js = jobsSorted().filter((j) => j.targets[a.id]).slice(0, 80);
  if (!js.length) return h("div", { class: "empty" }, "Nothing done on this computer yet.");
  return h("div", { class: "rows" }, js.map((j) => {
    const t = j.targets[a.id];
    return h("button", { class: "row-item click", onclick: () => showJob(j.id) },
      h("div", { class: "grow ell" }, h("b", {}, j.title), h("span", { class: "sub" }, `  ${ago(j.created_at)}${j.by ? ` · ${j.by}` : ""}${t.message ? ` · ${t.message}` : ""}`)),
      statePill(t.state));
  }));
}

function emgText(e) {
  if (!S.master?.emanagement_url) return "no e-Management URL on the master";
  if (!e) return "checked when the PC connects";
  return {
    ok: "on — settings match the master",
    fixed: `was missing — set by the master ${ago(e.at)}`,
    pending: "being applied — the agent is restarting",
    error: `couldn't set it: ${e.detail}`,
    unsupported: e.detail,
  }[e.state] ?? e.state;
}
function systemCard(a, c) {
  const t = c.detail?.telemetry;
  const kv = (k, v) => (v ? [h("span", {}, k), h("b", {}, v)] : null);
  const gpus = (t?.gpus ?? []).filter((g) => g.kind !== "virtual").map((g) => `${g.name}${g.vram_mb >= 256 ? ` · ${g.vram_mb >= 1024 ? `${Math.round(g.vram_mb / 1024)} GB` : `${g.vram_mb} MB`}` : ""}${g.kind === "integrated" ? " (integrated)" : ""}`);
  return h("section", { class: "card" },
    h("div", { class: "card-h" }, h("h3", {}, "System")),
    h("div", { class: "kv" },
      kv("Windows", a.os),
      kv("CPU", t ? `${t.cpu_name} · ${t.cpu_cores} cores` : null),
      kv("Memory", t ? `${Math.round(t.mem_total_mb / 1024)} GB` : null),
      kv(gpus.length > 1 ? "Graphics" : "GPU", gpus.join("; ")),
      kv("NPU", t?.npus?.join("; ")),
      kv("Disks", t?.disks?.map((x) => `${x.mount} ${Math.round(x.total_gb - x.available_gb)}/${Math.round(x.total_gb)} GB`).join(", ")),
      kv("IP", a.ip),
      kv("MAC", c.detail?.macs?.join(", ")),
      kv("MoldSign", emgText(a.emanagement)),
      kv("First seen", a.first_seen ? new Date(a.first_seen).toLocaleDateString() : null)));
}
function checklistCard(a, c) {
  const ck = a.clean;
  const cmp = c.met?.compare;
  const row = (label, b, x, unit) => h("tr", {}, h("td", {}, label), h("td", {}, b == null ? "—" : `${b}${unit}`), h("td", {}, x == null ? "—" : `${x}${unit}`), h("td", {}, delta(b, x, unit) ?? ""));
  return h("section", { class: "card" },
    h("div", { class: "card-h" },
      h("h3", {}, "Clean checklist"),
      ck ? h("span", { class: `ck-count${ck.ok ? " ok" : ""}` }, `${ck.done}/${ck.total}`) : null,
      h("span", { class: "spacer" }),
      ck && !ck.ok ? btn("Run missing", () => runMissing([a.id]), { cls: "small primary", ic: "play" }) : null),
    ck
      ? h("ul", { class: "ck-list" }, ck.items.map((it) =>
          h("li", { class: it.ok ? "ok" : "", title: it.detail }, h("span", { class: "ck-mark" }, icon(it.ok ? "check" : "x", 12)), h("span", { class: "ell" }, it.label, h("span", { class: "sub" }, ` — ${it.detail}${it.at ? ` · ${ago(it.at)}` : ""}`)))))
      : h("div", { class: "sub" }, "Checklist not available."),
    h("div", { class: "ck-foot" },
      a.cleaned
        ? [h("span", { class: "sub grow" }, `Cleaned ${new Date(a.cleaned.at).toLocaleDateString()} by ${a.cleaned.by || "—"}${a.cleaned.note ? ` — ${a.cleaned.note}` : ""}`),
           armBtn({ label: "Clear mark", confirm: "Clear the mark?", cls: "small ghost", run: () => setCleaned([a.id], false) })]
        : [h("span", { class: "sub grow" }, "Marked cleaned by itself when every item passes."), btn("Mark cleaned now", () => setCleaned([a.id], true), { cls: "small", ic: "sparkles" })]),
    cmp && (cmp.before || cmp.after)
      ? h("table", { class: "cmp" },
          h("thead", {}, h("tr", {}, h("th", {}), h("th", {}, "7 days before"), h("th", {}, "since"), h("th", {}))),
          h("tbody", {},
            row("CPU avg", cmp.before?.cpu, cmp.after?.cpu, "%"),
            row("Memory avg", cmp.before?.mem, cmp.after?.mem, "%"),
            cmp.snap_before || cmp.snap_after ? row("Boot", cmp.snap_before?.boot_ms != null ? Math.round(cmp.snap_before.boot_ms / 1000) : null, cmp.snap_after?.boot_ms != null ? Math.round(cmp.snap_after.boot_ms / 1000) : null, " s") : null))
      : null);
}
function notesCard(a, c) {
  const saveTags = (tags) => {
    const list = [...new Set(tags)];
    return api("PATCH", `/api/agents/${a.id}`, { tags: list })
      .then(() => {
        const cur = S.agents.get(a.id);
        if (cur) cur.tags = list;
        paintCenter(true);
        paintList(true);
        $(".tag-input")?.focus();
      })
      .catch(fail);
  };
  const notes = h("textarea", { class: "notes-input", rows: 3, placeholder: "Where it is, who uses it, warranty, quirks…", value: c.notes ?? a.notes ?? "", oninput: (e) => (c.notes = e.target.value) });
  return h("section", { class: "card" },
    h("div", { class: "card-h" }, h("h3", {}, "Tags & notes")),
    h("div", { class: "tag-edit" },
      (a.tags ?? []).map((t) => h("span", { class: "tag removable" }, t, h("button", { title: `Remove ${t}`, onclick: () => saveTags(a.tags.filter((x) => x !== t)) }, icon("x", 11)))),
      h("input", { type: "text", class: "tag-input sm", placeholder: "add tag + Enter", onkeydown: (e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        const add = e.target.value.split(",").map((x) => x.trim()).filter(Boolean);
        if (add.length) saveTags([...(a.tags ?? []), ...add]);
      } })),
    notes,
    h("div", { class: "row end" }, btn("Save notes", () => api("PATCH", `/api/agents/${a.id}`, { notes: notes.value }).then(() => { const cur = S.agents.get(a.id); if (cur) cur.notes = notes.value; c.notes = null; toast("Notes saved"); }).catch(fail), { cls: "small" })));
}

// ================================================================ actions ==
// Everything you can do, for whatever is picked in the list (one PC, several,
// or the whole fleet), on the page: pick an action, its form opens right here.

/** Who the actions go to: the pick, or all (online) computers. */
function target() {
  if (S.page === "computers" && S.sel.size) {
    const ids = [...S.sel].filter((id) => S.agents.has(id));
    const single = ids.length === 1 ? S.agents.get(ids[0]) : null;
    return { ids, param: ids, single, label: single ? single.hostname : `${ids.length} picked computers` };
  }
  const all = [...S.agents.values()];
  const ids = (S.scope === "online" ? all.filter((a) => a.online) : all).map((a) => a.id);
  return { ids, param: S.scope, single: null, fleet: true, label: S.scope === "online" ? "all online computers" : "all computers" };
}
const offlineIn = (tg) => tg.ids.filter((id) => !S.agents.get(id)?.online).length;
const taskById = (id) => S.tasks.find((t) => t.id === id);
const targetText = (tg) => (tg.single ? tg.single.hostname : plural(tg.ids.length, "computer"));

async function createJob(body) {
  try {
    const { job } = await api("POST", "/api/jobs", body);
    S.jobs.set(job.id, job);
    JOBS = null;
    S.flash = job.id;
    S.showLog = false;
    setTimeout(() => {
      if (S.flash === job.id) {
        S.flash = null;
        paintActivity();
      }
    }, 2500);
    dirty();
    return job;
  } catch (e) {
    fail(e);
    return null;
  }
}
function runTask(tg, t, options = {}) {
  if (!t) return;
  if (!tg.ids.length) return toast("No computers to run it on", true);
  return createJob({ kind: "task", targets: tg.param, wait_offline: S.waitOffline && !POWER.has(t.id), payload: { task: t.id, options } });
}
async function setCleaned(ids, cleaned, note = "") {
  try {
    await api("POST", "/api/cleaned", { targets: ids, cleaned, note });
    toast(cleaned ? `Marked ${ids.length === 1 ? S.agents.get(ids[0])?.hostname : plural(ids.length, "computer")} as cleaned` : "Cleaned mark removed");
  } catch (e) {
    fail(e);
  }
}

const TOOLS = [
  ["tasks", "wrench", "Tasks"],
  ["install", "download", "Install"],
  ["script", "terminal", "Script"],
  ["power", "power", "Power"],
  ["message", "message", "Message"],
  ["accounts", "users", "Accounts"],
  ["rename", "edit", "Rename"],
  ["agent", "settings", "Agent"],
];
let ACT_KEY = "";
function actionsKey() {
  const tg = target();
  const per = tg.ids.map((id) => {
    const a = S.agents.get(id);
    return a ? `${a.online ? 1 : 0}${a.outdated ? 1 : 0}${a.cleaned?.at ?? ""}${a.clean?.done ?? ""}${Object.values(a.task_runs ?? {}).map((r) => r.state + r.at).join()}` : "";
  }).join("|");
  const js = jobsSorted().slice(0, 40).map((j) => j.id + Object.entries(j.counts).join()).join(",");
  return [S.tool, S.scope, S.waitOffline, [...S.sel].join(), tg.ids.length, per, js, S.installers.length, S.scripts.map((s) => s.id + s.updated_at).join()].join("#");
}
function paintActions(force = false) {
  const el = $("#actions");
  if (!el) return;
  const key = actionsKey();
  if (!force && key === ACT_KEY) return;
  const run = () => {
    ACT_KEY = actionsKey();
    put(el, actionsView());
  };
  force ? run() : paint(el, run);
}
function actionsView() {
  const tg = target();
  const off = offlineIn(tg);
  const all = S.agents.size;
  const online = [...S.agents.values()].filter((a) => a.online).length;
  const body = {
    tasks: toolTasks, install: toolInstall, script: toolScript, power: toolPower, message: toolMessage, accounts: toolAccounts, rename: toolRename, agent: toolAgent,
  }[S.tool] ?? toolTasks;
  return [
    h("div", { class: "act-target" },
      h("span", { class: "act-l" }, "Act on"),
      tg.fleet
        ? h("div", { class: "seg small" },
            h("button", { class: S.scope === "online" ? "active" : "", onclick: () => { S.scope = "online"; paintActions(true); } }, `All online (${online})`),
            h("button", { class: S.scope === "all" ? "active" : "", onclick: () => { S.scope = "all"; paintActions(true); } }, `All (${all})`))
        : h("span", { class: "act-who" }, h("b", {}, tg.label), h("button", { class: "icon-btn", title: "Clear the pick — act on all computers", onclick: selectNone }, icon("x", 14))),
      off && (tg.fleet ? S.scope === "all" : true)
        ? h("label", { class: "check inline wait", title: "Offline PCs run it when they connect (restart/shut down never wait)" },
            h("input", { type: "checkbox", checked: S.waitOffline, onchange: (e) => { S.waitOffline = e.target.checked; paintActions(true); } }),
            `${off} offline: run when they connect`)
        : null),
    h("div", { class: "tools" }, TOOLS.map(([id, ic, label]) => h("button", { class: `tool${S.tool === id ? " active" : ""}`, onclick: () => { S.tool = id; paintActions(true); } }, icon(ic, 16), h("span", {}, label)))),
    h("div", { class: "tool-body", "data-scroll": `tool-${S.tool}` }, body(tg)),
  ];
}

// ---- tasks: run one now, or tick several to run in order ----
const TQ = { steps: [], name: "", stopOnFail: false, open: null, opts: {} };
let stepSeq = 0;
const PRESETS = [
  { id: "setup", label: "New PC setup", help: "Everything the clean checklist needs plus a snapshot and the debloat script.", steps: ["task:perf_snapshot", "task:repair_updates", "task:check_updates", "task:install_updates", "task:security_baseline", "task:security_status", "task:adblock", "script:debloat", "task:cleanup", "task:accounts_list"] },
  { id: "clean", label: "Clean-up", help: "Snapshot, debloat, temp files, disk health, accounts read.", steps: ["task:perf_snapshot", "script:debloat", "task:cleanup", "task:disk_health", "task:accounts_list"] },
  { id: "secure", label: "Secure", help: "Security baseline, adblocker, Defender update + scan, security check.", steps: ["task:security_baseline", "task:adblock", "task:defender_scan", "task:security_status"] },
  { id: "health", label: "Health check", help: "Changes nothing: security, updates waiting, disk health, performance, internet speed.", steps: ["task:security_status", "task:check_updates", "task:disk_health", "task:perf_snapshot", "task:speed_test"] },
  { id: "updates", label: "Fix updates", help: "Repair Windows Update, then install everything waiting.", steps: ["task:repair_updates", "task:install_updates"] },
];
function makeStep(key) {
  const [type, ref] = key.split(":");
  if (type === "task") {
    const t = taskById(ref);
    if (!t) return null;
    return { key, uid: ++stepSeq, type: "task", task: t.id, label: t.label, options: t.options ? { ...t.options } : null, choices: t.choices };
  }
  if (type === "script") {
    const s = ref === "debloat" ? S.scripts.find((x) => /debloat/i.test(x.name)) : S.scripts.find((x) => x.id === ref);
    if (!s) return null;
    return { key: `script:${s.id}`, uid: ++stepSeq, type: "saved_script", script_id: s.id, label: `Script: ${s.name}` };
  }
  if (type === "mark") return { key, uid: ++stepSeq, type: "mark_cleaned", label: "Mark as cleaned", note: "" };
  return null;
}
function addStep(key) {
  const s = makeStep(key);
  if (!s || TQ.steps.some((x) => x.key === s.key)) return;
  const tail = (x) => (x.type === "task" && POWER.has(x.task) ? 2 : x.type === "mark_cleaned" ? 1 : 0);
  TQ.steps.push(s);
  TQ.steps.sort((a, b) => tail(a) - tail(b));
}
function toggleStep(key) {
  if (TQ.steps.some((x) => x.key === key)) TQ.steps = TQ.steps.filter((x) => x.key !== key);
  else addStep(key);
}
const CLEAN_ORDER = ["repair_updates", "check_updates", "install_updates", "security_baseline", "security_status", "adblock", "cleanup", "accounts_list"];
function missingSteps(ids) {
  const need = new Set();
  for (const id of ids) for (const it of S.agents.get(id)?.clean?.items ?? []) if (!it.ok) need.add(it.id === "accounts" ? "accounts_list" : it.id);
  return CLEAN_ORDER.filter((t) => need.has(t));
}
/** Put exactly what the checklist still needs on these PCs into the run list. */
function runMissing(ids) {
  const need = missingSteps(ids);
  if (!need.length) return toast("Nothing missing: every check already passed");
  TQ.steps = [];
  need.forEach((t) => addStep(`task:${t}`));
  TQ.name = "Finish the clean checklist";
  S.tool = "tasks";
  paintActions(true);
}
function taskTally(ids, t) {
  let ok = 0, bad = 0, run = 0;
  for (const id of ids) {
    const s = runState(id, t.label, t.fail_meaning);
    if (s.cls === "done") ok++;
    else if (s.cls === "running") run++;
    else if (s.cls === "bad" || s.cls === "warn") bad++;
  }
  return { ok, bad, run };
}
function optionsForm(o, t) {
  if (t.choices?.asr) {
    return h("div", { class: "opts" },
      h("label", { class: "field" }, "Attack surface reduction rules"),
      h("select", { class: "sm", onchange: (e) => (o.asr = e.target.value) }, Object.entries(t.choices.asr).map(([k, v]) => h("option", { value: k, selected: (o.asr ?? t.options.asr) === k }, v))),
      h("label", { class: "check" }, h("input", { type: "checkbox", checked: !!(o.controlled_folders ?? t.options.controlled_folders), onchange: (e) => (o.controlled_folders = e.target.checked) }),
        h("span", {}, "Controlled folder access", h("small", {}, "Ransomware protection; can block programs from saving into Documents until allowed — try one PC first."))));
  }
  if (t.options && "delay_min" in t.options) {
    return h("div", { class: "opts two" },
      h("div", {}, h("label", { class: "field" }, "Warning (min)"), h("input", { type: "text", class: "sm", value: String(o.delay_min ?? t.options.delay_min), oninput: (e) => (o.delay_min = Number(e.target.value) || 0) })),
      h("div", {}, h("label", { class: "field" }, "Message to the user"), h("input", { type: "text", class: "sm", value: o.message ?? t.options.message ?? "", oninput: (e) => (o.message = e.target.value) })));
  }
  return null;
}
function toolTasks(tg) {
  const groups = [...new Set(S.tasks.filter((t) => t.group !== "Power").map((t) => t.group))];
  const has = (k) => TQ.steps.some((x) => x.key === k);
  const missing = missingSteps(tg.ids);
  const status = (t) => {
    if (!tg.ids.length) return null;
    if (tg.single) {
      const s = runState(tg.single.id, t.label, t.fail_meaning);
      return h("span", { class: `tr-st ${s.cls}`, title: s.r?.message ?? "" }, s.text, s.r?.message && s.cls !== "done" ? ` — ${s.r.message}` : "");
    }
    const c = taskTally(tg.ids, t);
    if (!c.ok && !c.bad && !c.run) return h("span", { class: "tr-st" }, "never run");
    return h("span", { class: "tr-st" }, c.ok ? h("span", { class: "done" }, `✓ ${c.ok}`) : null, c.bad ? h("span", { class: "bad" }, ` ✗ ${c.bad}`) : null, c.run ? h("span", { class: "running" }, ` ⟳ ${c.run}`) : null, h("span", { class: "sub" }, ` of ${tg.ids.length}`));
  };
  const row = (t) => {
    const key = `task:${t.id}`;
    const running = tg.single && runState(tg.single.id, t.label).cls === "running";
    const offlineSingle = tg.single && !tg.single.online && !S.waitOffline;
    return [
      h("div", { class: `trow${has(key) ? " on" : ""}`, title: t.help },
        h("input", { type: "checkbox", checked: has(key), title: "Add to the run list (runs in order)", onchange: () => { toggleStep(key); paintActions(true); } }),
        h("div", { class: "tr-main" }, h("span", { class: "tr-label" }, t.label), status(t)),
        h("button", {
          class: `icon-btn run${t.options ? "" : " go"}`,
          title: running ? "Running" : offlineSingle ? "The PC is offline" : t.options ? "Options, then run" : `Run now on ${targetText(tg)}`,
          disabled: running || offlineSingle || !tg.ids.length,
          onclick: () => {
            if (t.options) {
              TQ.open = TQ.open === t.id ? null : t.id;
              return paintActions(true);
            }
            runTask(tg, t);
          },
        }, icon(running ? "clock" : t.options ? "chevronDown" : "play", 14))),
      TQ.open === t.id
        ? h("div", { class: "trow-form" }, optionsForm((TQ.opts[t.id] ??= {}), t),
            h("div", { class: "row" }, btn(`Run on ${targetText(tg)}`, () => { runTask(tg, t, cleanOpts(t, TQ.opts[t.id])); TQ.open = null; paintActions(true); }, { cls: "primary small", ic: "play" }), btn("Cancel", () => { TQ.open = null; paintActions(true); }, { cls: "ghost small" })))
        : null,
    ];
  };
  return [
    h("div", { class: "presets" },
      PRESETS.map((p) => h("button", { class: "chip", title: p.help, onclick: () => { TQ.steps = []; p.steps.forEach(addStep); TQ.name = p.label; paintActions(true); } }, p.label)),
      missing.length ? h("button", { class: "chip accent", title: missing.map((m) => taskById(m)?.label).join(", "), onclick: () => runMissing(tg.ids) }, `Finish checklist (${missing.length})`) : null),
    TQ.steps.length ? sequenceBox(tg) : h("p", { class: "hint" }, icon("play", 12), " runs a task now on ", h("b", {}, targetText(tg)), ". Tick several to run them one after another."),
    groups.map((g) => h("div", { class: "tgroup" }, h("div", { class: "tg-title" }, g), S.tasks.filter((t) => t.group === g).map(row))),
    h("div", { class: "tgroup" },
      h("div", { class: "tg-title" }, "Saved scripts & marks"),
      S.scripts.map((s) => h("div", { class: `trow${has(`script:${s.id}`) ? " on" : ""}`, title: s.description || "" },
        h("input", { type: "checkbox", checked: has(`script:${s.id}`), onchange: () => { toggleStep(`script:${s.id}`); paintActions(true); } }),
        h("div", { class: "tr-main" }, h("span", { class: "tr-label" }, s.name)),
        h("button", { class: "icon-btn run go", title: `Run now on ${targetText(tg)}`, disabled: !tg.ids.length, onclick: () => createJob({ kind: "saved_script", targets: tg.param, wait_offline: S.waitOffline, payload: { script_id: s.id } }) }, icon("play", 14)))),
      h("div", { class: `trow${has("mark") ? " on" : ""}`, title: "Sets the cleaned date when the steps before it succeeded" },
        h("input", { type: "checkbox", checked: has("mark"), onchange: () => { toggleStep("mark"); paintActions(true); } }),
        h("div", { class: "tr-main" }, h("span", { class: "tr-label" }, "Mark as cleaned (after the steps above)")))),
  ];
}
function cleanOpts(t, o = {}) {
  if (t.choices?.asr) return { asr: o.asr ?? t.options.asr, controlled_folders: !!(o.controlled_folders ?? t.options.controlled_folders) };
  if (t.options && "delay_min" in t.options) return { delay_min: Number(o.delay_min ?? t.options.delay_min) || 0, message: o.message ?? t.options.message ?? "" };
  return {};
}
function sequenceBox(tg) {
  const move = (i, d) => {
    const j = i + d;
    if (j < 0 || j >= TQ.steps.length) return;
    [TQ.steps[i], TQ.steps[j]] = [TQ.steps[j], TQ.steps[i]];
    paintActions(true);
  };
  const powerBad = (() => {
    const i = TQ.steps.findIndex((s) => s.type === "task" && POWER.has(s.task));
    return i >= 0 && i !== TQ.steps.length - 1;
  })();
  const restart = TQ.steps.find((s) => s.task === "restart");
  const n = tg.ids.length;
  const go = async () => {
    const steps = TQ.steps.map((s) =>
      s.type === "task" ? { type: "task", task: s.task, options: s.options ? cleanOpts(taskById(s.task), s.options) : {} } : s.type === "saved_script" ? { type: "saved_script", script_id: s.script_id } : { type: "mark_cleaned", note: s.note });
    const job = await createJob({ kind: "batch", targets: tg.param, wait_offline: S.waitOffline, payload: { name: TQ.name, steps, stop_on_fail: TQ.stopOnFail } });
    if (job) {
      TQ.steps = [];
      TQ.name = "";
      paintActions(true);
    }
  };
  return h("div", { class: "seq" },
    h("div", { class: "seq-h" }, h("b", {}, `Run in order · ${plural(TQ.steps.length, "step")}`), h("span", { class: "spacer" }), h("button", { class: "linkish", onclick: () => { TQ.steps = []; paintActions(true); } }, "clear")),
    h("ol", {}, TQ.steps.map((s, i) =>
      h("li", {},
        h("div", { class: "seq-row" },
          h("span", { class: "seq-n" }, i + 1),
          h("span", { class: "grow ell" }, s.label),
          iconBtn("chevronUp", "Earlier", () => move(i, -1), i === 0),
          iconBtn("chevronDown", "Later", () => move(i, 1), i === TQ.steps.length - 1),
          iconBtn("x", "Remove", () => { TQ.steps.splice(i, 1); paintActions(true); })),
        s.type === "mark_cleaned" ? h("input", { type: "text", class: "sm", placeholder: "Note (optional)", value: s.note, oninput: (e) => (s.note = e.target.value) }) : s.options ? optionsForm(s.options, taskById(s.task)) : null))),
    powerBad ? h("div", { class: "note" }, "Restart / shut down must be the last step.") : null,
    h("input", { type: "text", class: "sm", value: TQ.name, placeholder: "Name in Activity (optional)", oninput: (e) => (TQ.name = e.target.value) }),
    h("div", { class: "row wrap" },
      h("label", { class: "check inline" }, h("input", { type: "checkbox", checked: TQ.stopOnFail, onchange: (e) => (TQ.stopOnFail = e.target.checked) }), "Stop at the first failure"),
      h("label", { class: "check inline" }, h("input", { type: "checkbox", checked: !!restart, onchange: (e) => { e.target.checked ? addStep("task:restart") : (TQ.steps = TQ.steps.filter((s) => s.task !== "restart")); paintActions(true); } }), "Restart at the end")),
    n > 1
      ? armBtn({ label: `Run on ${targetText(tg)}`, confirm: `Click again: ${TQ.steps.length} steps on ${n} PCs`, cls: "primary block", ic: "play", disabled: !n || powerBad, run: go })
      : btn(`Run on ${targetText(tg)}`, go, { cls: "primary block", ic: "play", disabled: !n || powerBad }));
}

// ---- install software ----
const IN = { installer: null, args: "", isMsi: false, kind: "custom", skip: false, skipName: "", upload: null, showLib: false };
function pickInstaller(item) {
  IN.installer = item;
  IN.args = item.args;
  IN.isMsi = item.is_msi;
  IN.kind = item.kind;
  IN.skipName = "";
  IN.showLib = false;
}
function uploadInstaller(file) {
  if (!/\.(exe|msi)$/i.test(file.name)) return fail(new Error("Choose an .exe or .msi file"));
  IN.upload = { name: file.name, pct: 0 };
  paintActions(true);
  const xhr = new XMLHttpRequest();
  xhr.open("PUT", `/api/installers?name=${encodeURIComponent(file.name)}`);
  xhr.setRequestHeader("X-FleetView", "1");
  xhr.upload.onprogress = (e) => {
    if (!e.lengthComputable) return;
    IN.upload.pct = e.loaded / e.total;
    const bar = $("#up-bar");
    const txt = $("#up-txt");
    if (bar) bar.style.width = `${Math.round(IN.upload.pct * 100)}%`;
    if (txt) txt.textContent = `uploading… ${Math.round(IN.upload.pct * 100)}%`;
  };
  xhr.onload = () => {
    IN.upload = null;
    let data = {};
    try {
      data = JSON.parse(xhr.responseText);
    } catch {}
    if (xhr.status !== 200) {
      fail(new Error(data.error ?? `upload failed (${xhr.status})`));
      return paintActions(true);
    }
    if (!S.installers.some((i) => i.id === data.item.id)) S.installers.unshift(data.item);
    pickInstaller(data.item);
    if (data.duplicate) toast("Same file as before — using the saved one");
    paintActions(true);
  };
  xhr.onerror = () => {
    IN.upload = null;
    fail(new Error("upload failed — connection lost"));
    paintActions(true);
  };
  xhr.send(file);
}
function toolInstall(tg) {
  if (IN.installer && !S.installers.some((i) => i.id === IN.installer.id)) IN.installer = null;
  let top;
  if (IN.upload) {
    top = h("div", { class: "chosen" }, h("b", {}, IN.upload.name), h("div", { class: "sub", id: "up-txt" }, `uploading… ${Math.round(IN.upload.pct * 100)}%`), h("div", { class: "progress" }, h("i", { id: "up-bar", style: { width: `${Math.round(IN.upload.pct * 100)}%` } })));
  } else if (IN.installer && !IN.showLib) {
    const i = IN.installer;
    const presetSel = h("select", { class: "sm", onchange: (e) => { IN.kind = e.target.value; const p = S.presets[IN.kind]; if (IN.kind !== "custom") IN.args = p.args; IN.isMsi = p.isMsi; paintActions(true); } },
      Object.entries(S.presets).map(([k, p]) => h("option", { value: k, selected: k === IN.kind }, p.label)));
    top = h("div", { class: "chosen" },
      h("div", { class: "row" }, h("div", { class: "grow ell" }, h("b", {}, i.file_name), h("div", { class: "sub" }, `${fmtSize(i.size)} · detected: ${i.kind_label}`)), h("button", { class: "linkish", onclick: () => { IN.showLib = true; paintActions(true); } }, "change")),
      h("div", { class: "opts two" },
        h("div", {}, h("label", { class: "field" }, "Installer type"), presetSel),
        h("div", {}, h("label", { class: "field" }, "Silent switches"), h("input", { type: "text", class: "sm mono", value: IN.args, placeholder: "/S", oninput: (e) => { IN.args = e.target.value; if (IN.kind !== "custom" && IN.args !== S.presets[IN.kind]?.args) { IN.kind = "custom"; presetSel.value = "custom"; } } }))),
      h("div", { class: "sub" }, "Runs as SYSTEM, no window: ", h("code", {}, IN.isMsi ? `msiexec /i "${i.file_name}" ${IN.args}` : `"${i.file_name}" ${IN.args}`)),
      S.warnings[IN.kind] ? h("div", { class: "note" }, S.warnings[IN.kind]) : null);
  } else {
    const input = h("input", { type: "file", accept: ".exe,.msi", class: "hidden", onchange: (e) => e.target.files[0] && uploadInstaller(e.target.files[0]) });
    const drop = h("div", {
      class: "drop",
      onclick: () => input.click(),
      ondragover: (e) => { e.preventDefault(); drop.classList.add("over"); },
      ondragleave: () => drop.classList.remove("over"),
      ondrop: (e) => { e.preventDefault(); drop.classList.remove("over"); const f = e.dataTransfer.files[0]; if (f) uploadInstaller(f); },
    }, icon("download", 18), h("b", {}, "Drop an .exe or .msi"), h("span", { class: "sub" }, "or click — silent switches are detected"), input);
    top = [
      drop,
      S.installers.length ? h("div", { class: "lib" }, h("div", { class: "tg-title" }, "Uploaded before"), S.installers.slice(0, 12).map((i) =>
        h("button", { class: "lib-item", onclick: () => { pickInstaller(i); paintActions(true); } }, h("span", { class: "grow ell" }, i.file_name), h("span", { class: "sub" }, `${i.kind_label} · ${fmtSize(i.size)}`)))) : null,
      IN.installer ? h("button", { class: "linkish", onclick: () => { IN.showLib = false; paintActions(true); } }, `back to ${IN.installer.file_name}`) : null,
    ];
  }
  const skipInput = h("input", { type: "text", class: `sm${IN.skip ? "" : " hidden"}`, placeholder: "name as in Apps & features, e.g. MoldSign", value: IN.skipName, oninput: (e) => (IN.skipName = e.target.value) });
  const n = tg.ids.length;
  return [
    top,
    h("label", { class: "check" }, h("input", { type: "checkbox", checked: IN.skip, onchange: (e) => { IN.skip = e.target.checked; skipInput.classList.toggle("hidden", !IN.skip); if (IN.skip) skipInput.focus(); } }),
      h("span", {}, "Skip computers that already have it", h("small", {}, "Off = always install (to upgrade or repair)."))),
    skipInput,
    btn(n ? `Install on ${targetText(tg)}` : "No computers", async () => {
      const job = await createJob({ kind: "install", targets: tg.param, wait_offline: S.waitOffline, payload: { installer_id: IN.installer.id, args: IN.args, is_msi: IN.isMsi, skip_if: IN.skip ? IN.skipName : "" } });
      if (job) toast(`Installing ${IN.installer.file_name}`);
    }, { cls: "primary block", ic: "download", disabled: !IN.installer || !n || !!IN.upload || IN.showLib }),
  ];
}

// ---- scripts: saved or one-off PowerShell ----
const SC = { mode: "saved", id: null, code: "", show: false };
function toolScript(tg) {
  const list = [...S.scripts].sort((a, b) => a.name.localeCompare(b.name));
  if (SC.id && !list.some((s) => s.id === SC.id)) SC.id = null;
  const s = list.find((x) => x.id === SC.id);
  const n = tg.ids.length;
  const run = async () => {
    const job = SC.mode === "saved"
      ? await createJob({ kind: "saved_script", targets: tg.param, wait_offline: S.waitOffline, payload: { script_id: s.id } })
      : await createJob({ kind: "script", targets: tg.param, wait_offline: S.waitOffline, payload: { script: SC.code } });
    if (job && SC.mode === "custom") SC.code = "";
  };
  const ready = n && (SC.mode === "saved" ? !!s : SC.code.trim());
  const label = n ? `Run on ${targetText(tg)}` : "No computers";
  return [
    h("div", { class: "seg small block" },
      h("button", { class: SC.mode === "saved" ? "active" : "", onclick: () => { SC.mode = "saved"; paintActions(true); } }, "Saved script"),
      h("button", { class: SC.mode === "custom" ? "active" : "", onclick: () => { SC.mode = "custom"; paintActions(true); } }, "PowerShell command")),
    SC.mode === "saved"
      ? [
          list.length
            ? h("div", { class: "lib" }, list.map((x) => h("button", { class: `lib-item${x.id === SC.id ? " active" : ""}`, onclick: () => { SC.id = x.id; SC.show = false; paintActions(true); } }, h("span", { class: "grow ell" }, x.name), x.auto_new ? h("span", { class: "pill blue" }, "new PCs") : null)))
            : h("div", { class: "empty" }, "No saved scripts yet."),
          s ? h("div", { class: "sub" }, s.description || "No description.", " ", h("button", { class: "linkish", onclick: () => { SC.show = !SC.show; paintActions(true); } }, SC.show ? "hide code" : "show code")) : null,
          s && SC.show ? h("pre", { class: "out" }, s.script) : null,
          h("button", { class: "linkish", onclick: () => go("scripts") }, "manage saved scripts…"),
        ]
      : [
          h("textarea", { class: "mono code", rows: 7, spellcheck: "false", placeholder: "Get-Service | Where-Object Status -eq Running", value: SC.code, oninput: (e) => { SC.code = e.target.value; const b = $("#sc-run"); if (b) b.disabled = !(n && SC.code.trim()); } }),
          h("div", { class: "sub" }, "Runs as SYSTEM with no window. The output appears in Activity."),
        ],
    n > 1
      ? armBtn({ label, confirm: `Click again: run on ${n} PCs`, cls: "primary block", ic: "play", disabled: !ready, run })
      : h("button", { class: "btn primary block", id: "sc-run", disabled: !ready, onclick: run }, icon("play", 14), label),
  ];
}

// ---- power ----
const PW = { task: "restart", delay: null, message: null };
function toolPower(tg) {
  const t = taskById(PW.task) ?? taskById("restart");
  if (!t) return h("div", { class: "empty" }, "Not available.");
  const delay = PW.delay ?? t.options?.delay_min ?? 5;
  const n = tg.ids.length;
  return [
    h("div", { class: "seg small block" },
      ["restart", "shutdown"].map((id) => h("button", { class: PW.task === id ? "active" : "", onclick: () => { PW.task = id; paintActions(true); } }, id === "restart" ? "Restart" : "Shut down"))),
    h("div", { class: "opts two" },
      h("div", {}, h("label", { class: "field" }, "Warning (min)"), h("input", { type: "text", class: "sm", value: String(delay), oninput: (e) => (PW.delay = e.target.value) })),
      h("div", {}, h("label", { class: "field" }, "Message to the user"), h("input", { type: "text", class: "sm", value: PW.message ?? t.options?.message ?? "", oninput: (e) => (PW.message = e.target.value) }))),
    h("div", { class: "sub" }, "The signed-in user sees a warning with a countdown. Offline computers are skipped."),
    armBtn({
      label: `${t.label} ${targetText(tg)}`,
      confirm: `Click again: ${PW.task === "restart" ? "restart" : "shut down"} ${n} PC${n === 1 ? "" : "s"} in ${Number(delay) || 0} min`,
      cls: "primary danger-fill block",
      ic: "power",
      disabled: !n,
      run: () => createJob({ kind: "task", targets: tg.param, wait_offline: false, payload: { task: t.id, options: { delay_min: Number(delay) || 0, message: PW.message ?? t.options?.message ?? "" } } }),
    }),
    btn("Cancel a countdown", () => runTask(tg, taskById("cancel_power")), { cls: "block", disabled: !n }),
  ];
}

// ---- message ----
const MS = { title: "IT", body: "" };
function toolMessage(tg) {
  const n = tg.ids.length;
  return [
    h("label", { class: "field" }, "Title"),
    h("input", { type: "text", class: "sm", value: MS.title, oninput: (e) => (MS.title = e.target.value) }),
    h("label", { class: "field" }, "Message"),
    h("textarea", { rows: 5, value: MS.body, placeholder: "The PC will restart at 18:00 for updates.", oninput: (e) => { MS.body = e.target.value; const b = $("#ms-send"); if (b) b.disabled = !(n && MS.body.trim()); } }),
    h("button", { class: "btn primary block", id: "ms-send", disabled: !(n && MS.body.trim()), onclick: async () => { if (await createJob({ kind: "message", targets: tg.param, payload: { title: MS.title, body: MS.body } })) { MS.body = ""; paintActions(true); } } }, icon("message", 14), `Send to ${targetText(tg)}`),
  ];
}

// ---- local accounts (same account name on many PCs) ----
function newAccountState(action = "set_password", user = "") {
  return { action, user, newName: "", fullName: "", password: "", password2: "", admin: false, mustChange: false, fixedUser: !!user };
}
function accountForm(st, onChange) {
  const A = S.accountActions;
  const needsPw = A[st.action]?.needsPassword;
  const field = (label, input) => h("div", {}, h("label", { class: "field" }, label), input);
  return h("div", { class: "acc-form" },
    st.fixedUser
      ? h("b", {}, `${A[st.action]?.label ?? st.action}: ${st.user}`)
      : h("div", { class: "opts two" },
          field("Action", h("select", { class: "sm", onchange: (e) => { st.action = e.target.value; onChange(); } }, Object.entries(A).map(([k, v]) => h("option", { value: k, selected: k === st.action }, v.label)))),
          field("User name", h("input", { type: "text", class: "sm", value: st.user, placeholder: "e.g. itadmin", autocomplete: "off", oninput: (e) => (st.user = e.target.value) }))),
    st.action === "rename" ? field("New name", h("input", { type: "text", class: "sm", value: st.newName, autocomplete: "off", oninput: (e) => (st.newName = e.target.value) })) : null,
    st.action === "create" ? field("Full name (optional)", h("input", { type: "text", class: "sm", value: st.fullName, oninput: (e) => (st.fullName = e.target.value) })) : null,
    needsPw
      ? h("div", { class: "opts two" },
          field("New password", h("input", { type: "password", class: "sm", autocomplete: "new-password", value: st.password, oninput: (e) => (st.password = e.target.value) })),
          field("Repeat", h("input", { type: "password", class: "sm", autocomplete: "new-password", value: st.password2, oninput: (e) => (st.password2 = e.target.value) })))
      : null,
    st.action === "create" ? h("label", { class: "check" }, h("input", { type: "checkbox", checked: st.admin, onchange: (e) => (st.admin = e.target.checked) }), "Administrator") : null,
    needsPw ? h("label", { class: "check" }, h("input", { type: "checkbox", checked: st.mustChange, onchange: (e) => (st.mustChange = e.target.checked) }), "Must change it at next sign-in") : null,
    needsPw ? h("div", { class: "sub" }, "Sent over the encrypted agent channel; not stored in the history.") : null,
    st.action === "delete" ? h("div", { class: "note" }, "Deletes the account (files under C:\\Users stay). A PC's last administrator is never deleted.") : null);
}
async function submitAccount(st, targets, waitOffline) {
  if (S.accountActions[st.action]?.needsPassword && st.password !== st.password2) throw new Error("the passwords don't match");
  return createJob({
    kind: "account",
    targets,
    wait_offline: waitOffline,
    payload: { action: st.action, user: st.user.trim(), new_name: st.newName.trim(), full_name: st.fullName.trim(), password: st.password, admin: st.admin, must_change: st.mustChange },
  });
}
let AC = newAccountState();
function toolAccounts(tg) {
  const n = tg.ids.length;
  const run = () => submitAccount(AC, tg.param, S.waitOffline).then((job) => { if (job) { AC = newAccountState(AC.action); paintActions(true); } }).catch(fail);
  return [
    h("p", { class: "hint" }, tg.single ? "This PC's accounts are listed in the middle (Accounts). Here: one account name, typed in." : "Do the same to one account name on every computer — e.g. set the password of “itadmin” everywhere."),
    accountForm(AC, () => paintActions(true)),
    AC.action === "delete" || n > 1
      ? armBtn({ label: `Apply on ${targetText(tg)}`, confirm: `Click again: ${S.accountActions[AC.action]?.label ?? AC.action} on ${n} PC${n === 1 ? "" : "s"}`, cls: "primary block", disabled: !n, run })
      : btn(`Apply on ${targetText(tg)}`, run, { cls: "primary block", disabled: !n }),
  ];
}

// ---- rename ----
function checkPcName(n) {
  if (!n) return "enter a name";
  if (n.length > 15) return `${n}: longer than 15 characters`;
  if (!/^[A-Za-z0-9-]+$/.test(n)) return `${n}: only letters, digits and hyphens`;
  if (/^\d+$/.test(n)) return `${n}: can't be only digits`;
  if (n.startsWith("-") || n.endsWith("-")) return `${n}: can't start or end with a hyphen`;
  return null;
}
function expandPattern(pattern, count, start) {
  const m = /#+/.exec(pattern);
  const first = Math.max(0, Math.floor(Number(start) || 0));
  return Array.from({ length: count }, (_, i) => (m ? pattern.slice(0, m.index) + String(first + i).padStart(m[0].length, "0") + pattern.slice(m.index + m[0].length) : pattern));
}
const RN = { forId: null, name: "", pattern: "PC-###", start: 1, restart: false, delay: 1, status: new Map() };
function toolRename(tg) {
  const list = tg.ids.map((id) => S.agents.get(id)).filter(Boolean).sort(byHost);
  if (!list.length) return h("div", { class: "empty" }, "No computers.");
  const single = list.length === 1 ? list[0] : null;
  if (single && RN.forId !== single.id) {
    RN.forId = single.id;
    RN.name = single.pending_name || single.hostname;
  }
  if (single?.online && !RN.status.has(single.id)) {
    RN.status.set(single.id, null);
    api("POST", `/api/agents/${single.id}/name`)
      .then((r) => RN.status.set(single.id, r))
      .catch((e) => RN.status.set(single.id, { error: e.message }))
      .finally(() => paintActions(true));
  }
  const names = () => (single ? { [single.id]: RN.name.trim() } : Object.fromEntries(list.map((a, i) => [a.id, expandPattern(RN.pattern.trim(), list.length, RN.start)[i]])));
  const problems = () => {
    const out = [];
    const nm = names();
    const seen = new Set();
    for (const [id, n] of Object.entries(nm)) {
      const e = checkPcName(n);
      if (e) out.push(e);
      else if (seen.has(n.toUpperCase())) out.push(`${n} would be used twice — put # in the pattern`);
      seen.add(n?.toUpperCase());
      const other = [...S.agents.values()].find((x) => x.id !== id && !nm[x.id] && [x.hostname, x.pending_name].some((v) => String(v ?? "").toUpperCase() === n?.toUpperCase()));
      if (other && !e) out.push(`${n} is already used by ${other.hostname}`);
    }
    return [...new Set(out)];
  };
  const check = h("div", { id: "rn-check" });
  const paintCheck = () => {
    const errs = problems();
    const nm = names();
    put(check,
      errs.length ? h("div", { class: "note" }, errs.slice(0, 5).map((e) => h("div", {}, e))) : null,
      !single ? h("div", { class: "rn-preview" }, list.map((a) => h("div", { class: "ell" }, h("span", { class: `dot${a.online ? " on" : ""}` }), a.hostname, h("span", { class: "sub" }, " → "), h("b", { class: "mono" }, nm[a.id])))) : null);
    const b = $("#rn-go");
    if (b) b.disabled = errs.length > 0;
  };
  const st = single ? RN.status.get(single.id) : null;
  const go = () => {
    const delay = Math.max(0, Math.min(60, Number(RN.delay) || 0));
    return createJob({ kind: "rename", targets: list.map((a) => a.id), wait_offline: S.waitOffline, payload: { names: names(), restart: RN.restart, delay_sec: delay * 60, pattern: single ? undefined : RN.pattern } });
  };
  const view = [
    single
      ? h("div", { class: "sub" },
          !single.online ? "The PC is offline: the rename runs when it connects." : !st ? "Checking the PC's name…" : st.error ? `Couldn't read the name: ${st.error}` : [`Current name: ${st.active}.`, st.pending ? ` Pending after restart: ${st.pending}.` : "", st.domain ? " Domain-joined: renaming as SYSTEM needs the PC to be allowed to rename its AD account." : ""])
      : null,
    single
      ? [h("label", { class: "field" }, "New name"), h("input", { type: "text", class: "sm mono", maxlength: "15", value: RN.name, autocomplete: "off", oninput: (e) => { RN.name = e.target.value; paintCheck(); } })]
      : h("div", { class: "opts two" },
          h("div", {}, h("label", { class: "field" }, "Pattern (### = 001…)"), h("input", { type: "text", class: "sm mono", value: RN.pattern, oninput: (e) => { RN.pattern = e.target.value; paintCheck(); } })),
          h("div", {}, h("label", { class: "field" }, "First number"), h("input", { type: "text", class: "sm", value: String(RN.start), oninput: (e) => { RN.start = e.target.value; paintCheck(); } }))),
    check,
    h("label", { class: "check" }, h("input", { type: "checkbox", checked: RN.restart, onchange: (e) => { RN.restart = e.target.checked; paintActions(true); } }),
      h("span", {}, "Restart after renaming", h("small", {}, "The name takes effect after a restart. Users get a warning; unsaved work is lost."))),
    RN.restart ? h("div", { class: "opts two" }, h("div", {}, h("label", { class: "field" }, "Restart in (min)"), h("input", { type: "text", class: "sm", value: String(RN.delay), oninput: (e) => (RN.delay = e.target.value) }))) : null,
    RN.restart || list.length > 1
      ? (() => {
          const b = armBtn({ label: single ? "Rename" : `Rename ${list.length} computers`, confirm: RN.restart ? "Click again: rename and restart" : "Click again to rename", cls: "primary block", ic: "edit", run: go });
          b.id = "rn-go";
          return b;
        })()
      : h("button", { class: "btn primary block", id: "rn-go", onclick: go }, icon("edit", 14), "Rename"),
  ];
  setTimeout(paintCheck, 0);
  return view;
}

// ---- agent & cleaned mark ----
const AG = { note: "", useEmg: false, useAddr: false, emg: null, addr: null };
function toolAgent(tg) {
  const list = tg.ids.map((id) => S.agents.get(id)).filter(Boolean);
  const outdated = list.filter((a) => a.outdated);
  const cleaned = list.filter((a) => a.cleaned).length;
  const pkg = S.master?.agent_package;
  const n = list.length;
  AG.emg ??= S.master?.emanagement_url ?? "";
  AG.addr ??= S.master?.agent_address ?? "";
  return [
    h("div", { class: "tgroup" },
      h("div", { class: "tg-title" }, `Cleaned mark · ${cleaned} of ${n} cleaned`),
      h("input", { type: "text", class: "sm", placeholder: "Note (optional), e.g. new SSD", value: AG.note, oninput: (e) => (AG.note = e.target.value) }),
      h("div", { class: "row" },
        btn("Mark cleaned", () => setCleaned(tg.ids, true, AG.note).then(() => (AG.note = "")), { cls: "small", ic: "sparkles", disabled: !n }),
        cleaned ? armBtn({ label: "Clear mark", confirm: `Click again: clear on ${cleaned}`, cls: "small ghost", run: () => setCleaned(list.filter((a) => a.cleaned).map((a) => a.id), false) }) : null)),
    h("div", { class: "tgroup" },
      h("div", { class: "tg-title" }, "Agent version"),
      h("div", { class: "sub" }, outdated.length ? `${plural(outdated.length, "computer")} run an older agent${pkg ? ` (current: ${pkg.version})` : ""}.` : "All up to date."),
      outdated.length && pkg ? btn(`Update ${plural(outdated.length, "agent")}`, () => createJob({ kind: "update", targets: outdated.map((a) => a.id), wait_offline: true, payload: {} }), { cls: "small primary", ic: "download" }) : null),
    h("div", { class: "tgroup" },
      h("div", { class: "tg-title" }, "Agent settings"),
      h("div", { class: "sub" }, "Written into each PC's agent.config.json; the agent restarts. Only ticked settings change."),
      h("label", { class: "check" }, h("input", { type: "checkbox", checked: AG.useEmg, onchange: (e) => { AG.useEmg = e.target.checked; paintActions(true); } }), "e-Management URL (MoldSign bridge)"),
      AG.useEmg ? h("input", { type: "text", class: "sm", placeholder: "empty = bridge off", value: AG.emg, oninput: (e) => (AG.emg = e.target.value) }) : null,
      h("label", { class: "check" }, h("input", { type: "checkbox", checked: AG.useAddr, onchange: (e) => { AG.useAddr = e.target.checked; paintActions(true); } }), "Master address"),
      AG.useAddr ? h("input", { type: "text", class: "sm", placeholder: "https://…, host:port or discovery", value: AG.addr, oninput: (e) => (AG.addr = e.target.value) }) : null,
      btn("Apply settings", () => {
        const updates = [];
        if (AG.useEmg) updates.push({ key: "emanagement_url", value: AG.emg.trim() });
        if (AG.useAddr) updates.push({ key: "master_address", value: AG.addr.trim() });
        if (!updates.length) return toast("Tick at least one setting.", true);
        createJob({ kind: "config", targets: tg.param, payload: { updates } });
      }, { cls: "small", disabled: !n || (!AG.useEmg && !AG.useAddr) })),
  ];
}

// ================================================================ activity ==
const JD = new Map(); // job details (outputs), loaded when expanded
const JD_SEEN = new Map();
const OUTS = new Set();
async function loadJobDetail(id) {
  try {
    const r = await api("GET", `/api/jobs/${id}`);
    JD.set(id, r.job);
    JD_SEEN.set(id, Object.values(r.job.targets).filter((t) => t.finished_at).length);
    paintActivity(true);
  } catch {}
}
function jobChanged(j) {
  if (S.actOpen !== j.id) return;
  const finished = Object.values(j.targets).filter((t) => t.finished_at).length;
  if (JD_SEEN.get(j.id) !== finished) loadJobDetail(j.id);
}
function showJob(id) {
  S.actOpen = id;
  S.showLog = false;
  const j = S.jobs.get(id);
  if (j && S.sel.size && !Object.keys(j.targets).some((x) => S.sel.has(x))) S.actAll = true;
  loadJobDetail(id);
  paintActivity(true);
  setTimeout(() => $(`#job-${id}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }), 0);
}
function paintActivity(force = false) {
  const el = $("#activity");
  if (!el) return;
  const run = () => put(el, activityView());
  force ? run() : paint(el, run);
}
function activityView() {
  const scoped = S.page === "computers" && S.sel.size > 0 && !S.actAll;
  const all = jobsSorted();
  const jobs = scoped ? all.filter((j) => Object.keys(j.targets).some((id) => S.sel.has(id))) : all;
  const running = jobs.filter((j) => !jobResult(j).done);
  const recent = jobs.filter((j) => jobResult(j).done).slice(0, 40);
  const who = S.sel.size === 1 ? S.agents.get([...S.sel][0])?.hostname : `${S.sel.size} picked`;
  return [
    h("div", { class: "log-h" },
      h("b", {}, "Activity"),
      running.length ? h("span", { class: "count" }, running.length) : null,
      h("span", { class: "spacer" }),
      S.page === "computers" && S.sel.size
        ? h("div", { class: "seg small" },
            h("button", { class: !S.actAll ? "active" : "", onclick: () => { S.actAll = false; paintActivity(true); } }, who),
            h("button", { class: S.actAll ? "active" : "", onclick: () => { S.actAll = true; paintActivity(true); } }, "All"))
        : null,
      h("button", { class: `icon-btn${S.showLog ? " on" : ""}`, title: S.showLog ? "Show actions" : "Show the master's log", onclick: () => { S.showLog = !S.showLog; paintActivity(true); } }, icon(S.showLog ? "activity" : "menu", 15))),
    S.showLog
      ? h("div", { class: "log-body mono-log", "data-scroll": "log" }, [...S.log].reverse().slice(0, 200).map((l) => h("div", {}, h("time", {}, new Date(l.at).toLocaleTimeString()), l.message)))
      : h("div", { class: "log-body", "data-scroll": "act" },
          running.length ? running.map(jobItem) : null,
          recent.length ? [running.length ? h("div", { class: "log-sep" }, "Finished") : null, recent.map(jobItem)] : null,
          !jobs.length ? h("div", { class: "empty" }, scoped ? `Nothing done on ${who} yet. Start something above — progress shows here.` : "Nothing yet. Start a task — its progress and result show here.") : null),
  ];
}
const TONE_ICON = { ok: "checkCircle", bad: "alert", warn: "clock", running: "activity" };
function jobItem(j) {
  const r = jobResult(j);
  const open = S.actOpen === j.id;
  const n = Object.keys(j.targets).length;
  const one = S.page === "computers" && S.sel.size === 1 && !S.actAll ? j.targets[[...S.sel][0]] : null;
  // Scoped to one PC: show that PC's state and step, not the whole job's.
  const line = one ? `${STATE_LABEL[one.state]?.[0] ?? one.state}${one.message ? ` — ${one.message}` : ""}` : `${r.headline}${r.text ? ` — ${r.text}` : ""}`;
  const tone = one ? (one.state === "succeeded" ? "ok" : one.state === "failed" ? "bad" : RUNNING.has(one.state) ? (one.state === "waiting" ? "warn" : "running") : "warn") : r.tone;
  return h("div", { class: `job ${tone}${open ? " open" : ""}${S.flash === j.id ? " flash" : ""}`, id: `job-${j.id}` },
    h("button", { class: "job-row", onclick: () => { S.actOpen = open ? null : j.id; if (!open) loadJobDetail(j.id); paintActivity(true); } },
      h("span", { class: "job-ico" }, tone === "running" ? h("span", { class: "spin" }) : icon(TONE_ICON[tone] ?? "activity", 14)),
      h("span", { class: "job-main" },
        h("b", { class: "ell" }, j.title),
        h("span", { class: "job-line ell", title: line }, line),
        h("span", { class: "sub" }, `${ago(j.created_at)}${n > 1 ? ` · ${n} PCs` : ""}${j.by && j.by !== S.user ? ` · ${j.by}` : ""}`)),
      icon(open ? "chevronUp" : "chevronDown", 13, "dim")),
    !r.done ? (one?.steps ? stepDots(one.steps) : progressBar(j)) : null,
    open ? jobDetail(j, JD.get(j.id)) : null);
}
function stepDots(steps) {
  return h("div", { class: "stepdots", title: steps.map((s) => `${s.label}: ${STATE_LABEL[s.state]?.[0] ?? s.state}`).join("\n") }, steps.map((s) => h("i", { class: `st-${s.state}` })));
}
function jobDetail(j, det) {
  let rows = Object.entries(j.targets).sort(([, a], [, b]) => order(a.state) - order(b.state) || a.hostname.localeCompare(b.hostname));
  if (S.page === "computers" && S.sel.size && !S.actAll) rows = rows.filter(([id]) => S.sel.has(id));
  const failed = (j.counts.failed ?? 0) + (j.counts.skipped ?? 0) + (j.counts.cancelled ?? 0);
  const waiting = (j.counts.queued ?? 0) + (j.counts.waiting ?? 0);
  return h("div", { class: "job-detail" },
    rows.map(([aid, t]) => {
      const out = det?.targets?.[aid]?.output;
      const key = `${j.id}:${aid}`;
      const show = OUTS.has(key) !== (rows.length === 1 || t.state === "failed");
      return h("div", { class: `jt t-${t.state}` },
        h("div", { class: "row" },
          h("button", { class: "linkish host", onclick: () => { if (S.page !== "computers") go("computers"); S.sel = new Set([aid]); selChanged(); } }, t.hostname),
          h("span", { class: "spacer" }),
          statePill(t.state)),
        t.message ? h("div", { class: "msg" }, t.message) : null,
        t.state === "sending" ? h("div", { class: "progress" }, h("i", { style: { width: `${Math.round((t.progress ?? 0) * 100)}%` } })) : null,
        t.steps ? h("ol", { class: "steps" }, t.steps.map((st) => h("li", { class: `st-${st.state}` }, h("span", { class: "grow ell", title: st.message ?? "" }, st.label, st.message ? h("span", { class: "sub" }, ` — ${st.message}`) : null), statePill(st.state)))) : null,
        out ? h("button", { class: "linkish", onclick: () => { OUTS.has(key) ? OUTS.delete(key) : OUTS.add(key); paintActivity(true); } }, show ? "hide output" : "show output") : null,
        show && out ? h("pre", { class: "out" }, out) : null);
    }),
    h("div", { class: "row wrap" },
      failed ? btn(`Retry ${failed}`, () => api("POST", `/api/jobs/${j.id}/retry`).catch(fail), { cls: "small", ic: "refresh" }) : null,
      waiting ? btn(`Cancel ${waiting} waiting`, () => api("POST", `/api/jobs/${j.id}/cancel`).catch(fail), { cls: "small" }) : null,
      jobResult(j).done && !waiting ? btn("Remove", () => api("DELETE", `/api/jobs/${j.id}`).then(() => (S.actOpen = null)).catch(fail), { cls: "small ghost" }) : null),
    j.detail || det?.script ? h("details", {}, h("summary", { class: "sub" }, det?.script ? "Script that ran" : "What was sent"), h("pre", { class: "out" }, det?.script ?? j.detail)) : null);
}

// ================================================================ scripts ==
const SP = { id: null, draft: null, scope: "online", wait: true };
function mountScripts(page) {
  put(page, h("div", { class: "ws two" },
    h("aside", { class: "list" }, h("div", { class: "list-head" }, btn("New script", () => { SP.id = "new"; SP.draft = { name: "", description: "", script: "", auto_new: false }; paintScriptList(); paintScriptEditor(); }, { cls: "primary block", ic: "plus" })), h("div", { class: "list-body", id: "script-list" })),
    h("section", { class: "center", id: "script-editor" }),
    h("aside", { class: "side" }, h("div", { class: "side-log full", id: "activity" }))));
  if (!SP.id && S.scripts.length) selectScript([...S.scripts].sort((a, b) => a.name.localeCompare(b.name))[0].id);
  paintScriptList();
  paintScriptEditor();
  paintActivity(true);
}
function selectScript(id) {
  const s = S.scripts.find((x) => x.id === id);
  SP.id = id;
  SP.draft = s ? { name: s.name, description: s.description ?? "", script: s.script, auto_new: !!s.auto_new } : null;
}
function paintScriptList() {
  const el = $("#script-list");
  if (!el) return;
  const list = [...S.scripts].sort((a, b) => a.name.localeCompare(b.name));
  put(el,
    list.map((s) => h("button", { class: `li${SP.id === s.id ? " focus sel" : ""}`, onclick: () => { selectScript(s.id); paintScriptList(); paintScriptEditor(); } },
      h("span", { class: "li-ico" }, icon("terminal", 14)),
      h("span", { class: "li-main" }, h("b", {}, s.name), h("small", {}, s.description || `${plural(s.script.split("\n").length, "line")} · changed ${ago(s.updated_at)}`)),
      s.auto_new ? h("span", { class: "pill blue", title: "Runs on every new PC" }, "auto") : null)),
    !list.length ? h("div", { class: "list-empty" }, "No saved scripts yet.") : null);
}
function paintScriptEditor() {
  const el = $("#script-editor");
  if (!el) return;
  const s = SP.id && SP.id !== "new" ? S.scripts.find((x) => x.id === SP.id) : null;
  const d = SP.draft;
  if (!d) return put(el, h("div", { class: "empty big" }, h("b", {}, "Saved PowerShell scripts"), "Save a script once, then run it on one PC, a pick or the whole fleet. Scripts run as SYSTEM with no window."));
  const save = async () => {
    try {
      const r = s ? await api("PUT", `/api/scripts/${s.id}`, d) : await api("POST", "/api/scripts", d);
      const i = S.scripts.findIndex((x) => x.id === r.script.id);
      if (i >= 0) S.scripts[i] = r.script;
      else S.scripts.push(r.script);
      SP.id = r.script.id;
      toast("Saved");
      paintScriptList();
      paintScriptEditor();
      return r.script;
    } catch (e) {
      fail(e);
      return null;
    }
  };
  const ta = h("textarea", { class: "mono code fill", spellcheck: "false", value: d.script, placeholder: "# Runs as SYSTEM\nGet-Service | Where-Object Status -eq Running", oninput: (e) => (d.script = e.target.value) });
  ta.addEventListener("keydown", (e) => {
    if (e.key !== "Tab") return;
    e.preventDefault();
    ta.setRangeText("  ", ta.selectionStart, ta.selectionEnd, "end");
  });
  const all = [...S.agents.values()];
  const picked = [...S.sel].filter((id) => S.agents.has(id));
  const ids = SP.scope === "picked" ? picked : SP.scope === "online" ? all.filter((a) => a.online).map((a) => a.id) : all.map((a) => a.id);
  const run = async () => {
    const saved = await save();
    if (saved) createJob({ kind: "saved_script", targets: SP.scope === "picked" ? picked : SP.scope, wait_offline: SP.wait, payload: { script_id: saved.id } });
  };
  put(el, h("div", { class: "editor" },
    h("div", { class: "c-head" }, h("div", { class: "c-title" }, h("h1", {}, s ? s.name : "New script"), s ? h("div", { class: "sub" }, `changed ${ago(s.updated_at)}${s.by ? ` by ${s.by}` : ""}${s.auto_new && s.auto_count ? ` · ran on ${plural(s.auto_count, "new PC")}` : ""}`) : null), h("span", { class: "spacer" }),
      s ? armBtn({ label: "Delete", confirm: "Click again to delete", cls: "small ghost danger", ic: "trash", run: () => api("DELETE", `/api/scripts/${s.id}`).then(() => { S.scripts = S.scripts.filter((x) => x.id !== s.id); SP.id = null; SP.draft = null; paintScriptList(); paintScriptEditor(); }).catch(fail) }) : null,
      btn("Save", save, { cls: "primary small" })),
    h("div", { class: "opts two" },
      h("div", {}, h("label", { class: "field" }, "Name"), h("input", { type: "text", class: "sm", maxlength: "100", value: d.name, placeholder: "e.g. Remove bloatware", oninput: (e) => (d.name = e.target.value) })),
      h("div", {}, h("label", { class: "field" }, "Description"), h("input", { type: "text", class: "sm", value: d.description, placeholder: "What it does", oninput: (e) => (d.description = e.target.value) }))),
    ta,
    h("div", { class: "row wrap" },
      h("label", { class: "check inline" }, h("input", { type: "checkbox", checked: d.auto_new, onchange: (e) => (d.auto_new = e.target.checked) }), "Run automatically on every new PC"),
      h("span", { class: "sub grow" }, "Windows PowerShell 5.1, up to 4 h. The last line printed is the result; a non-zero exit code marks the PC failed.")),
    h("div", { class: "runbar" },
      h("span", { class: "act-l" }, "Run on"),
      h("div", { class: "seg small" },
        h("button", { class: SP.scope === "picked" ? "active" : "", disabled: !picked.length, title: "Computers picked on the Computers page", onclick: () => { SP.scope = "picked"; paintScriptEditor(); } }, `Picked (${picked.length})`),
        h("button", { class: SP.scope === "online" ? "active" : "", onclick: () => { SP.scope = "online"; paintScriptEditor(); } }, `All online (${all.filter((a) => a.online).length})`),
        h("button", { class: SP.scope === "all" ? "active" : "", onclick: () => { SP.scope = "all"; paintScriptEditor(); } }, `All (${all.length})`)),
      SP.scope !== "online" ? h("label", { class: "check inline" }, h("input", { type: "checkbox", checked: SP.wait, onchange: (e) => (SP.wait = e.target.checked) }), "offline PCs when they connect") : null,
      h("span", { class: "spacer" }),
      armBtn({ label: `Save and run on ${plural(ids.length, "computer")}`, confirm: `Click again: run on ${ids.length}`, cls: "primary", ic: "play", disabled: !ids.length, run }))));
}

// ============================================================ startup apps ==
const SU = { data: null, loading: false, query: "", showMs: false, open: new Set() };
async function loadFleetStartup(scan) {
  SU.loading = scan ? "scan" : "load";
  paintFleetStartup(true);
  try {
    SU.data = scan ? await api("POST", "/api/startup/scan", {}) : await api("GET", "/api/startup/fleet");
    if (scan) {
      toast(`Scanned ${plural(SU.data.scanned_now, "computer")}`);
      SU.data.errors?.slice(0, 3).forEach((e) => toast(e, true));
    }
  } catch (e) {
    fail(e);
  }
  SU.loading = false;
  paintFleetStartup(true);
}
function mountStartup(page) {
  put(page, h("div", { class: "ws two-r" },
    h("section", { class: "center", id: "startup-view" }),
    h("aside", { class: "side" }, h("div", { class: "side-log full", id: "activity" }))));
  paintFleetStartup(true);
  paintActivity(true);
  if (!SU.data && !SU.loading) loadFleetStartup(false);
}
function paintFleetStartup(force = false) {
  const root = $("#startup-view");
  if (!root) return;
  const run = () => {
    const online = [...S.agents.values()].filter((a) => a.online).length;
    const data = SU.data;
    const rowsOf = () => {
      const q = SU.query.trim().toLowerCase();
      return (data?.entries ?? []).filter((e) => (SU.showMs || !e.microsoft) && (!q || e.name.toLowerCase().includes(q) || e.command.toLowerCase().includes(q)));
    };
    const setAll = (e, enable) => {
      const ids = e.pcs.filter((p) => S.agents.get(p.id)?.online && (enable ? p.enabled === false : p.enabled !== false)).map((p) => p.id);
      if (!ids.length) return toast(enable ? "Already enabled on every online PC that has it" : "Not enabled on any online PC that has it", true);
      return createJob({ kind: "startup", targets: ids, payload: { kind: e.kind, scope: e.scope, name: e.name, task_path: e.task_path, enable } });
    };
    const tbody = h("tbody", {});
    const fill = () => put(tbody, rowsOf().map((e) => [
      h("tr", { class: "click", onclick: () => { SU.open.has(e.key) ? SU.open.delete(e.key) : SU.open.add(e.key); fill(); } },
        h("td", { class: "wrapcell" }, h("b", {}, e.name), h("div", { class: "sub mono ell" }, e.command || "—", e.variants > 1 ? ` (+${e.variants - 1} other)` : "")),
        h("td", { class: "hide-md" }, STARTUP_KIND[e.kind], h("div", { class: "sub" }, e.kind === "task" ? e.task_path : e.scope === "user" ? "per user" : e.scope === "machine32" ? "all users (32-bit)" : "all users")),
        h("td", {}, h("b", {}, e.count), h("span", { class: "sub" }, ` / ${data.scanned}`)),
        h("td", {}, e.enabled_count === e.count ? h("span", { class: "pill ok" }, "all") : e.enabled_count === 0 ? h("span", { class: "pill" }, "none") : h("span", { class: "pill warn" }, `${e.enabled_count} of ${e.count}`)),
        h("td", { class: "act" },
          e.can_toggle && e.enabled_count ? armBtn({ label: "Disable on all", confirm: "Click again to disable", cls: "small", run: () => setAll(e, false) }) : null,
          e.can_toggle && e.enabled_count < e.count ? btn("Enable", (ev) => { ev.stopPropagation(); setAll(e, true); }, { cls: "small ghost" }) : null)),
      SU.open.has(e.key)
        ? h("tr", { class: "subrow" }, h("td", { colspan: 5 }, h("div", { class: "chips" }, e.pcs.slice().sort(byHost).map((p) => {
            const a = S.agents.get(p.id);
            return h("button", { class: "chip", onclick: (ev) => { ev.stopPropagation(); pcx(p.id).seg = "startup"; S.sel = new Set([p.id]); go("computers"); selChanged(); } }, h("span", { class: `dot${a?.online ? " on" : ""}` }), a?.hostname ?? p.hostname, p.enabled === false ? " (off)" : "");
          }))))
        : null,
    ]));
    put(root, h("div", { class: "fleet" },
      h("div", { class: "c-head" },
        h("div", { class: "c-title" }, h("h1", {}, "Startup apps"), h("div", { class: "sub" }, data ? `${plural(data.scanned, "computer")} of ${data.pcs} scanned · click an entry for its PCs` : "What starts with Windows on your computers")),
        h("span", { class: "spacer" }),
        h("input", { type: "search", class: "sm narrow", placeholder: "Search name or command…", value: SU.query, oninput: (ev) => { SU.query = ev.target.value; fill(); } }),
        h("label", { class: "check inline" }, h("input", { type: "checkbox", checked: SU.showMs, onchange: () => { SU.showMs = !SU.showMs; fill(); } }), "Windows tasks"),
        btn(SU.loading === "scan" ? "Scanning…" : `Scan ${plural(online, "online computer")}`, () => loadFleetStartup(true), { cls: "primary small", ic: "refresh", disabled: !online || !!SU.loading })),
      h("div", { class: "fleet-body card", "data-scroll": "su" },
        !data
          ? h("div", { class: "empty" }, SU.loading ? "Loading…" : "")
          : !data.scanned
            ? h("div", { class: "empty" }, "No computer scanned yet — scan the online ones to list their startup apps.")
            : h("table", { class: "grid" }, h("thead", {}, h("tr", {}, h("th", {}, "Entry"), h("th", { class: "hide-md" }, "Type"), h("th", {}, "PCs"), h("th", {}, "Enabled"), h("th", {}))), tbody))));
    if (data?.scanned) fill();
  };
  force ? run() : paint(root, run);
}

// =============================================================== settings ==
function fillAgentCard(card, pkgInput) {
  const m = S.master;
  const pkg = m.agent_package;
  const b = m.agent_build ?? { state: "unavailable" };
  const building = b.state === "building";
  const outdated = [...S.agents.values()].filter((a) => a.outdated);
  const status = {
    building: h("div", { class: "note info" }, `Compiling the agent for ${m.public_url}… (started ${ago(b.started_at)}; the first build takes a few minutes)`),
    failed: h("div", { class: "note" }, h("b", {}, "The agent build failed: "), b.error ?? "unknown error"),
    unavailable: h("div", { class: "note" }, "The agent's sources are not next to this master, so it can't be compiled here. Upload a built fleetview-agent.exe instead."),
  }[b.state];
  put(card,
    h("div", { class: "card-h" }, h("h3", {}, "Add computers")),
    h("p", { class: "sub" }, "Run the agent installer on each PC (double-click, or ", h("code", {}, "/S"), " for silent). It installs a background service and a tray icon, and connects to ", h("b", {}, m.agent_address || m.public_url), "."),
    pkg && !building ? h("a", { class: "btn primary", href: "/api/agent-package/setup", download: true }, icon("download", 14), `Download agent installer ${pkg.version}`) : null,
    status,
    building || (b.state === "failed" && b.log) ? h("pre", { class: "build-log mono" }, b.log || "starting cargo…") : null,
    h("div", { class: "row wrap" },
      b.state !== "unavailable" ? btn(pkg ? "Rebuild agent" : "Build agent", () => api("POST", "/api/agent-package/build").then(() => toast("Agent build started")).catch(fail), { cls: "small", disabled: building }) : null,
      b.state === "unavailable" || b.state === "failed" ? btn("Upload a built agent…", () => pkgInput.click(), { cls: "small ghost" }) : null,
      pkgInput,
      b.built_at && !building ? h("span", { class: "sub" }, `built ${ago(b.built_at)} (${b.target})`) : null),
    pkg && !building && outdated.length ? btn(`Update ${plural(outdated.length, "agent")} to ${pkg.version}`, () => createJob({ kind: "update", targets: outdated.map((a) => a.id), wait_offline: true }), { cls: "small" }) : null);
  card._pkgInput = pkgInput;
  const log = card.querySelector(".build-log");
  if (log) requestAnimationFrame(() => (log.scrollTop = log.scrollHeight));
  return card;
}
function importCard() {
  const settings = h("input", { type: "file", accept: ".json" });
  const known = h("input", { type: "file", accept: ".json" });
  return h("section", { class: "card" },
    h("div", { class: "card-h" }, h("h3", {}, "Move PCs from the desktop master")),
    h("p", { class: "sub" }, "Upload the old desktop master's files from ", h("code", {}, "%APPDATA%\\FleetView"), "; its PCs connect here once they run agent 0.6+. Stop the desktop master afterwards."),
    h("label", { class: "field" }, "master.settings.json (required)"), settings,
    h("label", { class: "field" }, "known_agents.json (optional)"), known,
    h("div", { class: "row" }, armBtn({
      label: "Import",
      confirm: "Click again: replace this master's identity",
      cls: "small",
      run: async () => {
        const s = settings.files[0];
        if (!s) return toast("Choose master.settings.json", true);
        try {
          const r = await api("POST", "/api/import-desktop-master", { settings: await s.text(), known: known.files[0] ? await known.files[0].text() : null });
          toast(`Imported ${r.name}${r.pcs ? ` and ${plural(r.pcs, "PC")}` : ""}`);
          await loadState();
          go("settings");
        } catch (e) {
          fail(e);
        }
      },
    })),
    h("p", { class: "sub" }, "PCs set up from this master's own installers stop trusting it."));
}
function showRecoveryCodes(card, codes, done) {
  const text = `FleetView recovery codes (${location.host}, made ${new Date().toLocaleString()})\nEach code works once, in place of an authenticator code.\n\n${codes.join("\n")}\n`;
  const saved = h("input", { type: "checkbox" });
  const finish = h("button", { class: "btn primary", disabled: true, onclick: () => done() }, "Done");
  saved.addEventListener("change", () => (finish.disabled = !saved.checked));
  put(card,
    h("div", { class: "card-h" }, h("h3", {}, "Save your recovery codes")),
    h("p", { class: "sub" }, "Each code signs you in once instead of an authenticator code. Keep them safe and offline. They won't be shown again."),
    h("div", { class: "recovery-codes mono" }, codes.map((c) => h("span", {}, c))),
    h("div", { class: "row wrap" },
      btn("Copy", () => navigator.clipboard.writeText(text).then(() => toast("Copied")).catch(fail), { cls: "small" }),
      btn("Download .txt", () => {
        const a = h("a", { href: URL.createObjectURL(new Blob([text], { type: "text/plain" })), download: "fleetview-recovery-codes.txt" });
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
      }, { cls: "small" }),
      btn("Print", () => window.print(), { cls: "small" })),
    h("label", { class: "check" }, saved, "I've saved these codes"),
    finish);
}
function securityCard() {
  const card = h("section", { class: "card" });
  const paintCard = async () => {
    let me;
    try {
      me = await api("GET", "/api/me");
    } catch {
      return;
    }
    const pw = h("input", { type: "password", class: "sm", autocomplete: "current-password", placeholder: "Console password" });
    const code = h("input", { type: "text", autocomplete: "one-time-code", placeholder: "Code", class: "sm code-input" });
    if (me.totp_enabled) {
      const pw2 = h("input", { type: "password", class: "sm", autocomplete: "current-password", placeholder: "Console password" });
      const code2 = h("input", { type: "text", autocomplete: "one-time-code", placeholder: "Code", class: "sm code-input" });
      const left = me.recovery_left ?? 0;
      put(card,
        h("div", { class: "card-h" }, h("h3", {}, "Two-step sign-in"), h("span", { class: "pill ok" }, "On")),
        h("p", { class: "sub" }, "Signing in needs your password and a code from your authenticator app. The password vault requires it."),
        h("p", { class: left > 2 ? "sub" : "note" }, left ? `Recovery codes: ${left} of 10 left.` : "No recovery codes left — make new ones below."),
        h("details", { open: left === 0 }, h("summary", { class: "sub" }, "Make new recovery codes…"),
          h("div", { class: "row wrap" }, pw2, code2, btn("Make new codes", async () => {
            try {
              const r = await api("POST", "/api/2fa/recovery", { password: pw2.value, code: code2.value });
              showRecoveryCodes(card, r.recovery_codes, paintCard);
            } catch (e) {
              fail(e);
            }
          }, { cls: "small" }))),
        h("details", {}, h("summary", { class: "sub" }, "Turn it off…"),
          h("div", { class: "row wrap" }, pw, code, armBtn({
            label: "Turn off",
            confirm: "Click again: vault becomes unavailable",
            cls: "small danger",
            run: async () => {
              try {
                await api("POST", "/api/2fa/disable", { password: pw.value, code: code.value });
                toast("Two-step sign-in is off");
                paintCard();
              } catch (e) {
                fail(e);
              }
            },
          }))));
      return;
    }
    put(card,
      h("div", { class: "card-h" }, h("h3", {}, "Two-step sign-in"), h("span", { class: "pill warn" }, "Off")),
      h("p", { class: "sub" }, "Protects the console with a 6-digit code from an authenticator app. Required for the password vault."),
      h("div", { class: "row wrap" }, pw, btn("Set up…", async () => {
        let r;
        try {
          r = await api("POST", "/api/2fa/setup", { password: pw.value });
        } catch (e) {
          return fail(e);
        }
        const { qrSvg } = await import("./qr.js");
        const confirmCode = h("input", { type: "text", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "6", placeholder: "123456", class: "sm code-input" });
        put(card,
          h("div", { class: "card-h" }, h("h3", {}, "Set up two-step sign-in")),
          h("p", { class: "sub" }, "Scan this with your authenticator app:"),
          h("div", { class: "qr" }, qrSvg(r.uri, 4)),
          h("p", { class: "sub" }, "Or enter this key (time-based, 6 digits): ", h("span", { class: "secret mono" }, r.secret.replace(/(.{4})/g, "$1 ").trim()), " · ", h("a", { href: r.uri }, "open in authenticator")),
          h("div", { class: "row" }, confirmCode,
            btn("Turn on", async () => {
              try {
                const res = await api("POST", "/api/2fa/confirm", { code: confirmCode.value });
                toast("Two-step sign-in is on");
                showRecoveryCodes(card, res.recovery_codes, paintCard);
              } catch (e) {
                fail(e);
              }
            }, { cls: "primary small" }),
            btn("Cancel", paintCard, { cls: "ghost small" })));
        setTimeout(() => confirmCode.focus(), 0);
      }, { cls: "primary small" })));
  };
  paintCard();
  return card;
}
function emgEditor() {
  const url = h("input", { type: "text", class: "sm", placeholder: "https://documente.example.md", value: S.master?.emanagement_url ?? "" });
  return h("div", { class: "row" }, url, btn("Save", async () => {
    try {
      const r = await api("PUT", "/api/settings/emanagement", { url: url.value });
      S.master.emanagement_url = r.url;
      toast(r.url ? "Saved — new installers include it" : "Cleared");
    } catch (e) {
      fail(e);
    }
  }, { cls: "small" }));
}
function mountSettings(page) {
  const m = S.master;
  const pkgInput = h("input", {
    type: "file",
    accept: ".exe",
    class: "hidden",
    onchange: async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      try {
        const res = await fetch("/api/agent-package", { method: "PUT", headers: { "X-FleetView": "1" }, body: f });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        toast(`Agent package ${data.version} ready`);
        await loadState();
        go("settings");
      } catch (ex) {
        fail(ex);
      }
    },
  });
  const cur = m.metrics?.speed_every_h ?? 0;
  const opts = [[0, "Off"], [6, "Every 6 hours"], [12, "Every 12 hours"], [24, "Once a day"], [72, "Every 3 days"], [168, "Once a week"]];
  const kv = (k, v) => [h("span", {}, k), h("b", {}, v)];
  put(page, h("section", { class: "scroll-page" }, h("div", { class: "settings" },
    fillAgentCard(h("section", { class: "card", id: "agent-card" }), pkgInput),
    h("section", { class: "card" },
      h("div", { class: "card-h" }, h("h3", {}, "This master")),
      h("div", { class: "kv" },
        kv("Name", m.name),
        kv("Console URL", m.public_url),
        kv("Agents connect to", m.agent_address || "LAN discovery"),
        kv("Direct agent port", m.agent_port ? `${m.agent_port} (TLS, agents before 0.6)` : "off"),
        kv("LAN discovery", m.discovery ? "on" : "off"),
        kv("Certificate", h("span", { class: "mono" }, m.fingerprint)),
        kv("Version", m.version)),
      h("label", { class: "field" }, `e-Management URL${m.emanagement_from_env ? " (from .env)" : ""}`),
      m.emanagement_from_env ? h("div", { class: "sub" }, m.emanagement_url) : emgEditor(),
      h("div", { class: "sub" }, m.emanagement_url ? `Kept on every PC automatically (${[...S.agents.values()].filter((x) => ["ok", "fixed"].includes(x.emanagement?.state)).length} in sync). Turns on the MoldSign bridge.` : "Not set — new agents get no MoldSign bridge.")),
    securityCard(),
    h("section", { class: "card" },
      h("div", { class: "card-h" }, h("h3", {}, "Measurements")),
      h("p", { class: "sub" }, "CPU and memory history is kept automatically (hourly for 14 days, daily for 6 months)."),
      h("label", { class: "field" }, "Scheduled internet speed tests"),
      h("select", { class: "sm", onchange: async (e) => {
        try {
          await api("PUT", "/api/settings/metrics", { speed_every_h: Number(e.target.value) });
          toast(Number(e.target.value) ? "Speed tests scheduled" : "Scheduled speed tests off");
        } catch (ex) {
          fail(ex);
        }
      } }, opts.map(([v, l]) => h("option", { value: v, selected: cur === v }, l)), opts.some(([v]) => v === cur) ? null : h("option", { value: cur, selected: true }, `Every ${cur} hours`)),
      h("p", { class: "sub" }, "One PC at a time, ~30 s and up to 35 MB each, against Cloudflare. Results show on each PC.")),
    h("section", { class: "card" },
      h("div", { class: "card-h" }, h("h3", {}, "Uploaded installers")),
      S.installers.length
        ? h("div", { class: "rows" }, S.installers.map((i) => h("div", { class: "row-item" },
            h("div", { class: "grow ell" }, h("b", {}, i.file_name), h("div", { class: "sub mono ell" }, `${i.kind_label} · ${fmtSize(i.size)} · ${i.is_msi ? "msiexec /i … " : ""}${i.args}`)),
            armBtn({ label: "Delete", confirm: "Click again", cls: "small ghost danger", run: () => api("DELETE", `/api/installers/${i.id}`).then(() => { S.installers = S.installers.filter((x) => x.id !== i.id); mountSettings(page); }).catch(fail) }))))
        : h("p", { class: "sub" }, "None yet — use Install on the Computers page.")),
    importCard())));
}

boot().catch((e) => (e.message === "sign in first" ? null : fail(e)));
