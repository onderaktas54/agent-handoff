// Agent Handoff worker: gathers workspace/session context, launches target agents,
// persists handoff history, and keeps the status bar & open panels in sync.
import type { OrcaWorkerApi } from 'orca/worker'
import { agentLabel, buildHandoffPrompt, isAgentId, isTemplateId } from './handoff'
import type {
  AgentId,
  ExecuteHandoffInput,
  ExecuteHandoffOutput,
  HandoffRecord,
  HandoffSnapshot,
  LiveAgentInfo,
  PastSessionInfo,
  PluginSettings,
  ResumeSessionInput,
  ResumeSessionOutput,
  WorkspaceSummary
} from './protocol'

const HISTORY_KEY = 'handoff.history.v1'
const MAX_HISTORY = 25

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

async function resolveFocusedWorkspace(orca: OrcaWorkerApi): Promise<WorkspaceSummary | null> {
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
    id: ctx.workspaceId,
    name: ctx.displayName || ctx.workspaceId,
    branch: ctx.branch || '',
    path,
    kind
  }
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
  const [workspace, settings, history] = await Promise.all([
    resolveFocusedWorkspace(orca),
    readSettings(orca),
    readHistory(orca)
  ])
  const [liveAgents, recentSessions] = await Promise.all([
    workspace ? readLiveAgents(orca, workspace.id) : Promise.resolve([]),
    workspace ? readRecentSessions(orca, workspace.id) : Promise.resolve([])
  ])
  return { workspace, liveAgents, recentSessions, settings, history }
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

async function executeHandoff(
  orca: OrcaWorkerApi,
  input: ExecuteHandoffInput
): Promise<ExecuteHandoffOutput> {
  const settings = await readSettings(orca)
  const workspace = await resolveFocusedWorkspace(orca)
  const workspaceName =
    workspace && workspace.id === input.workspaceId ? workspace.name : input.workspaceId
  const branch = workspace && workspace.id === input.workspaceId ? workspace.branch : ''
  const workspacePath = workspace && workspace.id === input.workspaceId ? workspace.path : null

  const wantTerminal = input.includeTerminalOutput ?? settings.includeTerminalOutput
  let capturedLines: string[] = []
  if (wantTerminal && input.sourceTerminalId) {
    try {
      const read = await orca.host.call('terminal.read', {
        terminalId: input.sourceTerminalId,
        maxLines: settings.terminalLines
      })
      capturedLines = read.lines
    } catch {
      // Source may be a structured chat or closed terminal; continue without terminal lines.
    }
  }

  const { prompt, attachedLines } = buildHandoffPrompt({
    workspaceName,
    branch,
    workspacePath,
    sourceAgent: input.sourceAgent ?? null,
    sourceTitle: input.sourceTitle ?? null,
    sourceSessionId: input.sourceSessionId ?? null,
    targetAgent: input.targetAgent,
    template: input.template,
    instruction: input.instruction,
    terminalLines: capturedLines
  })

  const launched = await orca.host.call('agent.launch', {
    workspaceId: input.workspaceId,
    agent: input.targetAgent,
    prompt
  })

  let focused = false
  if (settings.autoFocusLaunched && launched.terminalId) {
    try {
      const res = await orca.host.call('terminal.focus', { terminalId: launched.terminalId })
      focused = res.focused
    } catch {
      // Focusing is best-effort.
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
    launchedTerminalId: launched.terminalId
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
    terminalId: launched.terminalId,
    focused,
    promptPreview: prompt.slice(0, 400)
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  void updateStatusBar(orca)

  orca.panels.handle('handoff.snapshot', async () => buildSnapshot(orca))

  orca.panels.handle('handoff.execute', async (input) => executeHandoff(orca, input))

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

  orca.panels.handle('handoff.focus', async ({ terminalId }) =>
    orca.host.call('terminal.focus', { terminalId })
  )

  orca.panels.handle('handoff.clearHistory', async () => {
    await saveHistory(orca, [])
    orca.panels.post('handoff.updated', { history: [] })
    return { ok: true as const }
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
