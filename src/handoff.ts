// Pure handoff catalog, ANSI cleanup, note templates, and context-prompt formatting helpers.
import type {
  AgentId,
  HandoffTemplateId,
  NoteTemplate,
  TerminalCaptureStatus
} from './protocol'

export type AgentCatalogEntry = {
  id: AgentId
  label: string
  shortLabel: string
}

export const AGENT_CATALOG: readonly AgentCatalogEntry[] = [
  { id: 'antigravity', label: 'Antigravity (Gemini / Claude)', shortLabel: 'Antigravity' },
  { id: 'claude', label: 'Claude Code', shortLabel: 'Claude' },
  { id: 'codex', label: 'Codex', shortLabel: 'Codex' },
  { id: 'dsh', label: 'DeepSeek Harness', shortLabel: 'DeepSeek' },
  { id: 'gemini', label: 'Gemini CLI', shortLabel: 'Gemini CLI' },
  { id: 'opencode', label: 'OpenCode', shortLabel: 'OpenCode' },
  { id: 'cursor', label: 'Cursor Agent', shortLabel: 'Cursor' },
  { id: 'kiro', label: 'Kiro', shortLabel: 'Kiro' },
  { id: 'pi', label: 'Pi', shortLabel: 'Pi' }
] as const

export type HandoffTemplateEntry = {
  id: HandoffTemplateId
  label: string
  directive: string
}

export const HANDOFF_TEMPLATES: readonly HandoffTemplateEntry[] = [
  {
    id: 'continue',
    label: 'Continue Task',
    directive:
      'Pick up seamlessly where the previous agent left off. Inspect the workspace state (git status, recent edits, and relevant files) first, then continue the task without repeating completed work.'
  },
  {
    id: 'review',
    label: 'Code Review',
    directive:
      'Review the changes made by the previous agent in this workspace. Inspect git diff and modified files, identify bugs, regressions, or missing edge cases, and report concrete findings before making edits.'
  },
  {
    id: 'debug',
    label: 'Debug & Unblock',
    directive:
      'Diagnose what blocked the previous agent. Review the workspace files and recent terminal output below, pinpoint the root cause, and implement a verified fix.'
  },
  {
    id: 'plan',
    label: 'Plan Next Steps',
    directive:
      'Audit the current workspace state and the handoff context below, then propose a concise, actionable step-by-step plan before modifying any code.'
  }
] as const

export const BUILTIN_NOTE_TEMPLATES: readonly NoteTemplate[] = [
  {
    id: 'builtin:finish-verify',
    name: 'Finish & Verify Tests',
    body: 'Complete the remaining changes, run the relevant test suite and linters, and report any failures or edge cases.',
    builtIn: true
  },
  {
    id: 'builtin:root-cause',
    name: 'Root-Cause Fix',
    body: 'Reproduce the failure, pinpoint the root cause without guessing, apply a minimal fix, and add a regression test.',
    builtIn: true
  },
  {
    id: 'builtin:diff-review',
    name: 'Diff & Regression Review',
    body: 'Inspect git diff carefully for bugs, edge cases, type issues, and unintended side effects. List findings by severity before editing.',
    builtIn: true
  },
  {
    id: 'builtin:summarize-next',
    name: 'Summarize & Plan Next',
    body: 'Summarize what has been completed so far, highlight open questions or blockers, and propose the next 3 concrete steps.',
    builtIn: true
  }
] as const

export function describeTerminalStatus(
  status: TerminalCaptureStatus,
  attachedLines: number
): string {
  switch (status) {
    case 'attached':
      return `Attached ${attachedLines} line${attachedLines === 1 ? '' : 's'} of recent terminal output.`
    case 'disabled':
      return 'Terminal output capture disabled; launched with workspace & session brief.'
    case 'no-source-terminal':
      return 'No live source terminal; used clean workspace & session brief fallback.'
    case 'empty':
      return 'Source terminal had no recent output; used workspace & session brief fallback.'
    case 'unavailable':
      return 'Source terminal was unavailable; used workspace & session brief fallback.'
  }
}

const VALID_AGENT_IDS = new Set<string>(AGENT_CATALOG.map((entry) => entry.id))
const VALID_TEMPLATE_IDS = new Set<string>(HANDOFF_TEMPLATES.map((entry) => entry.id))

