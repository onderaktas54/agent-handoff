// T3-style unified multi-agent chat document schema and budgeted portable handoff builder.

export type ModelEffortOption = {
  value: string
  label: string
  description?: string
}

export type UnifiedModelOption = {
  agent: string
  agentName: string
  modelId: string
  modelLabel: string
  description?: string
  efforts: ModelEffortOption[]
  defaultEffort: string
  available: boolean
  unavailableReason?: string
}

export type UnifiedChatToolActivity = {
  name: string
  state: string
}

export type UnifiedChatMessage = {
  id: string
  role: 'user' | 'assistant' | 'handoff'
  text: string
  createdAt: number
  agent?: string
  agentName?: string
  modelId?: string
  modelLabel?: string
  effort?: string
  fromLabel?: string
  toLabel?: string
  tools?: UnifiedChatToolActivity[]
}

export type UnifiedChatDocument = {
  version: 1
  id: string
  title: string
  workspaceId: string
  workspaceName: string
  workspacePath: string | null
  branch: string
  selectedAgent: string
  selectedModel: string
  selectedModelLabel: string
  selectedEffort: string
  activeAgent: string | null
  activeModel: string | null
  activeModelLabel: string | null
  activeEffort: string | null
  sessions: Record<string, string>
  messages: UnifiedChatMessage[]
}

export function sessionKey(agent: string, modelId: string): string {
  return `${agent}::${modelId || 'default'}`
}

export function formatSelectionLabel(
  agentName: string | null | undefined,
  modelLabel: string | null | undefined,
  effort?: string | null
): string {
  const parts: string[] = []
  if (agentName) parts.push(agentName)
  if (modelLabel && modelLabel.toLowerCase() !== (agentName ?? '').toLowerCase()) {
    parts.push(modelLabel)
  }
  const base = parts.join(' · ') || 'Agent'
  return effort && effort !== 'default' ? `${base} (${effort})` : base
}

export function needsContextHandoff(
  doc: Pick<UnifiedChatDocument, 'activeAgent' | 'activeModel' | 'messages'>,
  targetAgent: string,
  targetModel: string
): boolean {
  const hasConversation = doc.messages.some((m) => m.role === 'user' || m.role === 'assistant')
  if (!hasConversation) return false
  if (!doc.activeAgent) return true
  if (doc.activeAgent !== targetAgent) return true
  if ((doc.activeModel ?? '') !== (targetModel ?? '')) return true
  return false
}

export function createEmptyChatDocument(params: {
  id: string
  title?: string
  workspaceId: string
  workspaceName: string
  workspacePath: string | null
  branch: string
  agent: string
  modelId: string
  modelLabel: string
  effort: string
  importedMessages?: UnifiedChatMessage[]
  activeAgent?: string | null
  activeModel?: string | null
  activeModelLabel?: string | null
  activeEffort?: string | null
  sessions?: Record<string, string>
}): UnifiedChatDocument {
  return {
    version: 1,
    id: params.id,
    title: params.title || 'Unified Multi-Agent Chat',
    workspaceId: params.workspaceId,
    workspaceName: params.workspaceName,
    workspacePath: params.workspacePath,
    branch: params.branch,
    selectedAgent: params.agent,
    selectedModel: params.modelId,
    selectedModelLabel: params.modelLabel,
    selectedEffort: params.effort,
    activeAgent: params.activeAgent ?? null,
    activeModel: params.activeModel ?? null,
    activeModelLabel: params.activeModelLabel ?? null,
    activeEffort: params.activeEffort ?? null,
    sessions: params.sessions ?? {},
    messages: params.importedMessages ?? []
  }
}

export function parseChatDocument(raw: string): UnifiedChatDocument | null {
  try {
    const parsed = JSON.parse(raw) as Partial<UnifiedChatDocument>
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) return null
    return {
      version: 1,
      id: typeof parsed.id === 'string' ? parsed.id : `chat_${Date.now()}`,
      title: typeof parsed.title === 'string' ? parsed.title : 'Unified Chat',
      workspaceId: typeof parsed.workspaceId === 'string' ? parsed.workspaceId : '',
      workspaceName: typeof parsed.workspaceName === 'string' ? parsed.workspaceName : 'Workspace',
      workspacePath: typeof parsed.workspacePath === 'string' ? parsed.workspacePath : null,
      branch: typeof parsed.branch === 'string' ? parsed.branch : '',
      selectedAgent: typeof parsed.selectedAgent === 'string' ? parsed.selectedAgent : 'antigravity',
      selectedModel: typeof parsed.selectedModel === 'string' ? parsed.selectedModel : '',
      selectedModelLabel:
        typeof parsed.selectedModelLabel === 'string' ? parsed.selectedModelLabel : 'Default',
      selectedEffort: typeof parsed.selectedEffort === 'string' ? parsed.selectedEffort : '',
      activeAgent: typeof parsed.activeAgent === 'string' ? parsed.activeAgent : null,
      activeModel: typeof parsed.activeModel === 'string' ? parsed.activeModel : null,
      activeModelLabel:
        typeof parsed.activeModelLabel === 'string' ? parsed.activeModelLabel : null,
      activeEffort: typeof parsed.activeEffort === 'string' ? parsed.activeEffort : null,
      sessions:
        parsed.sessions && typeof parsed.sessions === 'object'
          ? (parsed.sessions as Record<string, string>)
          : {},
      messages: Array.isArray(parsed.messages) ? parsed.messages : []
    }
  } catch {
    return null
  }
}

