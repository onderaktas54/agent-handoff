// Agent Handoff worker: gathers workspace/session context, drives T3-style unified multi-agent
// chats via Orca's agent CLI, launches target agents, persists handoff history & custom note
// templates, and keeps the status bar & open panels in sync.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  buildPortableHandoffPrompt,
  createEmptyChatDocument,
  formatSelectionLabel,
  needsContextHandoff,
  sessionKey,
  type UnifiedChatMessage,
  type UnifiedModelOption
} from './chat-handoff'
import { AGENT_CATALOG, agentLabel, buildHandoffPrompt, isAgentId, isTemplateId } from './handoff'
import {
  extractLatestTurnFromEntries,
  fetchUnifiedModelCatalog,
  launchOrcaChatAgent,
  listOrcaAgents,
  pollChatUntilDone,
  readOrcaChat,
  sendOrcaChatMessage
} from './orca-cli'
import type {
  AgentId,
  ChatCatalogInput,
  ChatCatalogOutput,
  CreateUnifiedChatInput,
  CreateUnifiedChatOutput,
  DeleteNoteTemplateInput,
  DeleteNoteTemplateOutput,
  ExecuteHandoffInput,
  ExecuteHandoffOutput,
  HandoffRecord,
  HandoffSnapshot,
  ListActiveOrcaChatsOutput,
  LiveAgentInfo,
  NoteTemplate,
  PastSessionInfo,
  PluginSettings,
  PollUnifiedChatTurnInput,
  PollUnifiedChatTurnOutput,
  PreviewHandoffOutput,
  ResumeSessionInput,
  ResumeSessionOutput,
  SaveNoteTemplateInput,
  SaveNoteTemplateOutput,
  SendUnifiedChatTurnInput,
  SendUnifiedChatTurnOutput,
  StartUnifiedChatTurnOutput,
  TerminalCaptureStatus,
  WorkspaceSummary
} from './protocol'

const HISTORY_KEY = 'handoff.history.v1'
const NOTE_TEMPLATES_KEY = 'handoff.noteTemplates.v1'
const MAX_HISTORY = 25
const MAX_NOTE_TEMPLATES = 30
const MAX_TEMPLATE_NAME_LEN = 80
const MAX_TEMPLATE_BODY_LEN = 2000
const MODEL_CATALOG_TTL_MS = 5 * 60 * 1000

let cachedCatalog: { models: UnifiedModelOption[]; fetchedAt: number } | null = null

async function readSettings(orca: OrcaWorkerApi): Promise<PluginSettings> {
  const raw = await orca.settings.get()
  const defaultTargetAgent: AgentId = isAgentId(raw.defaultTargetAgent)
    ? raw.defaultTargetAgent
    : 'antigravity'
  const defaultTemplate = isTemplateId(raw.defaultTemplate) ? raw.defaultTemplate : 'continue'
  const includeTerminalOutput =
    typeof raw.includeTerminalOutput === 'boolean' ? raw.includeTerminalOutput : true
  const terminalLines =
    typeof raw.terminalLines === 'number' && Number.isFinite(raw.terminalLines)
      ? Math.max(10, Math.min(300, Math.round(raw.terminalLines)))
      : 80
  const autoFocusLaunched =
    typeof raw.autoFocusLaunched === 'boolean' ? raw.autoFocusLaunched : true

  return {
    defaultTargetAgent,
    defaultTemplate,
    includeTerminalOutput,
    terminalLines,
    autoFocusLaunched
  }
}

async function readHistory(orca: OrcaWorkerApi): Promise<HandoffRecord[]> {
  const value = await orca.storage.get(HISTORY_KEY)
  if (!Array.isArray(value)) return []
  return value.filter(
    (item): item is HandoffRecord =>
      typeof item === 'object' &&
      item !== null &&
      typeof (item as HandoffRecord).id === 'string' &&
      typeof (item as HandoffRecord).targetAgent === 'string'
  )
}

async function saveHistory(orca: OrcaWorkerApi, history: HandoffRecord[]): Promise<void> {
  await orca.storage.set(HISTORY_KEY, history.slice(0, MAX_HISTORY))
}