export function isAgentId(value: unknown): value is AgentId {
  return typeof value === 'string' && VALID_AGENT_IDS.has(value)
}

export function isTemplateId(value: unknown): value is HandoffTemplateId {
  return typeof value === 'string' && VALID_TEMPLATE_IDS.has(value)
}

export function agentLabel(agentId: string | null | undefined): string {
  if (!agentId) return 'Workspace'
  const match = AGENT_CATALOG.find((entry) => entry.id === agentId)
  return match ? match.shortLabel : agentId
}

export function templateEntry(id: HandoffTemplateId): HandoffTemplateEntry {
  return HANDOFF_TEMPLATES.find((entry) => entry.id === id) ?? HANDOFF_TEMPLATES[0]
}

// Strip ANSI CSI/OSC escape sequences and carriage-return overwrites from captured terminal lines.
const ANSI_PATTERN =
  // eslint-disable-next-line no-control-regex
  /\x1B(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1B]*(?:\x07|\x1B\\)|[@-Z\\-_])/g

export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, '').replace(/\r/g, '')
}

export function cleanTerminalExcerpt(lines: readonly string[], maxChars = 6000): string {
  const cleaned = lines
    .map((line) => stripAnsi(line).trimEnd())
    .filter((line, index, arr) => line.length > 0 || (index > 0 && arr[index - 1].length > 0))
  const joined = cleaned.join('\n').trim()
  if (joined.length <= maxChars) return joined
  return '…(earlier output trimmed)…\n' + joined.slice(-maxChars)
}

export type BuildPromptInput = {
  workspaceName: string
  branch: string
  workspacePath?: string | null
  sourceAgent?: string | null
  sourceTitle?: string | null
  sourceSessionId?: string | null
  targetAgent: AgentId
  template: HandoffTemplateId
  instruction?: string
  terminalLines?: readonly string[]
  terminalStatus?: TerminalCaptureStatus
}

export function buildHandoffPrompt(input: BuildPromptInput): {
  prompt: string
  attachedLines: number
} {
  const tpl = templateEntry(input.template)
  const meta: string[] = [
    `- Mode: ${tpl.label}`,
    `- Workspace: ${input.workspaceName}${input.branch ? ` (branch: ${input.branch})` : ''}`
  ]
  if (input.workspacePath) {
    meta.push(`- Path: ${input.workspacePath}`)
  }
  if (input.sourceAgent || input.sourceTitle) {
    const fromLabel = agentLabel(input.sourceAgent)
    const titlePart = input.sourceTitle ? ` — "${input.sourceTitle}"` : ''
    meta.push(`- Handed off from: ${fromLabel}${titlePart}`)
  }
  if (input.sourceSessionId) {
    meta.push(`- Source session ID: ${input.sourceSessionId}`)
  }
  meta.push(`- Target agent: ${agentLabel(input.targetAgent)}`)

  let attachedLines = 0
  let excerpt = ''
  if (input.terminalLines && input.terminalLines.length > 0) {
    excerpt = cleanTerminalExcerpt(input.terminalLines)
    if (excerpt.length > 0) {
      attachedLines = excerpt.split('\n').length
    }
  }

  if (attachedLines === 0 && input.terminalStatus) {
    if (input.terminalStatus === 'no-source-terminal') {
      meta.push(
        '- Terminal context: None (workspace/session handoff without a live terminal)'
      )
    } else if (input.terminalStatus === 'unavailable') {
      meta.push(
        '- Terminal context: Unavailable (source terminal closed or unreadable; rely on workspace files)'
      )
    } else if (input.terminalStatus === 'empty') {
      meta.push(
        '- Terminal context: Empty (no recent output captured; rely on workspace files)'
      )
    }
  }

  const sections: string[] = [
    '# Agent Handoff Brief',
    meta.join('\n'),
    '',
    '## Objective',
    tpl.directive
  ]

  const trimmedInstruction = (input.instruction ?? '').trim()
  if (trimmedInstruction.length > 0) {
    sections.push('', '## User Instructions', trimmedInstruction)
  }

  if (attachedLines > 0) {
    sections.push('', '## Recent Source Output', '```text', excerpt, '```')
  }

  sections.push(
    '',
    'Start by checking the current workspace state (`git status` / modified files) so your context is grounded in disk state before acting.'
  )

  return { prompt: sections.join('\n'), attachedLines }
}
