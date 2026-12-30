/**
 * JARVIS HUD: the Iron Man style display around the orb.
 *
 * The orb sits in the middle. Around it, every project JARVIS knows about is
 * a node on an orbit, wired to the core: red and pulsing when a session there
 * needs you, bright with data flowing along its line while work is running,
 * dim when idle. Click a node for that project's sessions, latest run and
 * build progress. Left: every Claude Code session. Right: the subscription's
 * two usage windows and the runs. Bottom: the conversation, with a box to
 * type to him when speaking is not convenient.
 *
 * Everything shown here is text from a language model or a file, so nothing
 * is ever assigned to innerHTML: createElement / textContent only.
 */

import {
  listSessions, listProjectViews, getUsageLimits, listRuns, getProjectDetail,
  type SessionRow, type ProjectListItem, type UsageSnapshot, type RunRow,
  type ProjectDetail,
} from "./dashboard/api";
import { demoData } from "./hud-demo";
import "./hud.css";

export type HudState = "idle" | "listening" | "thinking" | "speaking" | "compacting";

export interface Hud {
  setState(s: HudState): void;
  addUser(text: string): void;
  addJarvis(text: string, utt?: number): void;
  setLink(ok: boolean): void;
}

interface Snapshot {
  sessions: SessionRow[];
  projects: ProjectListItem[];
  usage: UsageSnapshot | null;
  runs: RunRow[];
}

const SVG = "http://www.w3.org/2000/svg";
const POLL_MS = 5000;
const DEMO = new URLSearchParams(location.search).has("demo");