function formatMessageTurn(msg: UnifiedChatMessage, index: number): string {
  if (msg.role === 'user') {
    return `### Turn ${index + 1} — User\n${msg.text.trim()}`
  }
  const by = formatSelectionLabel(msg.agentName ?? msg.agent, msg.modelLabel, msg.effort)
  const toolsLine =
    msg.tools && msg.tools.length > 0
      ? `\n_Tools used: ${msg.tools.map((t) => `${t.name}(${t.state})`).join(', ')}_`
      : ''
  return `### Turn ${index + 1} — Assistant (${by})\n${msg.text.trim()}${toolsLine}`
}

/**
 * Builds a T3-Code-style budgeted portable context handoff prompt (~16k token cap = ~48,000 chars).
 * Prioritizes the original user goal and the newest turns, and references the full thread file on disk
 * so the target agent can inspect older messages on demand.
 */
export function buildPortableHandoffPrompt(params: {
  doc: UnifiedChatDocument
  nextUserMessage: string
  fromLabel: string
  toLabel: string
  threadFilePath?: string | null
  maxChars?: number
}): { prompt: string; includedTurns: number; omittedTurns: number } {
  const maxChars = params.maxChars ?? 48_000
  const turns = params.doc.messages.filter(
    (m) => (m.role === 'user' || m.role === 'assistant') && m.text.trim().length > 0
  )

  const headerLines = [
    '# Seamless Context Handoff (Same Conversation Thread)',
    `- Switched: ${params.fromLabel} → ${params.toLabel}`,
    `- Workspace: ${params.doc.workspaceName}${params.doc.branch ? ` (branch: ${params.doc.branch})` : ''}`
  ]
  if (params.doc.workspacePath) {
    headerLines.push(`- Path: ${params.doc.workspacePath}`)
  }
  if (params.threadFilePath) {
    headerLines.push(
      `- Full thread archive on disk: \`${params.threadFilePath}\` (read this file if you need earlier turns omitted for budget)`
    )
  }

  const footer = [
    '',
    '## Current User Message (Respond Directly to This)',
    params.nextUserMessage.trim(),
    '',
    'Continue seamlessly in the same conversation without repeating already completed work. Ground yourself in current files on disk if needed.'
  ].join('\n')

  const header = headerLines.join('\n')
  const available = Math.max(1000, maxChars - header.length - footer.length - 250)

  if (turns.length === 0) {
    return {
      prompt: `${header}${footer}`,
      includedTurns: 0,
      omittedTurns: 0
    }
  }

  // Always preserve the first user turn (original goal) if it fits, then pack newest turns backwards.
  const firstUserIdx = turns.findIndex((t) => t.role === 'user')
  const selectedIndices = new Set<number>()
  let usedChars = 0

  if (firstUserIdx >= 0) {
    const firstBlock = formatMessageTurn(turns[firstUserIdx], firstUserIdx)
    if (firstBlock.length <= Math.floor(available * 0.35)) {
      selectedIndices.add(firstUserIdx)
      usedChars += firstBlock.length + 2
    }
  }

  for (let i = turns.length - 1; i >= 0; i--) {
    if (selectedIndices.has(i)) continue
    const block = formatMessageTurn(turns[i], i)
    if (usedChars + block.length + 2 <= available) {
      selectedIndices.add(i)
      usedChars += block.length + 2
    } else if (selectedIndices.size === 0) {
      // Even if a single newest message exceeds budget, keep its tail.
      selectedIndices.add(i)
      break
    } else {
      break
    }
  }

  const ordered = Array.from(selectedIndices).sort((a, b) => a - b)
  const historyBlocks: string[] = []
  let prev = -1
  for (const idx of ordered) {
    if (prev >= 0 && idx > prev + 1) {
      const skipped = idx - prev - 1
      historyBlocks.push(
        `> …(${skipped} earlier turn${skipped === 1 ? '' : 's'} omitted to fit context budget${
          params.threadFilePath ? `; full history in ${params.threadFilePath}` : ''
        })…`
      )
    }
    const block = formatMessageTurn(turns[idx], idx)
    historyBlocks.push(block.length > available ? block.slice(-available) : block)
    prev = idx
  }

  const omittedTurns = turns.length - ordered.length
  const prompt = [
    header,
    '',
    '## Conversation History So Far',
    historyBlocks.join('\n\n'),
    footer
  ].join('\n')

  return {
    prompt,
    includedTurns: ordered.length,
    omittedTurns
  }
}