async function readNoteTemplates(orca: OrcaWorkerApi): Promise<NoteTemplate[]> {
  const value = await orca.storage.get(NOTE_TEMPLATES_KEY)
  if (!Array.isArray(value)) return []
  return value
    .filter(
      (item): item is NoteTemplate =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as NoteTemplate).id === 'string' &&
        typeof (item as NoteTemplate).name === 'string' &&
        typeof (item as NoteTemplate).body === 'string'
    )
    .map((item) => ({
      id: item.id,
      name: item.name.trim(),
      body: item.body.trim()
    }))
    .filter((item) => item.name.length > 0 && item.body.length > 0)
    .slice(0, MAX_NOTE_TEMPLATES)
}

async function saveNoteTemplates(orca: OrcaWorkerApi, templates: NoteTemplate[]): Promise<void> {
  await orca.storage.set(NOTE_TEMPLATES_KEY, templates.slice(0, MAX_NOTE_TEMPLATES))
}

type ResolvedWorkspace = {
  summary: WorkspaceSummary
  terminalCount: number
}

async function resolveFocusedWorkspaceWithMeta(
  orca: OrcaWorkerApi
): Promise<ResolvedWorkspace | null> {
  const ctx = await orca.host.call('workspace.readContext')
  if (!ctx?.workspaceId) return null

  let path: string | null = null
  let kind: 'worktree' | 'folder' | null = null
  try {
    const listed = await orca.host.call('workspace.list')
    const match = listed.workspaces.find((ws) => ws.id === ctx.workspaceId)
    if (match) {
      path = match.path
      kind = match.kind
    }
  } catch {
    // workspace.list is optional enrichment; context alone is sufficient.
  }

  return {
    summary: {
      id: ctx.workspaceId,
      name: ctx.displayName || ctx.workspaceId,
      branch: ctx.branch || '',
      path,
      kind
    },
    terminalCount: Array.isArray(ctx.terminals) ? ctx.terminals.length : 0
  }
}

async function resolveFocusedWorkspace(orca: OrcaWorkerApi): Promise<WorkspaceSummary | null> {
  const resolved = await resolveFocusedWorkspaceWithMeta(orca)
  return resolved ? resolved.summary : null
}

async function readLiveAgents(
  orca: OrcaWorkerApi,
  workspaceId: string | undefined
): Promise<LiveAgentInfo[]> {
  try {
    const result = await orca.host.call(
      'agents.list',
      workspaceId ? { workspaceId } : undefined
    )
    return result.agents.map((item) => ({
      terminalId: item.terminalId,
      title: item.title,
      agent: item.agent,
      state: item.state,
      stateStartedAt: item.stateStartedAt,
      sessionId: item.sessionId ?? null,
      taskTitle: item.task?.title ?? null
    }))
  } catch {
    return []
  }
}

async function readRecentSessions(
  orca: OrcaWorkerApi,
  workspaceId: string | undefined
): Promise<PastSessionInfo[]> {
  if (!orca.host.has('agent.listSessions')) return []
  try {
    const result = await orca.host.call('agent.listSessions', {
      ...(workspaceId ? { workspaceId } : {}),
      limit: 20
    })
    return result.sessions.map((item) => ({
      sessionId: item.sessionId,
      agent: item.agent,
      title: item.title,
      workspaceId: item.workspaceId,
      branch: item.branch,
      updatedAt: item.updatedAt,
      messageCount: item.messageCount,
      totalTokens: item.totalTokens,
      running: item.running
    }))
  } catch {
    return []
  }
}

async function buildSnapshot(orca: OrcaWorkerApi): Promise<HandoffSnapshot> {
  const [resolved, settings, history, customNoteTemplates] = await Promise.all([
    resolveFocusedWorkspaceWithMeta(orca),
    readSettings(orca),
    readHistory(orca),
    readNoteTemplates(orca)
  ])
  const workspace = resolved?.summary ?? null
  const [liveAgents, recentSessions] = await Promise.all([
    workspace ? readLiveAgents(orca, workspace.id) : Promise.resolve([]),
    workspace ? readRecentSessions(orca, workspace.id) : Promise.resolve([])
  ])
  const hasLiveTerminals =
    (resolved?.terminalCount ?? 0) > 0 || liveAgents.some((agent) => Boolean(agent.terminalId))

  return {
    workspace,
    liveAgents,
    recentSessions,
    settings,
    history,
    customNoteTemplates,
    hasLiveTerminals
  }
}

