// Shared types and panel/editor <-> worker RPC contract for Agent Handoff.
import type {
  UnifiedChatDocument,
  UnifiedChatToolActivity,
  UnifiedModelOption
} from './chat-handoff'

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

export type TerminalCaptureStatus =
  | 'attached'
  | 'disabled'
  | 'no-source-terminal'
  | 'empty'
  | 'unavailable'

export type NoteTemplate = {
  id: string
  name: string
  body: string
  builtIn?: boolean
}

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
  terminalStatus?: TerminalCaptureStatus
  launchedTerminalId: string
}

export type HandoffSnapshot = {
  workspace: WorkspaceSummary | null
  liveAgents: LiveAgentInfo[]
  recentSessions: PastSessionInfo[]
  settings: PluginSettings
  history: HandoffRecord[]
  customNoteTemplates: NoteTemplate[]
  hasLiveTerminals: boolean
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

export type PreviewHandoffOutput = {
  prompt: string
  attachedLines: number
  terminalStatus: TerminalCaptureStatus
  charCount: number
}

export type ExecuteHandoffOutput = {
  record: HandoffRecord
  terminalId: string
  focused: boolean
  promptPreview: string
  terminalStatus: TerminalCaptureStatus
}

export type SaveNoteTemplateInput = {
  id?: string
  name: string
  body: string
}

export type SaveNoteTemplateOutput = {
  template: NoteTemplate
  templates: NoteTemplate[]
}

export type DeleteNoteTemplateInput = {
  id: string
}

export type DeleteNoteTemplateOutput = {
  deleted: boolean
  templates: NoteTemplate[]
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

export type ChatCatalogInput = {
  forceRefresh?: boolean
}

export type ChatCatalogOutput = {
  models: UnifiedModelOption[]
  fetchedAt: number
}

export type CreateUnifiedChatInput = {
  workspaceId?: string
  title?: string
  importOrcaSessionId?: string
  importAgent?: string
  importTitle?: string
}

export type CreateUnifiedChatOutput = {
  path: string
  absolutePath: string
  workspaceId: string
  opened: boolean
  importedCount: number
}

export type SendUnifiedChatTurnInput = {
  chatId: string
  doc: UnifiedChatDocument
  text: string
  targetAgent: string
  targetAgentName: string
  targetModel: string
  targetModelLabel: string
  targetEffort: string
  threadFilePath?: string | null
}

export type SendUnifiedChatTurnOutput = {
  assistantText: string
  tools: UnifiedChatToolActivity[]
  state: string
  orcaSessionId: string
  handedOff: boolean
  fromLabel?: string
  toLabel?: string
  includedTurns?: number
  omittedTurns?: number
}

export type StartUnifiedChatTurnOutput = {
  orcaSessionId: string
  previousAssistantCount: number
  handedOff: boolean
  fromLabel?: string
  toLabel?: string
  includedTurns?: number
  omittedTurns?: number
}

export type PollUnifiedChatTurnInput = {
  orcaSessionId: string
  previousAssistantCount: number
  sawActivity?: boolean
}

export type PollUnifiedChatTurnOutput = {
  done: boolean
  state: string
  assistantText: string
  tools: UnifiedChatToolActivity[]
  assistantCount: number
}

export type ChatProgressEvent = {
  chatId: string
  state: string
  agentName: string
  modelLabel: string
  handedOff: boolean
  fromLabel?: string
  toLabel?: string
  tools: UnifiedChatToolActivity[]
  partialText: string
}

export type ListActiveOrcaChatsOutput = {
  chats: Array<{
    orcaSessionId: string
    agent: string
    title: string
    workspace: string
    state: string
  }>
}

declare module 'orca' {
  interface PluginRequests {
    'handoff.snapshot': { output: HandoffSnapshot }
    'handoff.preview': { input: ExecuteHandoffInput; output: PreviewHandoffOutput }
    'handoff.execute': { input: ExecuteHandoffInput; output: ExecuteHandoffOutput }
    'handoff.resume': { input: ResumeSessionInput; output: ResumeSessionOutput }
    'handoff.focus': { input: { terminalId: string }; output: { focused: boolean } }
    'handoff.clearHistory': { output: { ok: true } }
    'handoff.saveNoteTemplate': { input: SaveNoteTemplateInput; output: SaveNoteTemplateOutput }
    'handoff.deleteNoteTemplate': {
      input: DeleteNoteTemplateInput
      output: DeleteNoteTemplateOutput
    }
    'chat.catalog': { input?: ChatCatalogInput; output: ChatCatalogOutput }
    'chat.create': { input?: CreateUnifiedChatInput; output: CreateUnifiedChatOutput }
    'chat.start': { input: SendUnifiedChatTurnInput; output: StartUnifiedChatTurnOutput }
    'chat.poll': { input: PollUnifiedChatTurnInput; output: PollUnifiedChatTurnOutput }
    'chat.send': { input: SendUnifiedChatTurnInput; output: SendUnifiedChatTurnOutput }
    'chat.listOrcaChats': { output: ListActiveOrcaChatsOutput }
  }
  interface PluginPanelEvents {
    'handoff.updated': { history: HandoffRecord[] }
    'handoff.noteTemplatesUpdated': { templates: NoteTemplate[] }
    'handoff.refresh': { reason: 'workspace' | 'agent' | 'settings' }
    'chat.progress': ChatProgressEvent
  }
}
