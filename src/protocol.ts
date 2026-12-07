// Shared types and panel <-> worker RPC contract for Agent Handoff.
export type AgentId =
  | 'antigravity'
  | 'claude'
  | 'codex'
  | 'dsh'
  | 'gemini'
  | 'opencode'
  | 'cursor'
  | 'kiro'
  | 'pi'

export type HandoffTemplateId = 'continue' | 'review' | 'debug' | 'plan'

export type WorkspaceSummary = {
  id: string
  name: string
  branch: string
  path: string | null
  kind: 'worktree' | 'folder' | null
}

export type LiveAgentInfo = {
  terminalId: string | null
  title: string | null
  agent: string | null
  state: 'working' | 'blocked' | 'waiting' | 'done'
  stateStartedAt: number
  sessionId: string | null
  taskTitle: string | null
}

export type PastSessionInfo = {
  sessionId: string
  agent: string
  title: string
  workspaceId: string | null
  branch: string | null
  updatedAt: number
  messageCount: number
  totalTokens: number
  running: boolean
}

export type PluginSettings = {
  defaultTargetAgent: AgentId
  defaultTemplate: HandoffTemplateId
  includeTerminalOutput: boolean
  terminalLines: number
  autoFocusLaunched: boolean
}

export type HandoffRecord = {
  id: string
  createdAt: number
  workspaceId: string
  workspaceName: string
  branch: string
  sourceAgent: string | null
  sourceTitle: string | null
  sourceSessionId: string | null
  targetAgent: AgentId
  template: HandoffTemplateId
  instruction: string
  attachedTerminalLines: number
  launchedTerminalId: string
}

export type HandoffSnapshot = {
  workspace: WorkspaceSummary | null
  liveAgents: LiveAgentInfo[]
  recentSessions: PastSessionInfo[]
  settings: PluginSettings
  history: HandoffRecord[]
}

export type ExecuteHandoffInput = {
  workspaceId: string
  sourceAgent?: string | null
  sourceTitle?: string | null
  sourceSessionId?: string | null
  sourceTerminalId?: string | null
  targetAgent: AgentId
  template: HandoffTemplateId
  instruction?: string
  includeTerminalOutput?: boolean
}

export type ExecuteHandoffOutput = {
  record: HandoffRecord
  terminalId: string
  focused: boolean
  promptPreview: string
}

export type ResumeSessionInput = {
  workspaceId: string
  agent: string
  sessionId: string
}

export type ResumeSessionOutput = {
  terminalId: string
  started: boolean
}

declare module 'orca' {
  interface PluginRequests {
    'handoff.snapshot': { output: HandoffSnapshot }
    'handoff.execute': { input: ExecuteHandoffInput; output: ExecuteHandoffOutput }
    'handoff.resume': { input: ResumeSessionInput; output: ResumeSessionOutput }
    'handoff.focus': { input: { terminalId: string }; output: { focused: boolean } }
    'handoff.clearHistory': { output: { ok: true } }
  }
  interface PluginPanelEvents {
    'handoff.updated': { history: HandoffRecord[] }
    'handoff.refresh': { reason: 'workspace' | 'agent' | 'settings' }
  }
}