async function updateStatusBar(orca: OrcaWorkerApi): Promise<void> {
  try {
    const [workspace, settings] = await Promise.all([
      resolveFocusedWorkspace(orca),
      readSettings(orca)
    ])
    const agents = workspace ? await readLiveAgents(orca, workspace.id) : []
    const target = agentLabel(settings.defaultTargetAgent)
    const activeCount = agents.length
    const text = activeCount > 0 ? `Handoff → ${target} (${activeCount})` : `Handoff → ${target}`
    await orca.host.call('statusBar.update', {
      id: 'handoff-status',
      text,
      icon: 'agent',
      tone: activeCount > 0 ? 'accent' : 'neutral',
      tooltip: workspace
        ? `Quick handoff in ${workspace.name} to ${target} (Mod+Shift+H)`
        : `Focus a workspace to hand off to ${target}`
    })
  } catch {
    // Status bar updates are best-effort (e.g. non-desktop clients).
  }
}

async function resolveWorkspaceForInput(
  orca: OrcaWorkerApi,
  workspaceId: string
): Promise<{ workspaceName: string; branch: string; workspacePath: string | null }> {
  const focused = await resolveFocusedWorkspace(orca)
  if (focused && focused.id === workspaceId) {
    return {
      workspaceName: focused.name,
      branch: focused.branch,
      workspacePath: focused.path
    }
  }
  try {
    const listed = await orca.host.call('workspace.list')
    const match = listed.workspaces.find((ws) => ws.id === workspaceId)
    if (match) {
      return {
        workspaceName: match.name || workspaceId,
        branch: match.branch ?? '',
        workspacePath: match.path
      }
    }
  } catch {
    // Fallback to raw workspaceId when workspace.list is unavailable.
  }
  return { workspaceName: workspaceId, branch: '', workspacePath: null }
}

async function prepareHandoffBrief(
  orca: OrcaWorkerApi,
  input: ExecuteHandoffInput
): Promise<{
  settings: PluginSettings
  workspaceName: string
  branch: string
  workspacePath: string | null
  prompt: string
  attachedLines: number
  terminalStatus: TerminalCaptureStatus
}> {
  const [settings, wsMeta] = await Promise.all([
    readSettings(orca),
    resolveWorkspaceForInput(orca, input.workspaceId)
  ])

  const wantTerminal = input.includeTerminalOutput ?? settings.includeTerminalOutput
  let capturedLines: string[] = []
  let terminalStatus: TerminalCaptureStatus

  if (!wantTerminal) {
    terminalStatus = 'disabled'
  } else if (!input.sourceTerminalId) {
    terminalStatus = 'no-source-terminal'
  } else {
    try {
      const read = await orca.host.call('terminal.read', {
        terminalId: input.sourceTerminalId,
        maxLines: settings.terminalLines
      })
      capturedLines = Array.isArray(read?.lines) ? read.lines : []
      terminalStatus = capturedLines.length > 0 ? 'attached' : 'empty'
    } catch {
      // Source may be a structured chat or closed terminal; fall back cleanly without terminal lines.
      capturedLines = []
      terminalStatus = 'unavailable'
    }
  }

  let built = buildHandoffPrompt({
    workspaceName: wsMeta.workspaceName,
    branch: wsMeta.branch,
    workspacePath: wsMeta.workspacePath,
    sourceAgent: input.sourceAgent ?? null,
    sourceTitle: input.sourceTitle ?? null,
    sourceSessionId: input.sourceSessionId ?? null,
    targetAgent: input.targetAgent,
    template: input.template,
    instruction: input.instruction,
    terminalLines: capturedLines,
    terminalStatus
  })

  // If terminal lines existed in raw output but stripped down to empty/whitespace, mark status as 'empty'
  // and rebuild with the clean fallback note.
  if (terminalStatus === 'attached' && built.attachedLines === 0) {
    terminalStatus = 'empty'
    built = buildHandoffPrompt({
      workspaceName: wsMeta.workspaceName,
      branch: wsMeta.branch,
      workspacePath: wsMeta.workspacePath,
      sourceAgent: input.sourceAgent ?? null,
      sourceTitle: input.sourceTitle ?? null,
      sourceSessionId: input.sourceSessionId ?? null,
      targetAgent: input.targetAgent,
      template: input.template,
      instruction: input.instruction,
      terminalLines: [],
      terminalStatus
    })
  }

  return {
    settings,
    workspaceName: wsMeta.workspaceName,
    branch: wsMeta.branch,
    workspacePath: wsMeta.workspacePath,
    prompt: built.prompt,
    attachedLines: built.attachedLines,
    terminalStatus
  }
}

