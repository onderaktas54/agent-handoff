// Worker-side wrapper around the local `orca` CLI for driving Orca chat agents,
// listing installed agents/models/efforts, sending turns, and reading structured replies.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { ModelEffortOption, UnifiedChatToolActivity, UnifiedModelOption } from './chat-handoff'

const execFileAsync = promisify(execFile)

function resolveOrcaBin(): string {
  const fromEnv = process.env.ORCA_CLI_COMMAND?.trim()
  if (fromEnv) return fromEnv

  if (process.platform === 'win32') {
    const candidates = [
      process.env.LOCALAPPDATA
        ? join(process.env.LOCALAPPDATA, 'Programs', 'orca', 'resources', 'bin', 'orca.exe')
        : '',
      process.env.USERPROFILE
        ? join(
            process.env.USERPROFILE,
            'AppData',
            'Local',
            'Programs',
            'orca',
            'resources',
            'bin',
            'orca.exe'
          )
        : ''
    ].filter(Boolean)
    for (const candidate of candidates) {
      if (existsSync(candidate)) return candidate
    }
  } else if (process.platform === 'darwin') {
    const macBin = '/Applications/Orca.app/Contents/Resources/bin/orca'
    if (existsSync(macBin)) return macBin
  }

  return 'orca'
}

export type OrcaCliEnvelope<T> = {
  ok: boolean
  result?: T
  error?: { code?: string; message?: string }
}

async function runOrcaJson<T>(args: string[], timeoutMs = 45_000): Promise<T> {
  const bin = resolveOrcaBin()
  let stdout = ''
  try {
    const res = await execFileAsync(bin, [...args, '--json'], {
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true
    })
    stdout = res.stdout
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string }
    if (e.stdout && e.stdout.trim().startsWith('{')) {
      stdout = e.stdout
    } else {
      throw new Error(e.stderr?.trim() || e.message || `Failed to run ${bin} ${args.join(' ')}`)
    }
  }

  const trimmed = stdout.trim()
  const jsonStart = trimmed.indexOf('{')
  if (jsonStart < 0) {
    throw new Error(`Unexpected non-JSON response from orca CLI: ${trimmed.slice(0, 200)}`)
  }
  const parsed = JSON.parse(trimmed.slice(jsonStart)) as OrcaCliEnvelope<T>
  if (!parsed.ok || parsed.result === undefined) {
    throw new Error(parsed.error?.message || `orca ${args.join(' ')} returned an error`)
  }
  return parsed.result
}

type InstalledAgentsResult = {
  agents: Array<{ id: string; name: string; default?: boolean }>
}

type AgentModelsResult = {
  agent: string
  models?: Array<{
    id: string
    label?: string
    description?: string
    isDefault?: boolean
    efforts?: ModelEffortOption[]
    defaultEffort?: string
  }>
  unavailable?: { reason?: string; message?: string }
}

export async function fetchUnifiedModelCatalog(): Promise<UnifiedModelOption[]> {
  const installed = await runOrcaJson<InstalledAgentsResult>(['agent', 'installed'], 15_000)
  const agents = (installed.agents ?? []).filter((a) => a.id !== 'openclaw')

  const settled = await Promise.all(
    agents.map(async (agent): Promise<UnifiedModelOption[]> => {
      try {
        const res = await runOrcaJson<AgentModelsResult>(
          ['agent', 'models', '--agent', agent.id],
          15_000
        )
        const unavailableReason = res.unavailable?.reason
        const available = !unavailableReason
        const models = Array.isArray(res.models) ? res.models : []
        if (models.length === 0) {
          return [
            {
              agent: agent.id,
              agentName: agent.name,
              modelId: '',
              modelLabel: `${agent.name} (Default)`,
              efforts: [],
              defaultEffort: '',
              available,
              ...(unavailableReason ? { unavailableReason } : {})
            }
          ]
        }
        return models.map((m) => ({
          agent: agent.id,
          agentName: agent.name,
          modelId: m.id,
          modelLabel: m.label || m.id,
          ...(m.description ? { description: m.description } : {}),
          efforts: Array.isArray(m.efforts)
            ? m.efforts.map((e) => ({
                value: e.value,
                label: e.label,
                ...(e.description ? { description: e.description } : {})
              }))
            : [],
          defaultEffort: m.defaultEffort || (m.efforts?.[0]?.value ?? ''),
          available,
          ...(unavailableReason ? { unavailableReason } : {})
        }))
      } catch {
        return [
          {
            agent: agent.id,
            agentName: agent.name,
            modelId: '',
            modelLabel: `${agent.name} (Default)`,
            efforts: [],
            defaultEffort: '',
            available: true
          }
        ]
      }
    })
  )

  return settled.flat()
}