// ── tiny DOM helpers ─────────────────────────────────────────────────────

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, cls?: string, text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svg<K extends keyof SVGElementTagNameMap>(
  tag: K, attrs: Record<string, string | number> = {},
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

function clip(text: string | null | undefined, n: number): string {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

function ago(ts: number | null | undefined): string {
  if (!ts) return "";
  const s = Math.max(0, Date.now() / 1000 - ts);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

function panel(title: string, extraCls = ""): { root: HTMLElement; body: HTMLElement; count: HTMLElement } {
  const root = el("section", `hud-panel ${extraCls}`.trim());
  const head = el("header", "hud-panel-head");
  head.append(el("span", "hud-panel-title", title));
  const count = el("span", "hud-panel-count");
  head.append(count);
  const body = el("div", "hud-panel-body");
  root.append(el("i", "hud-corner tl"), el("i", "hud-corner br"), head, body);
  return { root, body, count };
}

// ── project status ───────────────────────────────────────────────────────

type NodeTone = "alert" | "active" | "live" | "idle";

function toneOf(p: ProjectListItem, runs: RunRow[]): NodeTone {
  if (p.needs_you_count > 0) return "alert";
  const running = runs.some((r) => r.project_name === p.name && (r.status === "running" || r.status === "queued"));
  if (running || p.active) return "active";
  if (p.live_session_count > 0) return "live";
  return "idle";
}

const TONE_LABEL: Record<NodeTone, string> = {
  alert: "needs you", active: "working", live: "open", idle: "idle",
};

const STATE_LABEL: Record<string, string> = {
  needs_you: "needs you", working: "working", idle: "idle", shell: "shell",
  fresh: "new", gone: "gone", unknown: "?",
};

// ── the HUD ──────────────────────────────────────────────────────────────

export function createHud(opts: { send: (text: string) => void }): Hud {
  document.body.classList.add("hud-on");

  const root = el("div", "hud");
  root.dataset.state = "idle";
  document.body.append(root);

  // Network layer: rings, ticks, project nodes and their links.
  const net = svg("svg", { class: "hud-net" });
  const defs = svg("defs");
  const glow = svg("filter", { id: "hud-glow", x: "-50%", y: "-50%", width: "200%", height: "200%" });
  glow.append(svg("feGaussianBlur", { stdDeviation: "3", result: "b" }));
  const merge = svg("feMerge");
  merge.append(svg("feMergeNode", { in: "b" }), svg("feMergeNode", { in: "SourceGraphic" }));
  glow.append(merge);
  defs.append(glow);
  net.append(defs);
  const ringsG = svg("g", { class: "hud-rings" });
  const linksG = svg("g", { class: "hud-links" });
  const nodesG = svg("g", { class: "hud-nodes" });
  net.append(ringsG, linksG, nodesG);
  root.append(net);

  // Top bar.
  const top = el("div", "hud-top");
  const brand = el("div", "hud-brand");
  brand.append(el("div", "hud-brand-name", "J.A.R.V.I.S."),
    el("div", "hud-brand-sub", "Just A Rather Very Intelligent System"));
  const clock = el("div", "hud-clock");
  const clockTime = el("div", "hud-clock-time");
  const clockDate = el("div", "hud-clock-date");
  clock.append(clockTime, clockDate);
  const stats = el("div", "hud-stats");
  const statProjects = el("b"), statLive = el("b"), statNeeds = el("b");
  for (const [label, node] of [["projects", statProjects], ["live sessions", statLive], ["need you", statNeeds]] as const) {
    const cell = el("div", "hud-stat");
    cell.append(node, el("span", "", label));
    stats.append(cell);
  }
  const link = el("div", "hud-link", "link");
  top.append(brand, clock, stats, link);
  root.append(top);

  // Side panels.
  const sessionsP = panel("Sessions", "hud-left");
  const usageP = panel("Subscription", "hud-right hud-usage");
  const runsP = panel("Runs", "hud-right hud-runs");
  const right = el("div", "hud-right-col");
  right.append(usageP.root, runsP.root);
  root.append(sessionsP.root, right);

  // Core readout under the orb.
  const core = el("div", "hud-core");
  const coreState = el("div", "hud-core-state", "standing by");
  core.append(coreState);
  root.append(core);

  // Transcript + typed input.
  const talk = el("div", "hud-talk");
  const lines = el("div", "hud-lines");
  const form = el("form", "hud-input");
  const input = el("input");
  input.type = "text";
  input.placeholder = "Speak, or type to JARVIS…";
  input.autocomplete = "off";
  const sendBtn = el("button", "", "Send");
  sendBtn.type = "submit";
  form.append(input, sendBtn);
  talk.append(lines, form);
  root.append(talk);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    addUser(text);
    opts.send(text);
  });
  // Typing must not be read as "stop talking" or any page shortcut.
  input.addEventListener("keydown", (e) => e.stopPropagation());

  // Project detail card.
  const card = el("div", "hud-card");
  card.hidden = true;
  root.append(card);
  let selected: string | null = null;

  // ── transcript ─────────────────────────────────────────────────────────
  let lastJarvis: { utt: number | undefined; node: HTMLElement } | null = null;
  function pushLine(who: "you" | "jarvis", text: string): HTMLElement {
    const row = el("div", `hud-line ${who}`);
    row.append(el("span", "hud-who", who === "you" ? "YOU" : "JARVIS"), el("span", "hud-said", text));
    lines.append(row);
    while (lines.children.length > 8) lines.firstElementChild?.remove();
    lines.scrollTop = lines.scrollHeight;
    return row;
  }
  function addUser(text: string) {
    lastJarvis = null;
    pushLine("you", text);
  }
  function addJarvis(text: string, utt?: number) {
    const t = text.trim();
    if (!t) return;
    if (lastJarvis && utt !== undefined && lastJarvis.utt === utt) {
      const said = lastJarvis.node.querySelector(".hud-said")!;
      said.textContent = `${said.textContent} ${t}`;
      return;
    }
    lastJarvis = { utt, node: pushLine("jarvis", t) };
  }

  // ── clock ──────────────────────────────────────────────────────────────
  function tick() {
    const now = new Date();
    clockTime.textContent = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    clockDate.textContent = now.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" }).toUpperCase();
  }
  tick();
  setInterval(tick, 1000);

  // ── geometry ───────────────────────────────────────────────────────────
  let snap: Snapshot = { sessions: [], projects: [], usage: null, runs: [] };

  function geometry() {
    const w = window.innerWidth, h = window.innerHeight;
    const wide = w >= 1100;
    const sideRoom = wide ? 360 : 0;
    const cx = w / 2, cy = h * 0.47;
    // Matches main.ts's camera distance: the orb is 0.2h across on a wide
    // screen, and never more than 0.28w on a narrow one.
    const orbR = Math.min(h * 0.2, w * 0.28);
    // Leave room for the top bar above and the conversation below.
    const ry = Math.max(orbR * 1.45, Math.min(h * 0.33, cy - 110, h - 235 - cy));
    const rx = Math.max(Math.min(ry, w / 2 - 60), Math.min(ry * 1.6, w / 2 - sideRoom - 70));
    return { w, h, cx, cy, orbR, rx, ry };
  }

  function drawRings() {
    const g = geometry();
    net.setAttribute("viewBox", `0 0 ${g.w} ${g.h}`);
    // The state readout sits between the inner rings, under the orb.
    core.style.top = `${g.cy + g.orbR * 1.13 - 7}px`;
    ringsG.replaceChildren();
    const mk = (r: number, cls: string, rx?: number) => {
      const c = svg("ellipse", { cx: g.cx, cy: g.cy, rx: rx ?? r, ry: r, class: cls });
      ringsG.append(c);
      return c;
    };
    mk(g.orbR * 1.08, "ring ring-a");
    mk(g.orbR * 1.18, "ring ring-b");
    mk(g.orbR * 1.32, "ring ring-c");
    mk(g.ry, "ring ring-orbit", g.rx);
    // Tick marks around the inner ring, every 6 degrees, long every 30.
    const ticks = svg("g", { class: "ring-ticks" });
    for (let deg = 0; deg < 360; deg += 6) {
      const a = (deg * Math.PI) / 180;
      const r1 = g.orbR * 1.24, r2 = r1 + (deg % 30 === 0 ? 10 : 4);
      ticks.append(svg("line", {
        x1: g.cx + Math.cos(a) * r1, y1: g.cy + Math.sin(a) * r1,
        x2: g.cx + Math.cos(a) * r2, y2: g.cy + Math.sin(a) * r2,
      }));
    }
    ringsG.append(ticks);
    for (const cls of ["spin-a", "spin-b"]) {
      ringsG.append(svg("circle", {
        cx: g.cx, cy: g.cy, r: cls === "spin-a" ? g.orbR * 1.42 : g.orbR * 1.5,
        class: `ring ${cls}`, style: `transform-origin:${g.cx}px ${g.cy}px`,
      }));
    }
  }

  function drawNetwork() {
    const g = geometry();
    linksG.replaceChildren();
    nodesG.replaceChildren();
    // Most relevant first, so a crowded ring keeps what matters.
    const order: Record<NodeTone, number> = { alert: 0, active: 1, live: 2, idle: 3 };
    const projects = [...snap.projects]
      .map((p) => ({ p, tone: toneOf(p, snap.runs) }))
      .sort((a, b) => order[a.tone] - order[b.tone] || (b.p.last_activity ?? 0) - (a.p.last_activity ?? 0))
      .slice(0, 14);
    const n = projects.length;
    projects.forEach(({ p, tone }, i) => {
      const a = -Math.PI / 2 + (i * 2 * Math.PI) / Math.max(n, 1) + (n % 2 ? 0 : Math.PI / n);
      const x = g.cx + Math.cos(a) * g.rx, y = g.cy + Math.sin(a) * g.ry;
      const sx = g.cx + Math.cos(a) * g.orbR * 1.34, sy = g.cy + Math.sin(a) * g.orbR * 1.34;
      linksG.append(svg("line", { x1: sx, y1: sy, x2: x, y2: y, class: `link ${tone}` }));
      if (tone === "active" || tone === "alert") {
        linksG.append(svg("line", { x1: sx, y1: sy, x2: x, y2: y, class: `flow ${tone}` }));
      }

      const node = svg("g", { class: `node ${tone}${selected === p.name ? " selected" : ""}`, transform: `translate(${x} ${y})` });
      const size = 15 + Math.min(10, p.session_count * 1.5);
      if (tone === "alert") node.append(svg("circle", { r: size + 10, class: "node-pulse" }));
      node.append(svg("circle", { r: size + 5, class: "node-halo" }));
      // A hexagon, the classic Stark readout shape.
      const hex = Array.from({ length: 6 }, (_, k) => {
        const t = (Math.PI / 3) * k + Math.PI / 6;
        return `${(Math.cos(t) * size).toFixed(1)},${(Math.sin(t) * size).toFixed(1)}`;
      }).join(" ");
      node.append(svg("polygon", { points: hex, class: "node-core", filter: "url(#hud-glow)" }));
      const glyph = svg("text", { class: "node-glyph", "text-anchor": "middle", dy: "0.35em" });
      glyph.textContent = p.name.slice(0, 2).toUpperCase();
      node.append(glyph);

      const below = y >= g.cy;
      const label = svg("text", { class: "node-label", "text-anchor": "middle", y: below ? size + 20 : -size - 24 });
      label.textContent = clip(p.name, 22);
      const sub = svg("text", { class: "node-sub", "text-anchor": "middle", y: below ? size + 34 : -size - 10 });
      const bits = [TONE_LABEL[tone]];
      if (p.live_session_count) bits.push(`${p.live_session_count} live`);
      if (p.last_activity) bits.push(ago(p.last_activity));
      sub.textContent = bits.join(" · ").toUpperCase();
      node.append(label, sub);

      const title = svg("title");
      title.textContent = `${p.name}: ${TONE_LABEL[tone]}`;
      node.append(title);
      node.addEventListener("click", () => select(p.name, x, y));
      nodesG.append(node);
    });

    if (n === 0) {
      const empty = svg("text", { x: g.cx, y: g.cy + g.ry, class: "node-sub", "text-anchor": "middle" });
      empty.textContent = "NO PROJECTS YET. ASK JARVIS TO BUILD SOMETHING.";
      nodesG.append(empty);
    }
  }

  // ── panels ─────────────────────────────────────────────────────────────
  function drawSessions() {
    const rank: Record<string, number> = { needs_you: 0, working: 1, fresh: 2, idle: 3, shell: 4, unknown: 5, gone: 6 };
    const rows = [...snap.sessions]
      .filter((s) => s.state !== "gone")
      .sort((a, b) => (rank[a.state] ?? 9) - (rank[b.state] ?? 9) || (b.since ?? 0) - (a.since ?? 0));
    sessionsP.count.textContent = String(rows.length);
    sessionsP.body.replaceChildren();
    if (!rows.length) sessionsP.body.append(el("div", "hud-empty", "No Claude Code sessions running."));
    for (const s of rows.slice(0, 12)) {
      const row = el("div", `hud-session ${s.state}`);
      const head = el("div", "hud-row-head");
      head.append(el("span", "hud-row-name", s.voice_name || s.project), el("span", `hud-pill ${s.state}`, STATE_LABEL[s.state] ?? s.state));
      row.append(head);
      const what = s.needs_a_human_hand && s.needs ? s.needs : (s.summary || s.title || s.last_prompt || "");
      if (what) row.append(el("div", "hud-row-text", clip(what, 90)));
      row.append(el("div", "hud-row-meta", `${s.project}${s.since ? " · " + ago(s.since) : ""}`));
      sessionsP.body.append(row);
    }
  }

  function gauge(label: string, pct: number | null, reset: string): HTMLElement {
    const wrap = el("div", "hud-gauge");
    const r = 34, c = 2 * Math.PI * r;
    const s = svg("svg", { viewBox: "0 0 90 90", class: "hud-gauge-svg" });
    s.append(svg("circle", { cx: 45, cy: 45, r, class: "g-track" }));
    const val = pct ?? 0;
    const arc = svg("circle", {
      cx: 45, cy: 45, r, class: `g-arc${val >= 90 ? " hot" : val >= 70 ? " warm" : ""}`,
      "stroke-dasharray": `${(c * val) / 100} ${c}`, transform: "rotate(-90 45 45)",
    });
    s.append(arc);
    const t = svg("text", { x: 45, y: 50, "text-anchor": "middle", class: "g-num" });
    t.textContent = pct === null ? "--" : `${Math.round(val)}%`;
    s.append(t);
    wrap.append(s, el("div", "hud-gauge-label", label), el("div", "hud-gauge-reset", reset));
    return wrap;
  }

  function drawUsage() {
    usageP.body.replaceChildren();
    const u = snap.usage;
    const row = el("div", "hud-gauges");
    const windows = u?.windows ?? [];
    if (!windows.length) {
      row.append(gauge("5-hour", null, "not measured yet"), gauge("7-day", null, ""));
    }
    for (const w of windows.slice(0, 2)) {
      const usable = w.utilization !== null && !w.expired;
      const reset = w.resets_at ? "resets " + new Date(w.resets_at * 1000).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) : "";
      row.append(gauge(w.label, usable ? (w.utilization as number) : null, reset));
    }
    usageP.body.append(row);
    usageP.count.textContent = u?.measured ? (u.stale ? "stale" : "live") : "";
  }

  function drawRuns() {
    runsP.body.replaceChildren();
    const rows = [...snap.runs].sort((a, b) => b.created_at - a.created_at).slice(0, 6);
    const active = rows.filter((r) => r.status === "running" || r.status === "queued").length;
    runsP.count.textContent = active ? `${active} active` : String(snap.runs.length);
    if (!rows.length) runsP.body.append(el("div", "hud-empty", "No runs yet. Ask him to build something."));
    for (const r of rows) {
      const row = el("div", `hud-run ${r.status}`);
      const head = el("div", "hud-row-head");
      head.append(el("span", "hud-row-name", r.project_name), el("span", `hud-pill run-${r.status}`, r.status.replace("_", " ")));
      row.append(head, el("div", "hud-row-text", clip(r.summary || r.prompt, 80)),
        el("div", "hud-row-meta", ago(r.started_at ?? r.created_at)));
      runsP.body.append(row);
    }
  }

  function drawStats() {
    statProjects.textContent = String(snap.projects.length);
    statLive.textContent = String(snap.sessions.filter((s) => s.state === "working" || s.state === "needs_you" || s.state === "idle").length);
    const needs = snap.sessions.filter((s) => s.state === "needs_you").length;
    statNeeds.textContent = String(needs);
    root.classList.toggle("has-alert", needs > 0);
  }

  // ── project card ───────────────────────────────────────────────────────
  async function select(name: string, x: number, y: number) {
    if (selected === name) { selected = null; card.hidden = true; drawNetwork(); return; }
    selected = name;
    drawNetwork();
    const g = geometry();
    card.style.left = `${Math.min(Math.max(x + (x > g.cx ? -320 : 40), 16), g.w - 316)}px`;
    card.style.top = `${Math.min(Math.max(y - 60, 80), g.h - 300)}px`;
    card.replaceChildren(el("div", "hud-card-title", name), el("div", "hud-empty", "Reading…"));
    card.hidden = false;
    let d: ProjectDetail | null = null;
    try {
      d = DEMO ? demoData().details[name] ?? null : await getProjectDetail(name);
    } catch { d = null; }
    if (selected !== name) return;
    card.replaceChildren();
    const close = el("button", "hud-card-close", "×");
    close.type = "button";
    close.addEventListener("click", () => { selected = null; card.hidden = true; drawNetwork(); });
    card.append(close, el("div", "hud-card-title", name));
    if (!d) { card.append(el("div", "hud-empty", "No detail for this project.")); return; }
    if (d.repo?.headline) card.append(el("div", "hud-card-head", clip(d.repo.headline, 140)));
    const prog = d.build?.progress;
    if (prog && prog.total) {
      const bar = el("div", "hud-bar");
      const fill = el("i");
      fill.style.width = `${Math.round((prog.done / prog.total) * 100)}%`;
      bar.append(fill);
      card.append(el("div", "hud-card-label", `BUILD ${prog.done}/${prog.total}${prog.current_task ? " · " + clip(prog.current_task.title, 40) : ""}`), bar);
    }
    if (d.sessions?.length) {
      card.append(el("div", "hud-card-label", "SESSIONS"));
      for (const s of d.sessions.slice(0, 4)) {
        const r = el("div", "hud-row-head");
        r.append(el("span", "hud-row-name", clip(s.summary || s.title || s.voice_name, 34)), el("span", `hud-pill ${s.state}`, STATE_LABEL[s.state] ?? s.state));
        card.append(r);
      }
    }
    const run = d.runs?.[0] ?? d.latest_run;
    if (run) {
      card.append(el("div", "hud-card-label", "LATEST RUN"));
      const r = el("div", "hud-row-head");
      r.append(el("span", "hud-row-text", clip(run.summary || run.prompt, 70)), el("span", `hud-pill run-${run.status}`, run.status.replace("_", " ")));
      card.append(r);
    }
    card.append(el("div", "hud-card-hint", `Say: "Jarvis, how's ${name} getting on?"`));
  }

  // ── data ───────────────────────────────────────────────────────────────
  // Rebuild only what changed: replacing the network every poll restarts its
  // animations and can swallow a click on a node mid-rebuild.
  let lastSig = "";
  let lastSize = "";
  function redraw(force = false) {
    const size = `${window.innerWidth}x${window.innerHeight}`;
    const sig = JSON.stringify([snap, Math.floor(Date.now() / 60000)]);
    if (!force && sig === lastSig && size === lastSize) return;
    if (force || size !== lastSize) drawRings();
    lastSig = sig;
    lastSize = size;
    drawNetwork();
    drawSessions();
    drawUsage();
    drawRuns();
    drawStats();
  }

  async function refresh() {
    if (DEMO) {
      const d = demoData();
      snap = { sessions: d.sessions, projects: d.projects, usage: d.usage, runs: d.runs };
      setLink(true);
      redraw();
      return;
    }
    const [sessions, projects, usage, runs] = await Promise.allSettled([
      listSessions(), listProjectViews(), getUsageLimits(), listRuns(30),
    ]);
    if (sessions.status === "fulfilled") snap.sessions = sessions.value.sessions;
    if (projects.status === "fulfilled") snap.projects = projects.value;
    if (usage.status === "fulfilled") snap.usage = usage.value;
    if (runs.status === "fulfilled") snap.runs = runs.value;
    setLink([sessions, projects, usage, runs].some((r) => r.status === "fulfilled"));
    redraw();
  }

  function setLink(ok: boolean) {
    link.textContent = ok ? "LINK OK" : "NO LINK";
    link.classList.toggle("down", !ok);
  }

  const STATE_TEXT: Record<HudState, string> = {
    idle: "standing by", listening: "listening", thinking: "thinking",
    speaking: "speaking", compacting: "reorganising",
  };
  function setState(s: HudState) {
    root.dataset.state = s;
    coreState.textContent = STATE_TEXT[s];
  }

  window.addEventListener("resize", () => {
    card.hidden = true;
    selected = null;
    redraw(true);
  });
  refresh();
  setInterval(refresh, POLL_MS);
  if (DEMO) for (const [who, text] of demoData().talk) who === "you" ? addUser(text) : addJarvis(text);

  return { setState, addUser, addJarvis, setLink };
}
