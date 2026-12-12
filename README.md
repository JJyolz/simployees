<h1 align="center">Simployees</h1>

<h3 align="center">Virtual employees. Real work.</h3>

<p align="center">
  Build a company of AI employees on your own computer. Hire them, hand them goals, and watch them plan, code,
  review and ship together in a living office.
</p>

<p align="center">
  <img alt="Windows 11" src="https://img.shields.io/badge/Windows-11-0f0f0f?labelColor=1a1a1a">
  <img alt="Node 24+" src="https://img.shields.io/badge/Node-24%2B-dafa9c?labelColor=1a1a1a">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-dafa9c?labelColor=1a1a1a">
  <img alt="MIT License" src="https://img.shields.io/badge/license-MIT-dafa9c?labelColor=1a1a1a">
  <img alt="Runs locally" src="https://img.shields.io/badge/runs-100%25%20local-dafa9c?labelColor=1a1a1a">
</p>

<p align="center">
  <img src=".github/assets/headquarters.png" alt="The Simployees headquarters: an isometric office where AI employees work, talk and meet" width="900">
</p>

---

## Contents

- [Why Simployees](#why-simployees)
- [Features](#features)
- [Screenshots](#screenshots)
- [Quick start](#quick-start)
- [How it works](#how-it-works)
- [AI providers](#ai-providers)
- [Security](#security-by-design)
- [User guide](#user-guide)
- [Troubleshooting](#troubleshooting)
- [FAQ](#faq)
- [Roadmap](#roadmap)
- [For developers](#for-developers)
- [Contributing](#contributing)
- [Technical reference](#technical-reference)
- [License](#license)

---

## Why Simployees

AI agents are powerful on their own. Simployees turns them into a team.

You are the CEO. Every employee is a real, independent AI agent with a role, instructions, memory, permissions and
a desk of its own. They message each other, split up work, write and test code in your git projects, review each
other, and bring the important decisions to you.

It all runs on your machine. The default brain is a local model through [Ollama](https://ollama.com): free, private
and offline.

## Features

**A living headquarters**
- An isometric office with department wings, a CEO suite, meeting rooms, lounges and a city skyline, by day or night.
- Employees walk to their desks, show what they are working on and talk in speech bubbles.
- **HQ Studio**: pick characters and desks, expand wings, and arrange the furniture, with a live preview.

**Real AI employees**
- **Hire in seconds**: quick hire, 15 job templates, or **Hire with AI** from a one-line description.
- **Agent Studio**: role, instructions, model, department, manager, budget, permissions, autonomy, tools, memory and skills.
- Every employee runs its own agent session, with its own inbox, history, memory and metrics.

**Teamwork**
- Direct messages, channels, threads and @mentions; meetings with minutes and action items.
- Nine collaboration modes: **Team**, **Pipeline**, **Swarm**, **Meeting**, **Debate**, **Gauntlet**, **Research**,
  **Engineering** and **Custom**.
- Managers delegate, colleagues help each other, and tasks run in dependency order.

**Command from the top**
- Type a goal in plain words. Your **Chief of Staff** turns it into projects, tasks, owners, reviewers and budgets,
  ready for you to edit and dispatch.
- A **CEO inbox** for every decision, a **Command Center** for the whole company, and a **morning report**.
- Approve risky actions in one click, or press **Stop all** to halt everything instantly.

**Work you can trust**
- Real git projects: every coding employee gets their own worktree and branch; merges go through you.
- **Independent verification**: a task is done only when the server has proof (tests ran on the committed work) and
  a second employee has reviewed it.
- Automatic snapshots before every turn, and one-click rollback.

**Plus:** a company knowledge base, private memory per employee, a skills library with `SKILL.md` import, MCP tool
servers, analytics, export and import, a first-run wizard, and a demo company to explore before you hire.

## Screenshots

| | |
|---|---|
| <img src=".github/assets/headquarters-overview.png" alt="The whole headquarters with its department wings"> | <img src=".github/assets/command-center.png" alt="The Command Center with the company at a glance"> |
| **Headquarters**: the whole company at a glance | **Command Center**: who is working and what needs you |
| <img src=".github/assets/employee-profile.png" alt="An employee profile with tabs for live work, inbox, tasks, memory and permissions"> | <img src=".github/assets/communications.png" alt="Communications with the CEO inbox and department channels"> |
| **Employee profile**: live work, inbox, tasks, memory and permissions | **Communications**: every channel, plus your inbox |

<sub>Screenshots show the built-in demo company.</sub>

## Quick start

**Requirements:** Windows 11, [Node.js](https://nodejs.org) 24+, [Git](https://git-scm.com/download/win), and
[Ollama](https://ollama.com) with `qwen2.5:7b` for local employees.

```powershell
git clone https://github.com/JJyolz/simployees.git
cd simployees
npm run setup
```

`setup` checks your system, installs dependencies, builds the app and offers to download the local model. No admin
rights needed.

Then double-click **`Start Simployees.cmd`**. Simployees opens at http://127.0.0.1:4317.

The first-run wizard walks you through naming your company, choosing a provider, hiring your first employee and
connecting a project. Want a tour first? Choose **Explore the demo company**.

## How it works

```
 You (CEO) ──goal──▶ Chief of Staff ──plan──▶ you edit and dispatch
     ▲                                              │
     │ approvals · reports                          ▼
     │                              Employees (independent agent sessions)
     │                               message · delegate · meet · build · review
     │                                              │
     └──── Simployees server ◀──── every tool call: permissions · sandbox · approvals · budgets
```

1. A lightweight server runs on your machine.
2. Hiring is free. When work or a message arrives, the employee wakes up for a turn.
3. The employee's AI thinks and uses tools: messages, files, tests, commits.
4. Every tool call is checked against the employee's permissions; sensitive ones wait for your approval.
5. When a task is reported done, the server verifies the evidence before you sign off.
6. Everything is stored in one local database and streamed live to the office and dashboards.

## AI providers

| Provider | Setup |
|---|---|
| **Ollama** (default) | install Ollama and pull `qwen2.5:7b`, or any tool-capable model |
| **Claude Code** | sign in to your Claude Code, then **Settings → Providers → Connect CLI** |
| **Claude API** | start with `SIMPLOYEES_ENABLE_CLAUDE=1` and add your Anthropic API key in **Settings** |

Mix providers freely: pick the brain for each employee in the Agent Studio.

## Security by design

- **Local-first.** The server listens on 127.0.0.1 only, and every request needs your session token.
- **Sandboxed execution.** Every command an employee runs goes into a Windows AppContainer with no network, write
  access to its own workspace only, and full process-tree cleanup.
- **Least privilege.** Employees start on a Standard permission profile. Raising permissions always needs your
  confirmation; only you can approve, grant access or hire.
- **Verified identity.** Colleague messages are quoted and labelled, so no employee can pose as the CEO.
- **Secrets stay local.** API keys live in your data folder and are masked in every log.
- **Built-in limits.** Message budgets, per-thread reply limits, hourly caps, spending limits and loop detection.

## User guide

<details>
<summary><b>Your data and backups</b></summary>

Everything lives in the `data` folder (or `SIMPLOYEES_DATA_DIR`), which is never committed to git.

| File or folder | Contents |
|---|---|
| `live.db` | your company |
| `demo.db` | the demo company |
| `mode.json` | which company is open |
| `.local-token` | your browser's session token |
| `secrets.json` | your Anthropic API key, if added |
| `simployees.lock` | marks the running server |
| `workspaces/`, `worktrees/` | employee work folders |

To back up, stop Simployees and copy the `data` folder.
</details>

<details>
<summary><b>Hiring and the Agent Studio</b></summary>

- **+ Hire Agent**: a name, a role and a model. Templates prefill role, instructions, department and permissions.
- **Hire with AI**: describe who you need and review the proposed profile before hiring.
- **Studio**: every setting in one place, with a preview of the resulting permissions. Export, import, duplicate,
  pause, archive and delete from the same screen.
- **Employee profile**: Profile, Live, Inbox, History, Tasks, Files, Memory, Permissions, Usage, Errors and Metrics.
</details>

<details>
<summary><b>Messages, tasks and approvals</b></summary>

- **Message** an employee or **Assign** a task, and follow it in **Live activity**.
- Sensitive actions appear as **Approve / Deny** cards; **Later** keeps them in **Needs your decision**.
- Completed tasks show their evidence, verified by the server, ready for **Approve task**.
</details>

<details>
<summary><b>Projects, snapshots and rollback</b></summary>

Connect any local git repository in **Projects**. Each coding employee works in their own worktree and branch.
Merges run only after your approval and only when they are clean. Snapshots are taken before every turn, and
**Roll back** restores any of them after saving the current state.
</details>

<details>
<summary><b>Objectives, workflows and the Command Center</b></summary>

- Type a goal in the command bar. The Chief of Staff drafts owners, reviewers, dependencies and budgets, and
  recommends hires and skills for any gaps. Edit it, then dispatch.
- **Workflows → New workflow**: Team, Pipeline, Swarm, Meeting, Debate, Gauntlet, Research, Engineering or Custom.
  Each run has a message budget and a time limit.
- The **Command Center** and **CEO inbox** show who is working, what needs you and what failed.
</details>

<details>
<summary><b>Meetings, knowledge, skills and MCP</b></summary>

- Meetings run with a time and message limit and produce minutes; action items become tasks.
- A shared knowledge base plus private memory per employee, persisted across restarts.
- **Skills** are reusable instruction pages. Imported `SKILL.md` files are reviewed by you before assignment.
- **MCP servers** extend Claude employees with extra tools.
</details>

<details>
<summary><b>Budgets, stop and restart</b></summary>

- Monthly budgets per company, department and employee, plus per-task budgets.
- **Stop** and **Stop all** halt work instantly; stopped employees resume when you press **Resume session**, message
  them or assign them a task. **Pause** lets the current turn finish first.
- After a restart everything is where you left it: interrupted actions never run twice, and meetings and workflows
  resume on your command.
</details>

<details>
<summary><b>The demo company</b></summary>

**Settings → Company → Switch to demo** opens "Simployees Demo Co." with nine employees and simulated activity.
**Switch to live** takes you back to your company exactly as you left it.
</details>

<details>
<summary><b>Start options</b></summary>

- `scripts\start.cmd -NoBrowser` starts without opening the browser.
- Custom port or data folder (PowerShell): `$env:SIMPLOYEES_PORT = '4400'`, `$env:SIMPLOYEES_DATA_DIR = 'D:\simployees-data'`.
- The launcher rebuilds the app automatically after an update.
</details>

## Troubleshooting

Run `npm run doctor` for a full system check with a fix for every issue.

| Problem | Fix |
|---|---|
| Port 4317 is in use by another program | set `SIMPLOYEES_PORT` to a free port |
| "Already running on this data folder" after a crash | delete `data\simployees.lock` |
| Ollama shows as unavailable | start Ollama and run `ollama pull qwen2.5:7b` |

## FAQ

**Is it free?** Yes. With Ollama everything runs locally at no cost.

**Does my data leave my computer?** Only if you choose a cloud provider for an employee.

**Are the employees real AI agents?** Yes. Every employee is an independent agent session, and the office shows
what they are actually doing.

**Which model should I start with?** `qwen2.5:7b` runs well on a mid-range GPU. Larger models and Claude handle
bigger projects.

**Which platforms are supported?** Windows 11.

## Roadmap

- **Overnight mode**: unattended runs that end with a morning report.
- **Stronger results from small local models** on long, multi-step projects.
- **Live-verified Claude API provider.**

## For developers

TypeScript npm-workspaces monorepo: a Fastify server with `node:sqlite`, and a React web app with a PixiJS office.

| Command | What it does |
|---|---|
| `npm run setup` | doctor, `npm ci`, build, offer the model download |
| `npm run dev` | server + web with live reload at http://127.0.0.1:5173 |
| `npm run start` | server from source, serving the built web app |
| `npm run build` | build the web app |
| `npm test` | unit tests (all workspaces) |
| `npm run typecheck` | type check |
| `npm run e2e` | build, then Playwright browser tests (mock agents, temporary folders) |
| `npm run doctor` | environment checklist |

On Windows PowerShell, use `npm.cmd` if script execution is blocked.

| Path | What |
|---|---|
| `apps/server/src/` | server: `agent-loop/ api/ commands/ connectors/ db/ demo/ events/ git/ knowledge/ meetings/ messaging/ orchestrator/ org/ overnight/ projects/ runtime/ security/ skills/ tasks/ tools/ workflows/` |
| `apps/server/src/api/routes/` | every HTTP route |
| `apps/server/src/db/migrations/` | SQL migrations (never edit an existing one) |
| `apps/server/sandbox/SimployeesBox.cs` | the Windows sandbox, compiled with the `csc.exe` that ships with Windows |
| `apps/web/src/` | `components/` (shell, UI kit), `features/` (one folder per screen), `lib/`, `office/` (PixiJS HQ), `styles/tokens.css` |
| `packages/shared/src/` | ids, enums, event envelope, zod schemas, workflow and escalation rules |
| `scripts/` | setup, start, doctor, local benchmark and rehearsal, CLI trial driver |
| `tests/e2e/` | Playwright specs, fixtures and screenshots |

**Quality:** strict TypeScript, about 1,200 unit tests across server, web and shared, and 22 Playwright browser suites.

## Contributing

Contributions are welcome, from people and AI coding agents alike (`CLAUDE.md` and `AGENTS.md` point agents here).

- **Documentation lives in this README.** Update it in the same commit as your change.
- **One branch: `main`.** Commit small, tested steps. Before you start, run `git status -sb` and
  `git log -3 --oneline`. Never reset, force-checkout, clean or stash work you did not make.
- **Tests first:** write the failing test, watch it fail, then implement.
- Conventional commit messages. No secrets in code, logs, docs or events; logs go through `redact()`.
- Never run tests against a real `data` folder or port 4317. Use a temporary `SIMPLOYEES_DATA_DIR`.
- Keep the old-data fallbacks listed under Technical reference → *Upgrading from earlier builds*.
- UI follows Technical reference → *Design system*.

## Technical reference

<details>
<summary><b>Architecture</b></summary>

- One Fastify server (127.0.0.1 only) owns a `node:sqlite` database (Node 24, FTS5), an event bus streamed over
  WebSocket, and an orchestrator that runs one turn at a time per employee through a provider-independent
  `RuntimeAdapter` (`probe`, `runTurn`, capabilities; the UI shows only supported controls). All agent tools run on
  the server. The web app is React + Vite + Tailwind v4, PixiJS v8 for the office and React Flow for workflows. The
  server runs from TypeScript through `tsx` and serves the built web app; no Electron.
- **Adapters:** mock (tests), Ollama (`/api/chat` with tools; loopback URLs only), Claude API (`ClaudeSdkAdapter`,
  only with `SIMPLOYEES_ENABLE_CLAUDE=1`), Claude Code CLI (`ClaudeCodeCliAdapter`, `connectors/claudeCode/`) and the
  demo adapter. One shared contract suite (`apps/server/test/runtime/contract.ts`) covers mock, Ollama and Claude API.
- **Identity vs session:** employees are permanent; sessions start when work arrives.
- **Messaging:** tools are bound to the caller server-side. Idle recipients are activated; busy ones get the message
  at the next turn. Thread hop limits and budgets stop loops.
- **Activity visuals** come only from runtime events (tool name → activity). Walking is cosmetic.
- **Tasks:** `report_completion` moves a task to review or awaiting approval, never straight to completed.
- **Tool journal:** side-effecting tool calls are journaled (`tool_ops`), so recovery never repeats an effect.
- **Git:** worktrees at `<dataDir>/worktrees/<project>/<employee>` on branch `simployees/<name>-<id>`. Approved merges
  run `git merge --no-ff <recorded SHA>` only if the branch has not moved, the base branch is checked out and the tree
  is clean. Snapshots: `refs/simployees/snapshots/…`; rollback backups: `refs/simployees/backups/…`.
- **Chief of Staff:** `org/proposals.ts` (local model, structured output, one correction round from the server's
  checks, labelled fallback). Dispatch creates one run per project exactly once.
- **Overnight:** `overnight/service.ts`, `/api/overnight`; locked until a rehearsal passes.
- **Capabilities:** `GET /api/bootstrap` reports `capabilities`; the web app degrades safely when one is missing.
</details>

<details>
<summary><b>Security details</b></summary>

- **Sandbox:** `tools/workspace/sandbox.ts` + `sandbox/SimployeesBox.cs`. AppContainer with no capabilities (no
  network, not even loopback) inside a Job Object with memory and process limits; the whole process tree ends with
  the command. Only the workspace is writable, plus a private copy of Node is readable. A self-test must pass first
  (`GET /api/isolation` reports why not). Only Node and System32 programs run; git and npm are refused (the server
  commits through `commit_work`). Piped child processes cannot start inside the box. `SIMPLOYEES_BOX_DEBUG` prints internals.
- **Agent environment:** no forge, cloud or secret variables; empty global gitconfig and npmrc; no credential helper,
  askpass or ssh; hooks pointed at a never-created random folder; no signing.
- **Server-side git** uses the user's repository with hooks, fsmonitor and signing forced off; diffs use
  `--no-ext-diff --no-textconv`. Agents cannot create, move or switch branches.
- **What you approve is what runs:** `redact()` masks only registered secrets and high-confidence key formats; if
  masking changed an approval, its summary says so.
- **Untrusted text:** `security/untrusted.ts` quotes every line (`> `) of colleague text in inboxes (inside
  nonce-tagged fences), tasks, reviews, findings, meeting transcripts, knowledge hits and replayed tool results. Only
  the server writes label lines (`CEO (verified by Simployees)`, `Name (emp_…) (colleague)`, `System (Simployees)`);
  names may not contain them (`org/repo.ts`); permission checks enforce every action server-side.
- **Escalations:** any change that grants more power must send `confirmEscalation: true`, else
  `409 escalation_requires_confirmation` (`org/escalation.ts`).
- **MCP:** registry entries are never started by Simployees; Claude API employees get them after a per-turn re-check
  (`skills/mcp.ts`): no interpreters unless `allowInterpreter`, no shell characters, no private addresses unless
  `allowPrivate`. Each external tool call counts as risk `exec` and is audited.
- **Local only:** binds 127.0.0.1 and checks Host and Origin; the browser reads its token from
  `<meta name="simployees-token">` and sends `x-simployees-token`.
- **Secrets:** the Anthropic key only in `<dataDir>/secrets.json` (atomic write; on Windows it has the data folder's
  ACL) or `ANTHROPIC_API_KEY`; the API only reports whether one is configured.
</details>

<details>
<summary><b>Crash, stop and restart rules</b></summary>

- **One server per data folder:** `<dataDir>/simployees.lock` (`{pid, startedAt}`) is taken before the database
  opens; a stale lock is taken over. Startup failures are one plain sentence with the fix.
- **Boot recovery** (live and demo): sessions → `disconnected`, unfinished activations → `interrupted` (never re-run
  as they were), approvals a turn waited on → `expired`, meetings and workflows → paused, merge requests kept. Each
  active, non-manual, non-stopped employee with queued messages or assigned tasks then gets one new activation.
- **Stop / Stop all** cancel queued and running turns; the messages they took are cancelled. Only a CEO action wakes
  a stopped employee. A live/demo switch and Restart session return taken messages to the inbox instead.
- **Pause** lets a running turn finish. Retries never replay tools; a turn that ignores abort is released after 5 s.
- **Damaged settings fail closed:** a damaged limit takes its most restrictive value; `GET /api/settings` lists
  `damagedKeys`; saving repairs them.
</details>

<details>
<summary><b>Tasks, workflows and budgets</b></summary>

- **Verification:** `TaskService.verification`. A task that requires `test_result` only counts a real test run by
  the assignee on a tip containing every dependency commit (`task_commits`, `test_runs`). False claims, failed,
  stale or dirty runs, runs without tests and refused merges get `409 "The work is not verified: <reasons>"`.
- **Status moves** need an owner and evidence, for the CEO too.
- **Nudges:** `POST /api/tasks/:id/nudge`; three reminders without progress escalate to the CEO. The same tool call
  four times in a row ends the turn.
- **Workflows:** schema `packages/shared/src/workflows.ts`, engine `apps/server/src/workflows/engine.ts`, modes in
  `workflows/modes/`. Runs advance only on events. The budget counts tagged activations and messages.
- **Spending:** `orchestrator/spend.ts`. Company, department and employee budgets count paid spend per UTC month;
  task budgets count the task's lifetime. A paid turn reserves what is left and passes it to the provider as its
  per-turn cap; when nothing is left the turn is refused with the reason.
</details>

<details>
<summary><b>Claude integrations</b></summary>

**Claude API adapter** (`runtime/claude-sdk/`, Claude Agent SDK `query()`), off unless `SIMPLOYEES_ENABLE_CLAUDE=1`:
`tools: []` removes all built-ins; Simployees tools come through the in-process MCP server `simployees`
(`allowedTools` = `mcp__simployees__*`, `permissionMode: 'default'`), with `settingSources: []`, `strictMcpConfig`,
`CLAUDE_CONFIG_DIR=<dataDir>/claude` and `verbatimPrompts`. Sessions that do not use the API key are refused. A
passing live test (`SIMPLOYEES_LIVE_CLAUDE=1 npx vitest run test/runtime/claude.live.test.ts` in `apps/server`) writes
`<dataDir>/claude-live.json`.

**Claude Code CLI connector** (`connectors/claudeCode/`): the user's own signed-in Claude Code only decides; Simployees
runs every action through its own tool host. Each call uses `--print --restricted --safe-mode --tools ""
--strict-mcp-config --disable-slash-commands --no-session-persistence --output-format json --json-schema <schema>`, a
minimal environment (PATH = System32), a fresh empty folder and stdin. It is refused unless `claude auth status`
shows a first-party claude.ai plan sign-in. One call at a time, with input, output, call and time caps; a quota
answer pauses it. State: `%LOCALAPPDATA%\Simployees\machine` (or `SIMPLOYEES_MACHINE_DIR`). Errors shown to the user
are scrubbed of paths and e-mail addresses.
</details>

<details>
<summary><b>Design system</b></summary>

Values live in `apps/web/src/styles/tokens.css`. Never use a raw colour, size or duration in a component.

- **Palette:** `--bg` #0f0f0f, `--surface` #1a1a1a, `--ink` #f4f4f2, `--muted` #8f8f8f, `--line` white 9%,
  `--action` **#dafa9c** (one filled button per view, focus ring, current page), `--danger` #f26d6d. About 95%
  neutral; never violet.
- **Status colours** (always a dot and a label): idle, thinking, coding, reading, researching, testing, debugging,
  communicating, meeting, awaiting approval, blocked, rate limited, completed, failed, offline.
- **Type:** Host Grotesk + JetBrains Mono, self-hosted; scale 13/14/15/16/18/22/28; sentence case.
- **Shape and motion:** radius 4/6/8; controls 40 px; hover 150 ms, press 90 ms; only transform, opacity and colour
  move; reduced motion respected.
- **Components:** `components/ui/` (button, field, panel, dialog, chip, empty-state, toast); simulated work carries
  `SimulatedBadge`. Below 900 px the nav becomes an icon rail; no page scrolls sideways.
- **Copy:** plain words; buttons are a verb and an object.
- **Brand:** name and tagline in `lib/brand.ts`. The logo artwork is not part of this repository; `components/BrandMark.tsx`
  shows it when `apps/web/public/brand/simployees-mono.svg` is present, and a plain "S" otherwise.
</details>

<details>
<summary><b>Upgrading from earlier builds</b></summary>

Pre-release builds used an older internal name. A few places still read it so existing data keeps working; keep them:

| Fallback | Where | Why |
|---|---|---|
| an older build's lock file | `dataLock.ts` `LEGACY_LOCK_FILE` | an older build still running blocks a new one; a stale old lock is removed |
| old snapshot refs and commit authors | `git/service.ts` `LEGACY` | earlier snapshots can be rolled back; recovery adopts earlier commits |
| an employee's old branch | `git/worktrees.ts` `createWorktree` | a re-created worktree continues earlier work |
| old browser keys | `ApprovalToast.tsx`, `office/studio.ts` | saved "Later" approvals and HQ layouts are kept |
| old demo company name | `demo/seed.ts` | an old demo database is renamed, not seeded twice |
| old trust labels | `org/repo.ts` | still forbidden in employee names |

Environment variables use the `SIMPLOYEES_` prefix only. Migration `008_skills.sql` keeps one old comment because
migrations are never edited.
</details>

<details>
<summary><b>Testing notes and gotchas</b></summary>

- e2e ports: 4390 (main), 4392 (restart), 4393 (wizard; `SIMPLOYEES_E2E_WIZARD_PORT`). Run `m5-projects` last or
  alone: it deletes its temporary repository.
- **Mock mode** (tests only, refused in production): `SIMPLOYEES_TEST_PROVIDER=mock` + `SIMPLOYEES_MOCK_SCRIPT=<json>`
  with a throwaway `SIMPLOYEES_DATA_DIR`. Example: `tests/e2e/fixtures/two-agents.json`.
- **Live tests:** `SIMPLOYEES_LIVE_OLLAMA=1` (needs the model), `SIMPLOYEES_LIVE_CLAUDE=1` (needs a key, billed).
- Benchmark and rehearsal for the roadmap items: `scripts/local-bench/bench.mjs` and `rehearse.mjs`.
- `@simployees/shared` is consumed as TypeScript source. zod 4 fills defaults inside `.partial()`, so PATCH bodies go
  through `pickSent()`. Vite 7 is pinned for Vitest 3.
- In dev, `apps/web/simployees-token-plugin.ts` reads `data/.local-token`: start the server before Vite.
- A parallel test run on Windows can hit EPERM in a temp folder; rerun with `--maxWorkers=1`.
</details>

## Security

Please report vulnerabilities privately through GitHub's **Report a vulnerability** button on this repository's
Security tab, not in public issues.

## License

Simployees is released under the [MIT License](LICENSE).
