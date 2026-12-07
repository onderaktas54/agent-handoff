# Agent Handoff for Orca

![Agent Handoff Cover](./cover.png)

Hand off conversations, workspace state, and recent terminal context between coding agents in **Orca** in one click.

Supports **9 coding agents**: **Antigravity (Gemini / Claude)**, **Claude Code**, **Codex**, **DeepSeek Harness**, **Gemini CLI**, **OpenCode**, **Cursor Agent**, **Kiro**, and **Pi**.

---

## Features

- **Native In-Chat ACP Multiplexer Bridge (Zero Extra Tabs — True T3-Style!)** — Injects **Codex** (`GPT-6.2-Astra`, `GPT-6.2-Sol`, `GPT-6.1 Terra`, `GPT-6-Astra`) and **DeepSeek Harness** (`V4-Pro`, `V4.1-Flash`, `V4.1 Flash Uncensored`) directly into Orca's **native Antigravity model dropdown**. Switch models mid-conversation right in Orca's native composer — zero new tabs open, replies stream directly into the exact same chat bubble with automatic `⇄ Context handoff` continuity. Install / uninstall anytime via [`bin/install-acp-bridge.ps1`](./bin/install-acp-bridge.ps1) and [`bin/uninstall-acp-bridge.ps1`](./bin/uninstall-acp-bridge.ps1).
- **T3-Style Unified Multi-Agent Chat (`Mod+Shift+U`)** — Open a full center-pane `.handoff-chat` tab and stay in **one continuous conversation** while switching between **Antigravity** (`Gemini 4 Neon`, `Claude Opus 5.5`, ...), **Codex** (`GPT-6.2-Astra`, `GPT-6.2-Sol`), **DeepSeek Harness**, **Claude Code**, and **OpenCode** mid-thread. Changing the model/provider shows a `⇄ Context handoff pending` banner and automatically packages a budgeted portable handoff (~16k token cap) to the new agent on your next message — using your existing Orca agent logins with zero extra API keys.
- **1-Click Agent Handoff Sidebar Panel** — Choose any live agent, past session, or workspace-only context; select a target agent and handoff mode (*Continue Task*, *Code Review*, *Debug & Unblock*, *Plan Next Steps*); and launch with a structured Markdown brief.
- **Live Prompt Preview** — Expand **Preview Handoff Brief** before launching to inspect the exact Markdown prompt, character count, and terminal capture status (including real captured terminal lines via `Refresh Preview`).
- **Quick & Custom Note Templates** — Apply built-in instruction presets (*Finish & Verify Tests*, *Root-Cause Fix*, *Diff & Regression Review*, *Summarize & Plan Next*) or save, reuse, and delete your own custom handoff note templates in plugin storage.
- **Automatic Terminal Capture with Clean Fallback** — Reads recent lines from the source agent's terminal and strips CSI/OSC ANSI escape sequences and carriage-return overwrites. When no live terminal exists (structured chat, past session, workspace-only handoff, or closed terminal), it falls back cleanly to a workspace/session brief without failing.
- **Quick Handoff Command & Live Status Bar (`Mod+Shift+H`)** — Trigger a one-step handoff to your default target agent from the status bar item or command palette, plus `Resume Latest Agent Session`.
- **Sessions Browser & Persistent Handoff History** — Monitor running agents, browse recent sessions in the focused workspace, resume stopped sessions directly, or re-run and focus past handoffs.

---

## Installation

### From GitHub (Orca CLI)

```bash
orca plugin install https://github.com/onderaktas54/agent-handoff
```

Because Agent Handoff runs a `trusted-worker` to read workspace context and launch agents, Orca will display its requested capabilities and ask for explicit approval before enabling it:

```bash
orca plugin enable onderaktas54.agent-handoff --approve
```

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

## Usage

### Sidebar Panel (`Agent Handoff`)

1. Focus any workspace in Orca and open **Agent Handoff** in the right sidebar (`orca plugin open local.agent-handoff`).
2. **Handoff tab**:
   - **From conversation**: Keep `Auto (active agent in workspace)`, pick a specific live agent or past session, or choose `Workspace context only`.
   - **Hand off to agent**: Pick any of the 9 supported target agents.
   - **Handoff mode**: Choose `Continue Task`, `Code Review`, `Debug & Unblock`, or `Plan Next Steps`.
   - **Quick note template / Next instruction**: Optionally insert a built-in preset or custom saved template, edit your instruction (`Ctrl/Cmd+Enter` submits), or expand **Custom Note Templates** to save reusable notes.
   - **Attach recent terminal output**: Toggle terminal log capture on or off. If no terminal is available, a clean workspace/session brief is sent automatically.
   - **Preview Handoff Brief**: Expand to inspect the generated Markdown prompt before launching.
   - Click **Hand Off to \<Agent\>** to launch and focus the target agent.
3. **Sessions tab**:
   - View **Active Agents** (status badge, relative time, `Hand Off From Here`, `Focus`) and **Recent Sessions** (`Hand Off`, `Resume` / `Open`).
4. **History tab**:
   - Review up to 25 recent handoffs, click **Reuse** to preload the form, **Focus** to jump to the launched pane, or **Clear** to reset history.

### Commands & Keybindings

| Command | Shortcut | Description |
| --- | --- | --- |
| `Agent Handoff: New Unified Multi-Agent Chat` | `Mod+Shift+U` | Opens a T3-style `.handoff-chat` tab in Orca's center pane where you can switch agents & models mid-conversation with automatic context handoff. |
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

- `workspace:read` / `workspace:write` — Read focused workspace metadata/terminals and focus launched agent panes.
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
- [`src/protocol.ts`](./src/protocol.ts) — Shared TypeScript types and panel ↔ worker RPC contract.
- [`src/handoff.ts`](./src/handoff.ts) — Agent catalog, handoff modes, built-in note templates, ANSI stripping, and prompt formatter.
- [`src/worker.ts`](./src/worker.ts) — Background worker handling snapshots, prompt preview, handoff execution, terminal fallback, custom templates, session resume, commands, and status bar updates.
- [`src/panel.tsx`](./src/panel.tsx) — Native Orca declarative components sidebar UI.
- [`src/panel.check.ts`](./src/panel.check.ts) — Panel render scenarios (`noWorkspace`, `noTerminalWorkspace`, `activeWorkspace`).
- [`src/worker.test.ts`](./src/worker.test.ts) & [`src/panel.test.tsx`](./src/panel.test.tsx) — Unit and integration test suite.

---

## License

[MIT](./LICENSE) © 2026 Onder Aktas
