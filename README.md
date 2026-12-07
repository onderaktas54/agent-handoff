# Agent Handoff for Orca

![Agent Handoff Cover](./cover.png)

> **A note for the Orca community 🐋⚡**
>
> Live in-chat agent/model switching was just announced as **Coming Soon** in Orca `v1.4.295` — I had already built it and couldn't wait, so I'm releasing it right now for everyone else who's just as impatient as I am. **Everything for the Orca community!**

Switch between **Antigravity** (`Gemini 4 Neon`, `Claude Opus 5.5`), **Codex** (`GPT-6.2-Astra`, `GPT-6.2-Sol`, `GPT-6.1 Terra`, `GPT-6-Astra`), **DeepSeek Harness** (`V4-Pro`, `V4.1-Flash`, `V4.1 Flash Uncensored`), **Claude Code**, **Gemini CLI**, **OpenCode**, **Cursor**, **Kiro**, and **Pi** — either **directly inside Orca's native chat dropdown with zero extra tabs**, or via the **Orca plugin sidebar & unified chat tab**.

---

## What You Get

### 1. Native In-Chat ACP Multiplexer Bridge *(Zero Extra Tabs — True T3-Style!)*
Injects **Codex** and **DeepSeek Harness** models directly into Orca's **own native Antigravity model picker**:

- Stay in the **exact same native Orca chat** — zero extra tabs, zero custom chat UI.
- Pick `Codex · GPT-6.2-Astra`, `Codex · GPT-6.2-Sol`, `DeepSeek · V4-Pro`, `DeepSeek · V4.1-Flash`, or `DeepSeek · V4.1 Flash Uncensored` right from the native composer dropdown.
- Switching models mid-thread automatically runs a budgeted portable **`⇄ Context handoff`** (preserving your original goal + recent conversation history up to ~16k tokens), streams thinking/tool calls/replies directly into the same Orca chat bubble, and seamlessly hands context back when you switch to `Gemini 4 Neon` or `Claude Opus 5.5`.
- Works with Orca `v1.4.295`'s isolated per-chat Antigravity ACP servers, uses your existing local CLI logins (zero extra API keys), and can be enabled or reverted cleanly in 1 command.

### 2. Orca Plugin (Sidebar Panel, Unified `.handoff-chat` Tab & Commands)
- **Unified Multi-Agent Chat Tab (`Mod+Shift+U`)** — Center-pane `.handoff-chat` custom editor with a searchable model/effort picker, `⇄ Context handoff pending` banner, and auto-gitignored `.orca-handoff/` persistence.
- **1-Click Handoff Sidebar Panel** — Transfer context between any of 9 coding agents with 4 modes (*Continue Task*, *Code Review*, *Debug & Unblock*, *Plan Next Steps*), live Markdown **Prompt Preview**, **Quick & Custom Note Templates**, automatic **ANSI-cleaned terminal capture** with clean no-terminal fallback, **Sessions Browser**, and persistent **Handoff History**.
- **Quick Handoff (`Mod+Shift+H`) & Live Status Bar** — One-step handoff to your default agent plus `Resume Latest Agent Session`.

---

## Installation

### Part A — Install the Orca Plugin

```bash
orca plugin install https://github.com/onderaktas54/agent-handoff
orca plugin enable onderaktas54.agent-handoff --approve
```

*(Once indexed by `stablyai/orca-community-plugins`, it also appears directly under **Settings → Plugins → Orca Community Plugins** in Orca.)*

### Part B — Enable Native In-Chat Switching (Codex & DeepSeek inside Orca's Native Model Dropdown)

Clone the repository and run the 1-command reversible bridge installer:

```bash
git clone https://github.com/onderaktas54/agent-handoff.git
cd agent-handoff
node bin/setup-acp-bridge.mjs install
```

Then open a **new Antigravity chat** in Orca and click the bottom-right model picker — you'll see **Codex** and **DeepSeek** models right alongside `Gemini 4 Neon` and `Claude Opus 5.5`!

**Instant 1-command rollback** (restores your original `agy.cmd` backup cleanly — handy once Orca ships native in-chat switching):

```bash
node bin/setup-acp-bridge.mjs uninstall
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
- [`bin/handoff-acp.mjs`](./bin/handoff-acp.mjs) — Transparent ACP JSON-RPC multiplexer injecting Codex & DeepSeek into Orca's native Antigravity chat dropdown.
- [`bin/setup-acp-bridge.mjs`](./bin/setup-acp-bridge.mjs) — Reversible installer/uninstaller for the native ACP bridge (`install` / `uninstall`).
- [`src/protocol.ts`](./src/protocol.ts) — Shared TypeScript types and panel/editor ↔ worker RPC contract.
- [`src/handoff.ts`](./src/handoff.ts) & [`src/chat-handoff.ts`](./src/chat-handoff.ts) — Agent catalog, note templates, ANSI cleanup, and T3-style budgeted handoff engine.
- [`src/orca-cli.ts`](./src/orca-cli.ts) & [`src/worker.ts`](./src/worker.ts) — Background worker handling snapshots, prompt preview, unified chat polling, handoffs, and status bar updates.
- [`src/panel.tsx`](./src/panel.tsx) & [`src/chat-editor.ts`](./src/chat-editor.ts) — Native Orca sidebar UI and `.handoff-chat` custom editor.
- [`src/worker.test.ts`](./src/worker.test.ts), [`src/panel.test.tsx`](./src/panel.test.tsx), [`src/chat-handoff.test.ts`](./src/chat-handoff.test.ts) — Automated test suite.

---

## License

[MIT](./LICENSE) © 2026 Onder Aktas
