# Agent Handoff for Orca

Hand off conversations and workspace context between coding agents (**Antigravity**, **Claude Code**, **Codex**, **DeepSeek Harness**, **Gemini CLI**, **OpenCode**, **Cursor**, **Kiro**, and **Pi**) in one click.

## Features

- **1-Click Agent Handoff Sidebar Panel:** Pick any active agent or recent session in the focused workspace, choose a target agent and handoff mode (*Continue Task*, *Code Review*, *Debug & Unblock*, *Plan Next Steps*), optionally add next instructions, and launch with a structured context brief.
- **Automatic Terminal Context Capture:** Optionally captures and strips ANSI escape codes from the source agent's recent terminal output before passing it to the target agent.
- **Quick Handoff Command & Status Bar (`Mod+Shift+H`):** Trigger a handoff straight from the status bar or command palette using your preferred default target agent.
- **Session Browser & Resume:** View active agents and past sessions for the focused workspace, select any session as a handoff source, or resume a previous session directly.
- **Persistent Handoff History:** Re-use past handoff prompts or jump back to launched agent panes.

## Settings

Configure defaults under **Settings → Plugins → Agent Handoff**:

- **Default target agent** (default: `antigravity`)
- **Default handoff mode** (default: `continue`)
- **Include terminal output** (default: `true`)
- **Terminal context lines** (default: `80`)
- **Auto-focus launched agent** (default: `true`)

## Development

```bash
orca plugin types .
orca plugin test . --json
orca plugin check . --json
orca plugin validate . --json
orca plugin dev load . --json
```