async function previewHandoff(
  orca: OrcaWorkerApi,
  input: ExecuteHandoffInput
): Promise<PreviewHandoffOutput> {
  const prepared = await prepareHandoffBrief(orca, input)
  return {
    prompt: prepared.prompt,
    attachedLines: prepared.attachedLines,
    terminalStatus: prepared.terminalStatus,
    charCount: prepared.prompt.length
  }
}

async function executeHandoff(
  orca: OrcaWorkerApi,
  input: ExecuteHandoffInput
): Promise<ExecuteHandoffOutput> {
  const { settings, workspaceName, branch, prompt, attachedLines, terminalStatus } =
    await prepareHandoffBrief(orca, input)

  const launched = await orca.host.call('agent.launch', {
    workspaceId: input.workspaceId,
    agent: input.targetAgent,
    prompt
  })
  const launchedTerminalId = launched?.terminalId ?? ''

  let focused = false
  if (settings.autoFocusLaunched && launchedTerminalId) {
    try {
      const res = await orca.host.call('terminal.focus', { terminalId: launchedTerminalId })
      focused = Boolean(res?.focused)
    } catch {
      // Focusing is best-effort (e.g., headless/non-desktop client or no terminal pane).
    }
  }

  const record: HandoffRecord = {
    id: `ho_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    createdAt: Date.now(),
    workspaceId: input.workspaceId,
    workspaceName,
    branch,
    sourceAgent: input.sourceAgent ?? null,
    sourceTitle: input.sourceTitle ?? null,
    sourceSessionId: input.sourceSessionId ?? null,
    targetAgent: input.targetAgent,
    template: input.template,
    instruction: (input.instruction ?? '').trim(),
    attachedTerminalLines: attachedLines,
    terminalStatus,
    launchedTerminalId
  }

  const history = [record, ...(await readHistory(orca))].slice(0, MAX_HISTORY)
  await saveHistory(orca, history)
  orca.panels.post('handoff.updated', { history })

  const fromName = agentLabel(record.sourceAgent)
  const toName = agentLabel(record.targetAgent)
  void orca.host
    .call('notifications.show', {
      title: `Handed off to ${toName}`,
      body: `${fromName} → ${toName} in ${workspaceName}`
    })
    .catch(() => {})

  void updateStatusBar(orca)

  return {
    record,
    terminalId: launchedTerminalId,
    focused,
    promptPreview: prompt.slice(0, 400),
    terminalStatus
  }
}

function fallbackCatalog(): UnifiedModelOption[] {
  return AGENT_CATALOG.map((entry) => ({
    agent: entry.id,
    agentName: entry.shortLabel,
    modelId: '',
    modelLabel: entry.label,
    efforts: [],
    defaultEffort: '',
    available: true
  }))
}

async function getModelCatalog(forceRefresh = false): Promise<ChatCatalogOutput> {
  if (
    !forceRefresh &&
    cachedCatalog &&
    Date.now() - cachedCatalog.fetchedAt < MODEL_CATALOG_TTL_MS
  ) {
    return cachedCatalog
  }
  try {
    const models = await fetchUnifiedModelCatalog()
    if (models.length > 0) {
      cachedCatalog = { models, fetchedAt: Date.now() }
      return cachedCatalog
    }
  } catch {
    // Fallback to static catalog when orca CLI is unavailable (e.g. offline test host).
  }
  return { models: fallbackCatalog(), fetchedAt: Date.now() }
}

async function createUnifiedChat(
  orca: OrcaWorkerApi,
  input?: CreateUnifiedChatInput
): Promise<CreateUnifiedChatOutput> {
  const [focused, settings] = await Promise.all([
    resolveFocusedWorkspace(orca),
    readSettings(orca)
  ])

  const workspaceId = input?.workspaceId || focused?.id || ''
  let workspaceName = workspaceId
  let workspacePath: string | null = null
  let branch = ''

  if (focused && focused.id === workspaceId) {
    workspaceName = focused.name
    workspacePath = focused.path
    branch = focused.branch
  } else if (workspaceId) {
    const resolved = await resolveWorkspaceForInput(orca, workspaceId)
    workspaceName = resolved.workspaceName
    workspacePath = resolved.workspacePath
    branch = resolved.branch
  }
  if (!workspaceId || !workspacePath) {
    throw new Error('Focus a local workspace in Orca before creating a Unified Multi-Agent Chat.')
  }

  const catalog = await getModelCatalog(false)
  const preferred =
    catalog.models.find((m) => m.agent === settings.defaultTargetAgent && m.available) ??
    catalog.models.find((m) => m.available) ??
    catalog.models[0]

  let importedMessages: UnifiedChatMessage[] = []
  let activeAgent: string | null = null
  let activeModel: string | null = null
  let activeModelLabel: string | null = null
  const sessions: Record<string, string> = {}

  if (input?.importOrcaSessionId) {
    try {
      const read = await readOrcaChat(input.importOrcaSessionId, 80)
      const importedAgent = read.agent || input.importAgent || 'antigravity'
      const importedAgentName = agentLabel(importedAgent)
      const now = Date.now()
      let idx = 0
      for (const entry of read.entries ?? []) {
        if (entry.kind === 'message' && (entry.role === 'user' || entry.role === 'assistant')) {
          const text = (entry.text ?? '').trim()
          if (!text) continue
          importedMessages.push({
            id: `imp_${now}_${idx++}`,
            role: entry.role === 'user' ? 'user' : 'assistant',
            text,
            createdAt: now - (80 - idx) * 1000,
            ...(entry.role === 'assistant'
              ? { agent: importedAgent, agentName: importedAgentName, modelLabel: importedAgentName }
              : {})
          })
        }
      }
      if (importedMessages.length > 0) {
        activeAgent = importedAgent
        activeModel = ''
        activeModelLabel = importedAgentName
        sessions[sessionKey(importedAgent, '')] = input.importOrcaSessionId
      }
    } catch {
      // If import fails, still create a clean unified chat tab.
    }
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const chatId = `uchat_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
  const dirRel = '.orca-handoff'
  const fileName = `chat-${stamp}.handoff-chat`
  const relPath = `${dirRel}/${fileName}`
  const dirAbs = join(workspacePath, dirRel)
  const absPath = join(dirAbs, fileName)

  await mkdir(dirAbs, { recursive: true })
  // Keep unified chat files out of git status automatically.
  try {
    await writeFile(join(dirAbs, '.gitignore'), '*\n', { flag: 'wx' })
  } catch {
    // .gitignore already exists
  }

  const doc = createEmptyChatDocument({
    id: chatId,
    title: input?.title || input?.importTitle || `Unified Chat · ${workspaceName}`,
    workspaceId,
    workspaceName,
    workspacePath,
    branch,
    agent: preferred?.agent ?? settings.defaultTargetAgent,
    modelId: preferred?.modelId ?? '',
    modelLabel: preferred?.modelLabel ?? agentLabel(settings.defaultTargetAgent),
    effort: preferred?.defaultEffort ?? '',
    importedMessages,
    activeAgent,
    activeModel,
    activeModelLabel,
    sessions
  })

  await writeFile(absPath, JSON.stringify(doc, null, 2), 'utf8')

  let opened = false
  try {
    const res = await orca.host.call('editor.open', { workspaceId, path: relPath })
    opened = Boolean(res?.opened)
  } catch {
    opened = false
  }

  return {
    path: relPath,
    absolutePath: absPath,
    workspaceId,
    opened,
    importedCount: importedMessages.length
  }
}

async function startUnifiedChatTurn(
  orca: OrcaWorkerApi,
  input: SendUnifiedChatTurnInput
): Promise<StartUnifiedChatTurnOutput> {
  const trimmedText = (input.text ?? '').trim()
  if (!trimmedText) {
    throw new Error('Message cannot be empty.')
  }

  const doc = input.doc
  const targetKey = sessionKey(input.targetAgent, input.targetModel)
  const existingSessionId = doc.sessions?.[targetKey]
  const handedOff = needsContextHandoff(doc, input.targetAgent, input.targetModel)

  const fromLabel = doc.activeAgent
    ? formatSelectionLabel(
        agentLabel(doc.activeAgent),
        doc.activeModelLabel ?? undefined,
        doc.activeEffort
      )
    : undefined
  const toLabel = formatSelectionLabel(
    input.targetAgentName || agentLabel(input.targetAgent),
    input.targetModelLabel,
    input.targetEffort
  )

  let orcaSessionId = ''
  let previousAssistantCount = 0
  let includedTurns: number | undefined
  let omittedTurns: number | undefined

  if (!handedOff && existingSessionId) {
    try {
      const before = await readOrcaChat(existingSessionId, 60)
      previousAssistantCount = extractLatestTurnFromEntries(before.entries ?? []).assistantCount
      await sendOrcaChatMessage(existingSessionId, trimmedText)
      orcaSessionId = existingSessionId
    } catch {
      // Existing session may have closed; fall through to launching a fresh one with handoff context.
      orcaSessionId = ''
    }
  }

  if (!orcaSessionId) {
    let promptToSend = trimmedText
    const hasPriorTurns = doc.messages.some((m) => m.role === 'user' || m.role === 'assistant')
    if (hasPriorTurns) {
      const built = buildPortableHandoffPrompt({
        doc,
        nextUserMessage: trimmedText,
        fromLabel: fromLabel || 'Previous Agent',
        toLabel,
        threadFilePath: input.threadFilePath
      })
      promptToSend = built.prompt
      includedTurns = built.includedTurns
      omittedTurns = built.omittedTurns
    }

    const launched = await launchOrcaChatAgent({
      workspacePath: doc.workspacePath,
      agent: input.targetAgent,
      modelId: input.targetModel,
      effort: input.targetEffort,
      prompt: promptToSend
    })
    orcaSessionId = launched.orcaSessionId
    previousAssistantCount = 0
  }

  if (handedOff && isAgentId(input.targetAgent)) {
    const record: HandoffRecord = {
      id: `ho_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      createdAt: Date.now(),
      workspaceId: doc.workspaceId,
      workspaceName: doc.workspaceName,
      branch: doc.branch,
      sourceAgent: doc.activeAgent,
      sourceTitle: doc.title,
      sourceSessionId:
        doc.sessions?.[sessionKey(doc.activeAgent ?? '', doc.activeModel ?? '')] ?? null,
      targetAgent: input.targetAgent,
      template: 'continue',
      instruction: trimmedText.slice(0, 140),
      attachedTerminalLines: 0,
      terminalStatus: 'no-source-terminal',
      launchedTerminalId: ''
    }
    const history = [record, ...(await readHistory(orca))].slice(0, MAX_HISTORY)
    await saveHistory(orca, history)
    orca.panels.post('handoff.updated', { history })
  }

  return {
    orcaSessionId,
    previousAssistantCount,
    handedOff,
    ...(fromLabel ? { fromLabel } : {}),
    toLabel,
    ...(includedTurns !== undefined ? { includedTurns } : {}),
    ...(omittedTurns !== undefined ? { omittedTurns } : {})
  }
}

async function pollUnifiedChatTurn(
  input: PollUnifiedChatTurnInput
): Promise<PollUnifiedChatTurnOutput> {
  try {
    const read = await readOrcaChat(input.orcaSessionId, 60)
    const state = read.state ?? 'working'
    const extracted = extractLatestTurnFromEntries(
      read.entries ?? [],
      input.previousAssistantCount
    )
    const hasNewReply =
      extracted.assistantText.length > 0 &&
      (extracted.assistantCount > input.previousAssistantCount ||
        input.previousAssistantCount === 0)

    if (state === 'done' && (hasNewReply || Boolean(input.sawActivity))) {
      return {
        done: true,
        state,
        assistantText: extracted.assistantText,
        tools: extracted.tools,
        assistantCount: extracted.assistantCount
      }
    }
    if (state === 'waiting' || state === 'blocked') {
      return {
        done: true,
        state,
        assistantText:
          extracted.assistantText ||
          `Agent is currently **${state}** (may need interactive approval in its underlying Orca tab).`,
        tools: extracted.tools,
        assistantCount: extracted.assistantCount
      }
    }
    return {
      done: false,
      state,
      assistantText: extracted.assistantText,
      tools: extracted.tools,
      assistantCount: extracted.assistantCount
    }
  } catch {
    // Transient read error while a fresh session initializes; keep polling.
    return {
      done: false,
      state: 'starting',
      assistantText: '',
      tools: [],
      assistantCount: input.previousAssistantCount
    }
  }
}

async function sendUnifiedChatTurn(
  orca: OrcaWorkerApi,
  input: SendUnifiedChatTurnInput
): Promise<SendUnifiedChatTurnOutput> {
  const started = await startUnifiedChatTurn(orca, input)
  const result = await pollChatUntilDone({
    orcaSessionId: started.orcaSessionId,
    previousAssistantCount: started.previousAssistantCount,
    maxWaitMs: 90_000,
    onProgress: ({ state, tools, partialText }) => {
      orca.panels.post('chat.progress', {
        chatId: input.chatId,
        state,
        agentName: input.targetAgentName || agentLabel(input.targetAgent),
        modelLabel: input.targetModelLabel,
        handedOff: started.handedOff,
        ...(started.fromLabel ? { fromLabel: started.fromLabel } : {}),
        ...(started.toLabel ? { toLabel: started.toLabel } : {}),
        tools,
        partialText
      })
    }
  })

  return {
    assistantText: result.assistantText,
    tools: result.tools,
    state: result.state,
    orcaSessionId: started.orcaSessionId,
    handedOff: started.handedOff,
    ...(started.fromLabel ? { fromLabel: started.fromLabel } : {}),
    ...(started.toLabel ? { toLabel: started.toLabel } : {}),
    ...(started.includedTurns !== undefined ? { includedTurns: started.includedTurns } : {}),
    ...(started.omittedTurns !== undefined ? { omittedTurns: started.omittedTurns } : {})
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  void updateStatusBar(orca)

  orca.panels.handle('handoff.snapshot', async () => buildSnapshot(orca))

  orca.panels.handle('handoff.preview', async (input) => previewHandoff(orca, input))

  orca.panels.handle('handoff.execute', async (input) => executeHandoff(orca, input))

  orca.panels.handle(
    'handoff.saveNoteTemplate',
    async (input: SaveNoteTemplateInput): Promise<SaveNoteTemplateOutput> => {
      const name = (input?.name ?? '').trim().slice(0, MAX_TEMPLATE_NAME_LEN)
      const body = (input?.body ?? '').trim().slice(0, MAX_TEMPLATE_BODY_LEN)
      if (!name || !body) {
        throw new Error('Note template requires both a name and instruction text.')
      }
      const existing = await readNoteTemplates(orca)
      const targetId =
        typeof input.id === 'string' && input.id.trim().length > 0
          ? input.id.trim()
          : `tpl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
      const saved: NoteTemplate = { id: targetId, name, body }
      const next = [
        saved,
        ...existing.filter(
          (item) => item.id !== targetId && item.name.toLowerCase() !== name.toLowerCase()
        )
      ].slice(0, MAX_NOTE_TEMPLATES)
      await saveNoteTemplates(orca, next)
      orca.panels.post('handoff.noteTemplatesUpdated', { templates: next })
      return { template: saved, templates: next }
    }
  )

  orca.panels.handle(
    'handoff.deleteNoteTemplate',
    async (input: DeleteNoteTemplateInput): Promise<DeleteNoteTemplateOutput> => {
      const id = (input?.id ?? '').trim()
      const existing = await readNoteTemplates(orca)
      const next = existing.filter((item) => item.id !== id)
      const deleted = next.length !== existing.length
      if (deleted) {
        await saveNoteTemplates(orca, next)
        orca.panels.post('handoff.noteTemplatesUpdated', { templates: next })
      }
      return { deleted, templates: next }
    }
  )

  orca.panels.handle(
    'handoff.resume',
    async (input: ResumeSessionInput): Promise<ResumeSessionOutput> => {
      const settings = await readSettings(orca)
      const res = await orca.host.call('agent.resume', {
        workspaceId: input.workspaceId,
        agent: input.agent as Parameters<typeof orca.host.call<'agent.resume'>>[1]['agent'],
        sessionId: input.sessionId
      })
      if (settings.autoFocusLaunched && res.terminalId) {
        try {
          await orca.host.call('terminal.focus', { terminalId: res.terminalId })
        } catch {
          // Best-effort focus.
        }
      }
      return res
    }
  )

  orca.panels.handle('handoff.focus', async ({ terminalId }) => {
    if (!terminalId || !terminalId.trim()) {
      return { focused: false }
    }
    try {
      const res = await orca.host.call('terminal.focus', { terminalId })
      return { focused: Boolean(res?.focused) }
    } catch {
      return { focused: false }
    }
  })

  orca.panels.handle('handoff.clearHistory', async () => {
    await saveHistory(orca, [])
    orca.panels.post('handoff.updated', { history: [] })
    return { ok: true as const }
  })

  orca.panels.handle(
    'chat.catalog',
    async (input?: ChatCatalogInput): Promise<ChatCatalogOutput> =>
      getModelCatalog(Boolean(input?.forceRefresh))
  )

  orca.panels.handle(
    'chat.create',
    async (input?: CreateUnifiedChatInput): Promise<CreateUnifiedChatOutput> =>
      createUnifiedChat(orca, input)
  )

  orca.panels.handle(
    'chat.start',
    async (input: SendUnifiedChatTurnInput): Promise<StartUnifiedChatTurnOutput> =>
      startUnifiedChatTurn(orca, input)
  )

  orca.panels.handle(
    'chat.poll',
    async (input: PollUnifiedChatTurnInput): Promise<PollUnifiedChatTurnOutput> =>
      pollUnifiedChatTurn(input)
  )

  orca.panels.handle(
    'chat.send',
    async (input: SendUnifiedChatTurnInput): Promise<SendUnifiedChatTurnOutput> =>
      sendUnifiedChatTurn(orca, input)
  )

  orca.panels.handle('chat.listOrcaChats', async (): Promise<ListActiveOrcaChatsOutput> => {
    try {
      const agents = await listOrcaAgents()
      return {
        chats: agents
          .filter((a) => a.kind === 'chat')
          .map((a) => ({
            orcaSessionId: a.orcaSessionId,
            agent: a.agent,
            title: a.title || agentLabel(a.agent),
            workspace: a.workspace || '',
            state: a.state
          }))
      }
    } catch {
      return { chats: [] }
    }
  })

  orca.commands.register('new-unified-chat', async () => {
    const created = await createUnifiedChat(orca)
    return `Opened Unified Multi-Agent Chat (${created.path}).`
  })

  orca.commands.register('quick-handoff', async () => {
    const snapshot = await buildSnapshot(orca)
    if (!snapshot.workspace) {
      return 'Focus a workspace in Orca before running Quick Handoff.'
    }
    // Prefer the most recently active agent that is not already the target agent.
    const preferredSource =
      snapshot.liveAgents.find((a) => a.agent !== snapshot.settings.defaultTargetAgent) ??
      snapshot.liveAgents[0] ??
      null
    const recentSource =
      !preferredSource
        ? snapshot.recentSessions.find((s) => s.agent !== snapshot.settings.defaultTargetAgent) ??
          snapshot.recentSessions[0] ??
          null
        : null

    const result = await executeHandoff(orca, {
      workspaceId: snapshot.workspace.id,
      sourceAgent: preferredSource?.agent ?? recentSource?.agent ?? null,
      sourceTitle: preferredSource?.title ?? recentSource?.title ?? null,
      sourceSessionId: preferredSource?.sessionId ?? recentSource?.sessionId ?? null,
      sourceTerminalId: preferredSource?.terminalId ?? null,
      targetAgent: snapshot.settings.defaultTargetAgent,
      template: snapshot.settings.defaultTemplate,
      includeTerminalOutput: snapshot.settings.includeTerminalOutput
    })
    return `Handed off ${agentLabel(result.record.sourceAgent)} → ${agentLabel(result.record.targetAgent)} in ${snapshot.workspace.name}.`
  })

  orca.commands.register('resume-latest', async () => {
    const snapshot = await buildSnapshot(orca)
    if (!snapshot.workspace) {
      return 'Focus a workspace in Orca first.'
    }
    const latest = snapshot.recentSessions.find((s) => !s.running) ?? snapshot.recentSessions[0]
    if (!latest) {
      return `No resumable agent sessions found for ${snapshot.workspace.name}.`
    }
    const res = await orca.host.call('agent.resume', {
      workspaceId: snapshot.workspace.id,
      agent: latest.agent as Parameters<typeof orca.host.call<'agent.resume'>>[1]['agent'],
      sessionId: latest.sessionId
    })
    if (snapshot.settings.autoFocusLaunched && res.terminalId) {
      try {
        await orca.host.call('terminal.focus', { terminalId: res.terminalId })
      } catch {
        // Best-effort.
      }
    }
    return `Resumed ${agentLabel(latest.agent)} ("${latest.title || latest.sessionId}").`
  })

  orca.events.on('workspace.changed', () => {
    void updateStatusBar(orca)
    orca.panels.post('handoff.refresh', { reason: 'workspace' })
  })

  orca.events.on('agent.status.changed', () => {
    void updateStatusBar(orca)
    orca.panels.post('handoff.refresh', { reason: 'agent' })
  })

  orca.settings.onDidChange(() => {
    void updateStatusBar(orca)
    orca.panels.post('handoff.refresh', { reason: 'settings' })
  })
}
