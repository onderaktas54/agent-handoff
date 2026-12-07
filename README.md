# Agent Handoff for Orca

![Agent Handoff Cover](./cover.png)

> **A note for the Orca community 🐋⚡**
>
> Live in-chat agent/model switching was just announced as **Coming Soon** in Orca `v1.4.295` — I had already built an early multi-agent handoff workflow and couldn't wait, so I'm sharing it for everyone else in the Orca community who wants seamless context handoffs today. **Everything for the Orca community!**

Hand off conversations, workspace state, and recent terminal context between coding agents (**Antigravity**, **Claude Code**, **Codex**, **DeepSeek Harness**, **Gemini CLI**, **OpenCode**, **Cursor**, **Kiro**, and **Pi**) using **Orca's official plugin APIs** — without modifying any external binaries or `PATH` shims.

---

## Features

- **Unified Multi-Agent Chat Tab (`Mod+Shift+U`)** — Open a center-pane `.handoff-chat` custom editor tab and stay in one continuous conversation while switching between installed Orca agents and models (`Gemini 4 Neon`, `Claude Opus 5.5`, `GPT-6.2-Astra`, `GPT-6.2-Sol`, `DeepSeek Harness`, `Claude`, `OpenCode`) mid-thread. Changing the model displays a `⇄ Context handoff pending` banner and automatically packages a budgeted (~16k token) handoff brief to the newly selected agent via Orca's official `orca agent` CLI — using your existing Orca logins with zero extra API keys.
- **1-Click Agent Handoff Sidebar Panel** — Choose any live agent, past session, or workspace-only context; select a target agent and handoff mode (*Continue Task*, *Code Review*, *Debug & Unblock*, *Plan Next Steps*); and launch with a structured Markdown brief.
- **Live Prompt Preview** — Expand **Preview Handoff Brief** before launching to inspect the exact Markdown prompt, character count, and terminal capture status (including real captured terminal lines via `Refresh Preview`).
- **Quick & Custom Note Templates** — Apply built-in instruction presets (*Finish & Verify Tests*, *Root-Cause Fix*, *Diff & Regression Review*, *Summarize & Plan Next*) or save, reuse, and delete your own custom handoff note templates in plugin storage.
- **Automatic Terminal Capture with Clean Fallback** — Reads recent lines from the source agent's terminal and strips CSI/OSC ANSI escape sequences and carriage-return overwrites. When no live terminal exists (structured chat, past session, workspace-only handoff, or closed terminal), it falls back cleanly to a workspace/session brief.
- **Quick Handoff Command & Live Status Bar (`Mod+Shift+H`)** — Trigger a one-step handoff to your default target agent from the status bar item or command palette, plus `Resume Latest Agent Session`.
- **Sessions Browser & Persistent Handoff History** — Monitor running agents, browse recent sessions in the focused workspace, resume stopped sessions directly, or re-run and focus past handoffs.

---

## Installation

### From Orca Community Plugins or GitHub (Orca CLI)

```bash
orca plugin install https://github.com/onderaktas54/agent-handoff
orca plugin enable onderaktas54.agent-handoff --approve
```

You can also install directly from **Settings → Plugins → Orca Community Plugins** inside Orca or via [onorca.dev/plugins/onderaktas54/agent-handoff](https://www.onorca.dev/plugins/onderaktas54/agent-handoff).

### Local Development Load

```bash
git clone https://github.com/onderaktas54/agent-handoff.git
cd agent-handoff
orca plugin dev load .
```

After reviewing the requested permissions and fingerprint shown by Orca, approve when ready:

```bash
orca plugin dev load . --approve
```

---

## Commands & Keybindings

| Command | Shortcut | Description |
| --- | --- | --- |
| `Agent Handoff: New Unified Multi-Agent Chat` | `Mod+Shift+U` | Opens a `.handoff-chat` multi-agent thread in Orca's center pane. |
| `Agent Handoff: Quick Handoff to Default Agent` | `Mod+Shift+H` | Picks the active non-target agent (or recent session / workspace fallback) and launches your default target agent. |
| `Agent Handoff: Resume Latest Agent Session` | — | Resumes the newest stopped (or latest) session for the focused workspace. |

---

## Settings

Configure defaults under **Settings → Plugins → Agent Handoff**:

| Setting | Key | Type | Default | Description |
| --- | --- | --- | --- | --- |
| **Default target agent** | `defaultTargetAgent` | `enum` | `antigravity` | Agent launched by Quick Handoff and pre-selected in the sidebar (`antigravity`, `claude`, `codex`, `dsh`, `gemini`, `opencode`, `cursor`, `kiro`, `pi`). |
| **Default handoff mode** | `defaultTemplate` | `enum` | `continue` | Default handoff directive (`continue`, `review`, `debug`, `plan`). |
| **Include terminal output** | `includeTerminalOutput` | `boolean` | `true` | Attach recent ANSI-cleaned lines from the source agent's terminal when available. |
| **Terminal context lines** | `terminalLines` | `integer` (`10–300`) | `80` | Maximum number of recent terminal lines attached to a handoff brief. |
| **Auto-focus launched agent** | `autoFocusLaunched` | `boolean` | `true` | Immediately focus the newly launched or resumed agent pane. |

---

## Permissions & Capabilities

Agent Handoff uses Orca's `trusted-worker` profile and declares only the capabilities required for its workflow:

- `workspace:read` / `workspace:write` — Read focused workspace metadata/terminals, open `.handoff-chat` tabs, and focus launched agent panes.
- `agent:read` / `agent:launch` — Observe agent status updates, launch target agents with a brief, and resume past sessions.
- `terminal:read` — Read recent lines from a source terminal when terminal capture is enabled.
- `history:read` — List past agent sessions in the focused workspace for handoff or resume.
- `notifications:show` — Show a desktop notification when a handoff completes.
- `storage:own` / `settings:own` — Persist handoff history, custom note templates, and plugin settings locally.

---

## Development & Verification

Requires Orca `>=1.4.259`.

```bash
orca plugin types .
orca plugin validate . --json
orca plugin test . --json
orca plugin check . --json
orca plugin inspect . --json
```

### Project Layout

- [`orca-plugin.json`](./orca-plugin.json) — Manifest, contributions, settings schema, capabilities, and marketplace assets (`icon.png`, `cover.png`).
- [`src/protocol.ts`](./src/protocol.ts) — Shared TypeScript types and panel/editor ↔ worker RPC contract.
- [`src/handoff.ts`](./src/handoff.ts) & [`src/chat-handoff.ts`](./src/chat-handoff.ts) — Agent catalog, note templates, ANSI cleanup, and T3-style budgeted handoff engine.
- [`src/orca-cli.ts`](./src/orca-cli.ts) & [`src/worker.ts`](./src/worker.ts) — Background worker handling snapshots, prompt preview, unified chat polling, handoffs, and status bar updates.
- [`src/panel.tsx`](./src/panel.tsx) & [`src/chat-editor.ts`](./src/chat-editor.ts) — Native Orca sidebar UI and `.handoff-chat` custom editor.
- [`src/worker.test.ts`](./src/worker.test.ts), [`src/panel.test.tsx`](./src/panel.test.tsx), [`src/chat-handoff.test.ts`](./src/chat-handoff.test.ts) — Automated test suite.

---

## License

[MIT](./LICENSE) © 2026 Onder Aktas