export type OrcaChatReadEntry =
  | { kind: 'message'; role: 'user' | 'assistant' | string; text: string }
  | { kind: 'tool'; name: string; state: string }

export type OrcaChatReadResult = {
  orcaSessionId: string
  kind: string
  agent: string
  state?: 'working' | 'done' | 'waiting' | 'blocked' | string
  entries: OrcaChatReadEntry[]
}

export async function readOrcaChat(
  orcaSessionId: string,
  limit = 40
): Promise<OrcaChatReadResult> {
  return runOrcaJson<OrcaChatReadResult>(
    ['agent', 'read', orcaSessionId, '--limit', String(limit)],
    15_000
  )
}

export type OrcaAgentListItem = {
  orcaSessionId: string
  kind: string
  agent: string
  state: string
  workspace?: string
  worktreeId?: string
  title?: string | null
  updatedAt?: number
}

export async function listOrcaAgents(): Promise<OrcaAgentListItem[]> {
  const res = await runOrcaJson<{ agents: OrcaAgentListItem[] }>(['agent', 'list'], 15_000)
  return Array.isArray(res.agents) ? res.agents : []
}

type LaunchChatResult = {
  orcaSessionId?: string
  sessionId?: string
  outcome?: {
    kind?: string
    orcaSessionId?: string
    sessionId?: string
    terminalId?: string
  }
  receipt?: {
    orcaSessionId?: string
    sessionId?: string
    detail?: string
  }
}

export async function launchOrcaChatAgent(params: {
  workspacePath?: string | null
  agent: string
  modelId?: string
  effort?: string
  prompt: string
}): Promise<{ orcaSessionId: string; rawKind?: string }> {
  const args = ['agent', 'launch', '--agent', params.agent, '--surface', 'chat']
  if (params.workspacePath) {
    args.push('--worktree', `path:${params.workspacePath}`)
  }
  if (params.modelId) {
    args.push('--model', params.modelId)
    if (params.effort && params.effort !== 'default') {
      args.push('--effort', params.effort)
    }
  }
  args.push('--prompt', params.prompt)

  const res = await runOrcaJson<LaunchChatResult>(args, 45_000)
  const orcaSessionId =
    res.orcaSessionId ||
    res.outcome?.orcaSessionId ||
    res.receipt?.orcaSessionId ||
    res.sessionId ||
    res.outcome?.sessionId ||
    ''

  if (!orcaSessionId) {
    throw new Error(
      `Launched ${params.agent}, but Orca did not return a chat session ID (${res.receipt?.detail ?? res.outcome?.kind ?? 'terminal fallback'}).`
    )
  }
  return { orcaSessionId, rawKind: res.outcome?.kind }
}

type SendChatResult = {
  requestId?: string
  id?: string
  orcaSessionId?: string
}

export async function sendOrcaChatMessage(
  orcaSessionId: string,
  text: string
): Promise<{ requestId: string }> {
  const res = await runOrcaJson<SendChatResult>(['agent', 'send', orcaSessionId, text], 30_000)
  return { requestId: res.requestId || res.id || '' }
}

export async function waitOrcaChatTurn(requestId: string, timeoutSec = 300): Promise<void> {
  if (!requestId) return
  try {
    await runOrcaJson(['agent', 'wait', requestId, '--timeout', String(timeoutSec)], (timeoutSec + 15) * 1000)
  } catch {
    // Fallback to polling readOrcaChat if wait returns non-zero or times out early.
  }
}

