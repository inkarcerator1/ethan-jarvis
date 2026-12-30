/**
 * Fictional sample data for the HUD, shown only at `/?demo`. Every project,
 * prompt and figure here is invented, the same rule as the README's
 * screenshots, so the layout can be seen before any real work exists.
 */

import type {
  SessionRow, ProjectListItem, UsageSnapshot, RunRow, ProjectDetail,
} from "./dashboard/api";

const now = () => Date.now() / 1000;

function run(project: string, prompt: string, status: RunRow["status"], minsAgo: number): RunRow {
  return {
    id: `demo-${project}-${minsAgo}`, project_name: project, project_path: `~/Projects/${project}`,
    prompt, origin: "voice", status, resume_from: null, result_text: "", summary: "", error: "",
    exit_code: null, pid: null, cost_usd: 0, input_tokens: 0, output_tokens: 0,
    cache_read_tokens: 0, cache_creation_tokens: 0, num_turns: 0, model: "sonnet",
    created_at: now() - minsAgo * 60, started_at: now() - minsAgo * 60, ended_at: null,
  };
}

function project(name: string, sessions: number, live: number, needs: number,
                 active: boolean, minsAgo: number): ProjectListItem {
  return {
    name, primary_path: `~/Projects/${name}`, paths: [`~/Projects/${name}`],
    directory_exists: true, session_count: sessions, live_session_count: live,
    needs_you_count: needs, active, last_activity: now() - minsAgo * 60, latest_run: null,
  } as unknown as ProjectListItem;
}

function session(name: string, proj: string, state: SessionRow["state"], summary: string,
                 minsAgo: number, needs: string | null = null): SessionRow {
  return {
    session_id: `demo-${name}`, voice_name: name, roster_name: name, project: proj,
    cwd: `~/Projects/${proj}`, state, needs, needs_a_human_hand: state === "needs_you",
    title: null, summary, last_prompt: summary, last_text: null, recent_tools: [],
    started: now() - minsAgo * 60 - 600, since: now() - minsAgo * 60, origin: "terminal",
    steerable: true, pids: [], primary_pid: null,
  } as unknown as SessionRow;
}

export function demoData() {
  const runs = [
    run("orbit-api", "Add rate limiting to the public endpoints", "running", 6),
    run("lumen-app", "Build the onboarding flow from the spec", "running", 14),
    run("ledger", "Fix the CSV import rounding bug", "succeeded", 52),
    run("harbor-site", "Rewrite the pricing page copy", "failed", 95),
    run("notes-sync", "Upgrade to the new storage SDK", "succeeded", 180),
  ];
  const projects = [
    project("orbit-api", 4, 2, 0, true, 2),
    project("lumen-app", 3, 1, 1, true, 1),
    project("ledger", 2, 1, 0, false, 40),
    project("harbor-site", 2, 0, 0, false, 95),
    project("notes-sync", 1, 0, 0, false, 180),
    project("pixel-forge", 1, 1, 0, false, 12),
    project("atlas-docs", 1, 0, 0, false, 600),
  ];
  const sessions = [
    session("lumen-1", "lumen-app", "needs_you", "Onboarding screens", 3,
      "Permission prompt: allow running `npm test`?"),
    session("orbit-1", "orbit-api", "working", "Rate limiting middleware", 1),
    session("orbit-2", "orbit-api", "working", "Load test for the limiter", 4),
    session("pixel-1", "pixel-forge", "idle", "Sprite export settings", 12),
    session("ledger-1", "ledger", "idle", "CSV import rounding", 40),
  ];
  const usage = {
    measured: true, observed_at: now() - 120, age_sec: 120, stale: false,
    stale_after_sec: 900, status: "allowed",
    windows: [
      { key: "five_hour", label: "5-hour", utilization: 38, resets_at: now() + 2.5 * 3600,
        status: "allowed", observed_at: now() - 120, age_sec: 120, stale: false, expired: false },
      { key: "seven_day", label: "7-day", utilization: 71, resets_at: now() + 3 * 86400,
        status: "allowed", observed_at: now() - 120, age_sec: 120, stale: false, expired: false },
    ],
  } as unknown as UsageSnapshot;
  const details: Record<string, ProjectDetail> = {};
  for (const p of projects) {
    details[p.name] = {
      ...p,
      sessions: sessions.filter((s) => s.project === p.name),
      runs: runs.filter((r) => r.project_name === p.name),
      repo: { exists: true, headline: `${p.name}: a TypeScript project, 42 files, last commit today`, body: "" },
      build: p.name === "lumen-app"
        ? { has_spec: true, has_plan: true, progress: { total: 9, done: 5, finished: false,
            current_task: { number: 6, title: "Welcome screen animations", steps_done: 1, steps_total: 4, done: false },
            tasks: [] } }
        : { has_spec: false, has_plan: false, progress: null },
    } as ProjectDetail;
  }
  const talk: [string, string][] = [
    ["you", "Jarvis, what needs me?"],
    ["jarvis", "Lumen's onboarding session is waiting on a permission prompt, sir. Orbit is mid-way through rate limiting."],
    ["you", "Let it run the tests."],
    ["jarvis", "Done. Tests are running."],
  ];
  return { runs, projects, sessions, usage, details, talk };
}