export function extractLatestTurnFromEntries(
  entries: readonly OrcaChatReadEntry[],
  previousAssistantCount = 0
): {
  assistantText: string
  tools: UnifiedChatToolActivity[]
  assistantCount: number
} {
  let assistantCount = 0
  let lastUserIdx = -1
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    if (entry.kind === 'message' && entry.role === 'user') {
      lastUserIdx = i
    }
    if (entry.kind === 'message' && entry.role === 'assistant') {
      assistantCount++
    }
  }

  const sliceStart = lastUserIdx >= 0 ? lastUserIdx + 1 : 0
  const recent = entries.slice(sliceStart)
  const tools: UnifiedChatToolActivity[] = []
  const assistantParts: string[] = []

  for (const entry of recent) {
    if (entry.kind === 'tool') {
      tools.push({ name: entry.name, state: entry.state })
    } else if (entry.kind === 'message' && entry.role === 'assistant' && entry.text?.trim()) {
      assistantParts.push(entry.text.trim())
    }
  }

  // If no user message appeared in the window (or fresh launch), check if a new assistant message arrived
  if (assistantParts.length === 0 && assistantCount > previousAssistantCount) {
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i]
      if (e.kind === 'message' && e.role === 'assistant' && e.text?.trim()) {
        assistantParts.push(e.text.trim())
        break
      }
    }
  }

  return {
    assistantText: assistantParts.join('\n\n'),
    tools,
    assistantCount
  }
}

export async function pollChatUntilDone(params: {
  orcaSessionId: string
  previousAssistantCount: number
  onProgress?: (info: { state: string; tools: UnifiedChatToolActivity[]; partialText: string }) => void
  maxWaitMs?: number
  pollIntervalMs?: number
}): Promise<{
  assistantText: string
  tools: UnifiedChatToolActivity[]
  state: string
}> {
  const maxWaitMs = params.maxWaitMs ?? 300_000
  const pollIntervalMs = params.pollIntervalMs ?? 1_500
  const deadline = Date.now() + maxWaitMs
  let lastExtracted = { assistantText: '', tools: [] as UnifiedChatToolActivity[], assistantCount: 0 }
  let lastState = 'working'
  let sawActivity = false

  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs))
    try {
      const read = await readOrcaChat(params.orcaSessionId, 60)
      lastState = read.state ?? 'unknown'
      lastExtracted = extractLatestTurnFromEntries(read.entries ?? [], params.previousAssistantCount)
      if (
        lastState === 'working' ||
        lastExtracted.tools.length > 0 ||
        lastExtracted.assistantText.length > 0
      ) {
        sawActivity = true
      }

      params.onProgress?.({
        state: lastState,
        tools: lastExtracted.tools,
        partialText: lastExtracted.assistantText
      })

      const hasNewReply =
        lastExtracted.assistantText.length > 0 &&
        (lastExtracted.assistantCount > params.previousAssistantCount ||
          params.previousAssistantCount === 0)

      if (lastState === 'done' && (hasNewReply || sawActivity)) {
        return {
          assistantText: lastExtracted.assistantText,
          tools: lastExtracted.tools,
          state: lastState
        }
      }
      if (lastState === 'waiting' || lastState === 'blocked') {
        return {
          assistantText:
            lastExtracted.assistantText ||
            `Agent is currently **${lastState}** (may need interactive confirmation). Click "Open Session" in the top bar if it is waiting for approval.`,
          tools: lastExtracted.tools,
          state: lastState
        }
      }
    } catch {
      // Transient read error while session spins up; keep polling until deadline.
    }
  }

  return {
    assistantText:
      lastExtracted.assistantText ||
      'The agent is still working (timed out waiting for turn completion). Click Refresh or open the underlying session to inspect progress.',
    tools: lastExtracted.tools,
    state: lastState
  }
}
