#!/usr/bin/env node
// Agent Handoff Native ACP Multiplexer Bridge (`handoff-acp.mjs`)
// Sits transparently in front of `agy.exe acp` and injects Codex + DeepSeek Harness models
// directly into Orca's native chat model dropdown. Switching models mid-chat stays in the
// exact same native Orca conversation with zero extra tabs and T3-style budgeted handoffs.

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const EXTRA_MODELS = [
  {
    id: 'handoff:codex:gpt-6.2-astra',
    provider: 'codex',
    providerLabel: 'Codex',
    model: 'gpt-6.2-astra',
    name: 'Codex · GPT-6.2-Astra'
  },
  {
    id: 'handoff:codex:gpt-6.2-sol',
    provider: 'codex',
    providerLabel: 'Codex',
    model: 'gpt-6.2-sol',
    name: 'Codex · GPT-6.2-Sol'
  },
  {
    id: 'handoff:codex:gpt-6.1-terra',
    provider: 'codex',
    providerLabel: 'Codex',
    model: 'gpt-6.1-terra',
    name: 'Codex · GPT-6.1 Terra'
  },
  {
    id: 'handoff:codex:gpt-6-astra',
    provider: 'codex',
    providerLabel: 'Codex',
    model: 'gpt-6-astra',
    name: 'Codex · GPT-6-Astra'
  },
  {
    id: 'handoff:dsh:["deepseek-account","deepseek-v4-pro"]',
    provider: 'dsh',
    providerLabel: 'DeepSeek',
    model: '["deepseek-account","deepseek-v4-pro"]',
    name: 'DeepSeek · V4-Pro'
  },
  {
    id: 'handoff:dsh:["deepseek-account","deepseek-flash"]',
    provider: 'dsh',
    providerLabel: 'DeepSeek',
    model: '["deepseek-account","deepseek-flash"]',
    name: 'DeepSeek · V4.1-Flash'
  },
  {
    id: 'handoff:dsh:["venice","deepseek-v4-1-flash-uncensored"]',
    provider: 'dsh',
    providerLabel: 'DeepSeek',
    model: '["venice","deepseek-v4-1-flash-uncensored"]',
    name: 'DeepSeek · V4.1 Flash Uncensored'
  }
]

const EXTRA_BY_ID = new Map(EXTRA_MODELS.map((m) => [m.id, m]))
const MAX_HANDOFF_CHARS = 48_000

function resolveAgyExe() {
  if (process.env.HANDOFF_REAL_AGY_EXE && existsSync(process.env.HANDOFF_REAL_AGY_EXE)) {
    return process.env.HANDOFF_REAL_AGY_EXE
  }
  const home = process.env.USERPROFILE || process.env.HOME || ''
  const candidate = join(home, '.local', 'bin', 'agy-standalone', 'agy.exe')
  if (existsSync(candidate)) return candidate
  return 'agy.exe'
}

function resolveCodexBin() {
  const home = process.env.USERPROFILE || process.env.HOME || ''
  const cmd = join(home, '.local', 'bin', 'codex.cmd')
  if (existsSync(cmd)) return cmd
  return 'codex'
}

function resolveDshBin() {
  const home = process.env.USERPROFILE || process.env.HOME || ''
  const cmd = join(home, '.local', 'bin', 'dsh.cmd')
  if (existsSync(cmd)) return cmd
  return 'dsh'
}

function sendToClient(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n')
}

function emitSessionUpdate(sessionId, update) {
  sendToClient({
    jsonrpc: '2.0',
    method: 'session/update',
    params: { sessionId, update }
  })
}

function emitTextChunk(sessionId, text) {
  if (!text) return
  emitSessionUpdate(sessionId, {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text }
  })
}

function emitThoughtChunk(sessionId, text) {
  if (!text) return
  emitSessionUpdate(sessionId, {
    sessionUpdate: 'agent_thought_chunk',
    content: { type: 'text', text }
  })
}

function extractPromptText(promptBlocks) {
  if (typeof promptBlocks === 'string') return promptBlocks
  if (!Array.isArray(promptBlocks)) return ''
  const parts = []
  for (const block of promptBlocks) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text)
    } else if (block.type === 'resource' && block.resource?.text) {
      parts.push(`[Resource ${block.resource.uri ?? ''}]\n${block.resource.text}`)
    }
  }
  return parts.join('\n').trim()
}

function resolveModelLabel(modelId, nativeLabelMap) {
  const extra = EXTRA_BY_ID.get(modelId)
  if (extra) return extra.name
  return nativeLabelMap.get(modelId) || modelId || 'Antigravity'
}

function buildBudgetedHandoff(turns, nextUserPrompt, fromLabel, toLabel, cwd, maxChars = MAX_HANDOFF_CHARS) {
  const header = [
    '# Seamless Context Handoff (Same Conversation Thread)',
    `- Switched: ${fromLabel} → ${toLabel}`,
    cwd ? `- Workspace: ${cwd}` : ''
  ]
    .filter(Boolean)
    .join('\n')

  const footer = [
    '',
    '## Current User Message (Respond Directly to This)',
    nextUserPrompt,
    '',
    'Continue seamlessly in the same conversation without repeating already completed work. Inspect files on disk if needed.'
  ].join('\n')

  const available = Math.max(1500, maxChars - header.length - footer.length - 300)
  if (!turns || turns.length === 0) {
    return nextUserPrompt
  }

  const fmt = (t, i) =>
    t.role === 'user'
      ? `### Turn ${i + 1} — User\n${t.text}`
      : `### Turn ${i + 1} — Assistant (${t.modelLabel || t.provider})\n${t.text}`

  const selected = new Set()
  let used = 0

  const firstUser = turns.findIndex((t) => t.role === 'user')
  if (firstUser >= 0) {
    const blk = fmt(turns[firstUser], firstUser)
    if (blk.length <= Math.floor(available * 0.35)) {
      selected.add(firstUser)
      used += blk.length + 2
    }
  }

  for (let i = turns.length - 1; i >= 0; i--) {
    if (selected.has(i)) continue
    const blk = fmt(turns[i], i)
    if (used + blk.length + 2 <= available) {
      selected.add(i)
      used += blk.length + 2
    } else if (selected.size === 0) {
      selected.add(i)
      break
    } else {
      break
    }
  }

  const ordered = Array.from(selected).sort((a, b) => a - b)
  const blocks = []
  let prev = -1
  for (const idx of ordered) {
    if (prev >= 0 && idx > prev + 1) {
      blocks.push(`> …(${idx - prev - 1} earlier turn(s) omitted to fit context budget)…`)
    }
    const blk = fmt(turns[idx], idx)
    blocks.push(blk.length > available ? blk.slice(-available) : blk)
    prev = idx
  }

  return `${header}\n\n## Conversation History So Far\n${blocks.join('\n\n')}${footer}`
}

function injectModelsIntoResult(result, session) {
  if (!result || typeof result !== 'object') return result

  // Track native model labels
  if (Array.isArray(result.configOptions)) {
    const modelOpt = result.configOptions.find((c) => c.id === 'model' || c.category === 'model')
    if (modelOpt && Array.isArray(modelOpt.options)) {
      for (const opt of modelOpt.options) {
        if (opt?.value && opt?.name && !EXTRA_BY_ID.has(opt.value)) {
          session.nativeModelLabels.set(opt.value, opt.name)
        }
      }
      const existingValues = new Set(modelOpt.options.map((o) => o.value))
      for (const extra of EXTRA_MODELS) {
        if (!existingValues.has(extra.id)) {
          modelOpt.options.push({ value: extra.id, name: extra.name })
        }
      }
      if (session.selectedModel) {
        modelOpt.currentValue = session.selectedModel
      } else if (modelOpt.currentValue) {
        session.selectedModel = modelOpt.currentValue
      }
    }
    const effortOpt = result.configOptions.find(
      (c) => c.id === 'thought_level' || c.category === 'thought_level'
    )
    if (effortOpt) {
      if (session.selectedEffort) {
        effortOpt.currentValue = session.selectedEffort
      } else if (effortOpt.currentValue) {
        session.selectedEffort = effortOpt.currentValue
      }
    }
    session.lastConfigOptions = JSON.parse(JSON.stringify(result.configOptions))
  }

  if (result.models && Array.isArray(result.models.availableModels)) {
    const existingIds = new Set(result.models.availableModels.map((m) => m.modelId))
    for (const extra of EXTRA_MODELS) {
      if (!existingIds.has(extra.id)) {
        result.models.availableModels.push({ modelId: extra.id, name: extra.name })
      }
    }
    if (session.selectedModel && EXTRA_BY_ID.has(session.selectedModel)) {
      result.models.currentModelId = session.selectedModel
    }
  }

  return result
}

// ============================================================================
// Hidden DSH ACP Sub-client (lazy-started only when a DeepSeek model is used)
// ============================================================================
class DshAcpClient {
  constructor() {
    this.proc = null
    this.nextId = 1
    this.pending = new Map()
    this.initialized = false
    this.sessionRoutes = new Map() // dshSessionId -> { orcaSessionId, onChunk }
    this.buf = ''
  }

  ensureStarted() {
    if (this.proc && !this.proc.killed) return
    const dshCmd = resolveDshBin()
    this.proc = spawn('cmd.exe', ['/c', dshCmd, 'acp'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
    this.proc.stdout.on('data', (chunk) => {
      this.buf += chunk.toString('utf8')
      const lines = this.buf.split('\n')
      this.buf = lines.pop() ?? ''
      for (const line of lines) {
        const t = line.trim()
        if (!t) continue
        try {
          this.handleMessage(JSON.parse(t))
        } catch {
          // ignore non-JSON stdout noise
        }
      }
    })
    this.proc.on('exit', () => {
      for (const [, p] of this.pending) {
        p.reject(new Error('DeepSeek Harness ACP exited unexpectedly'))
      }
      this.pending.clear()
      this.proc = null
      this.initialized = false
    })
  }

  handleMessage(msg) {
    if (msg.id !== undefined && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id)
      this.pending.delete(msg.id)
      if (msg.error) p.reject(new Error(msg.error.message || 'DSH ACP error'))
      else p.resolve(msg.result)
      return
    }
    if (msg.method === 'session/update' && msg.params?.sessionId) {
      const route = this.sessionRoutes.get(msg.params.sessionId)
      if (route) {
        const update = msg.params.update
        if (update?.sessionUpdate === 'agent_message_chunk' && update.content?.text) {
          route.onChunk(update.content.text)
        }
        emitSessionUpdate(route.orcaSessionId, update)
      }
    }
  }

  request(method, params) {
    this.ensureStarted()
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
  }

  async ensureInitialized() {
    if (this.initialized) return
    await this.request('initialize', { protocolVersion: 1, clientCapabilities: {} })
    this.initialized = true
  }

  async runTurn(session, extraModel, promptText) {
    await this.ensureInitialized()
    if (!session.dshSessionId) {
      const created = await this.request('session/new', {
        cwd: session.cwd || process.cwd(),
        mcpServers: []
      })
      session.dshSessionId = created.sessionId
    }
    await this.request('session/set_config_option', {
      sessionId: session.dshSessionId,
      configId: 'model',
      value: extraModel.model
    }).catch(() => {})
    if (session.selectedEffort) {
      const dshEffort = session.selectedEffort === 'xhigh' ? 'max' : session.selectedEffort
      await this.request('session/set_config_option', {
        sessionId: session.dshSessionId,
        configId: 'reasoning_effort',
        value: dshEffort
      }).catch(() => {})
    }

    let collected = ''
    this.sessionRoutes.set(session.dshSessionId, {
      orcaSessionId: session.sessionId,
      onChunk: (txt) => {
        collected += txt
      }
    })
    try {
      await this.request('session/prompt', {
        sessionId: session.dshSessionId,
        prompt: [{ type: 'text', text: promptText }]
      })
    } finally {
      this.sessionRoutes.delete(session.dshSessionId)
    }
    return collected.trim()
  }

  cancel(dshSessionId) {
    if (!dshSessionId || !this.proc || this.proc.killed) return
    try {
      this.proc.stdin.write(
        JSON.stringify({
          jsonrpc: '2.0',
          method: 'session/cancel',
          params: { sessionId: dshSessionId }
        }) + '\n'
      )
    } catch {
      // ignore
    }
  }

  shutdown() {
    if (this.proc && !this.proc.killed) {
      try {
        this.proc.kill()
      } catch {
        // ignore
      }
    }
  }
}

// ============================================================================
// Hidden Codex Headless Runner (`codex exec --json` / `codex exec resume`)
// ============================================================================
function runCodexTurn(session, extraModel, promptText, useResume) {
  return new Promise((resolve, reject) => {
    const codexCmd = resolveCodexBin()
    const effort = session.selectedEffort || 'high'
    const args = ['/c', codexCmd, 'exec']
    if (useResume && session.codexThreadId) {
      args.push('resume', session.codexThreadId)
    }
    args.push(
      '--json',
      '--model',
      extraModel.model,
      '-c',
      `model_reasoning_effort="${effort}"`,
      '-'
    )

    const proc = spawn('cmd.exe', args, {
      cwd: session.cwd || process.cwd(),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
    session.activeExternalProc = proc

    let stdoutBuf = ''
    let stderrBuf = ''
    const assistantParts = []
    let toolSeq = 1

    const handleEvent = (ev) => {
      if (!ev || typeof ev !== 'object') return
      if (ev.type === 'thread.started' && ev.thread_id) {
        session.codexThreadId = ev.thread_id
        return
      }
      const item = ev.item
      if (!item || typeof item !== 'object') return

      if (ev.type === 'item.started') {
        if (item.type === 'command_execution') {
          emitSessionUpdate(session.sessionId, {
            sessionUpdate: 'tool_call',
            toolCallId: item.id || `codex_tool_${toolSeq++}`,
            title: item.command ? `Run: ${String(item.command).slice(0, 80)}` : 'Run command',
            kind: 'execute',
            status: 'in_progress'
          })
        } else if (item.type === 'file_change') {
          emitSessionUpdate(session.sessionId, {
            sessionUpdate: 'tool_call',
            toolCallId: item.id || `codex_tool_${toolSeq++}`,
            title: 'Edit workspace files',
            kind: 'edit',
            status: 'in_progress'
          })
        }
        return
      }

      if (ev.type === 'item.completed') {
        if (item.type === 'reasoning' && item.text) {
          emitThoughtChunk(session.sessionId, item.text + '\n')
        } else if (item.type === 'command_execution') {
          emitSessionUpdate(session.sessionId, {
            sessionUpdate: 'tool_call_update',
            toolCallId: item.id || `codex_tool_${toolSeq}`,
            status: item.exit_code === 0 ? 'completed' : 'failed'
          })
        } else if (item.type === 'file_change') {
          emitSessionUpdate(session.sessionId, {
            sessionUpdate: 'tool_call_update',
            toolCallId: item.id || `codex_tool_${toolSeq}`,
            status: 'completed'
          })
        } else if (item.type === 'agent_message' && item.text) {
          assistantParts.push(item.text)
          emitTextChunk(session.sessionId, item.text)
        }
      }
    }

    proc.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8')
      const lines = stdoutBuf.split('\n')
      stdoutBuf = lines.pop() ?? ''
      for (const line of lines) {
        const t = line.trim()
        if (!t || !t.startsWith('{')) continue
        try {
          handleEvent(JSON.parse(t))
        } catch {
          // skip non-JSON line
        }
      }
    })

    proc.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8')
    })

    proc.on('error', (err) => {
      session.activeExternalProc = null
      reject(err)
    })

    proc.on('close', (code) => {
      session.activeExternalProc = null
      const tail = stdoutBuf.trim()
      if (tail.startsWith('{')) {
        try {
          handleEvent(JSON.parse(tail))
        } catch {
          // ignore
        }
      }
      const combined = assistantParts.join('\n\n').trim()
      if (combined.length > 0) {
        resolve(combined)
      } else if (code !== 0) {
        reject(new Error(stderrBuf.trim().slice(-600) || `Codex exited with code ${code}`))
      } else {
        resolve('')
      }
    })

    proc.stdin.write(promptText)
    proc.stdin.end()
  })
}

// ============================================================================
// Main ACP Proxy Loop (Parent = Orca, Child = real agy.exe acp)
// ============================================================================
const realAgyExe = resolveAgyExe()
const agyArgs = process.argv.slice(2)
const agyProc = spawn(realAgyExe, agyArgs, {
  stdio: ['pipe', 'pipe', 'inherit'],
  windowsHide: true
})

const dshClient = new DshAcpClient()
const sessions = new Map() // sessionId -> SessionState
const pendingClientRequests = new Map() // rpcId -> { method, params, sessionId }

function getOrCreateSession(sessionId, cwd = '') {
  let s = sessions.get(sessionId)
  if (!s) {
    s = {
      sessionId,
      cwd,
      selectedModel: '',
      selectedEffort: 'high',
      lastExecutedProvider: null, // 'antigravity' | 'codex' | 'dsh'
      lastExecutedModelLabel: null,
      nativeModelLabels: new Map(),
      lastConfigOptions: [],
      turns: [],
      unseenByAntigravity: [],
      codexThreadId: null,
      dshSessionId: null,
      activeExternalProc: null,
      collectingNativeReply: false,
      nativeReplyBuf: ''
    }
    sessions.set(sessionId, s)
  } else if (cwd && !s.cwd) {
    s.cwd = cwd
  }
  return s
}

function buildUpdatedConfigOptions(session) {
  const opts = JSON.parse(JSON.stringify(session.lastConfigOptions || []))
  const modelOpt = opts.find((c) => c.id === 'model' || c.category === 'model')
  if (modelOpt) {
    modelOpt.currentValue = session.selectedModel
  }
  const effortOpt = opts.find((c) => c.id === 'thought_level' || c.category === 'thought_level')
  if (effortOpt && session.selectedEffort) {
    effortOpt.currentValue = session.selectedEffort
  }
  return opts
}

// 1. Messages from real agy.exe -> Orca
let agyStdoutBuf = ''
agyProc.stdout.on('data', (chunk) => {
  agyStdoutBuf += chunk.toString('utf8')
  const lines = agyStdoutBuf.split('\n')
  agyStdoutBuf = lines.pop() ?? ''

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let msg
    try {
      msg = JSON.parse(trimmed)
    } catch {
      process.stdout.write(line + '\n')
      continue
    }

    // Intercept responses to requests we forwarded
    if (msg.id !== undefined && pendingClientRequests.has(msg.id)) {
      const req = pendingClientRequests.get(msg.id)
      pendingClientRequests.delete(msg.id)

      if (!msg.error && msg.result) {
        if (
          req.method === 'session/new' ||
          req.method === 'session/load' ||
          req.method === 'session/resume'
        ) {
          const sid = msg.result.sessionId || req.params?.sessionId
          if (sid) {
            const s = getOrCreateSession(sid, req.params?.cwd || '')
            injectModelsIntoResult(msg.result, s)
          }
        } else if (req.method === 'session/set_config_option' || req.method === 'session/set_model') {
          const s = req.sessionId ? sessions.get(req.sessionId) : null
          if (s) {
            injectModelsIntoResult(msg.result, s)
          }
        } else if (req.method === 'session/prompt') {
          const s = req.sessionId ? sessions.get(req.sessionId) : null
          if (s && s.collectingNativeReply) {
            s.collectingNativeReply = false
            const reply = s.nativeReplyBuf.trim()
            s.nativeReplyBuf = ''
            if (reply) {
              s.turns.push({
                role: 'assistant',
                provider: 'antigravity',
                modelLabel: resolveModelLabel(s.selectedModel, s.nativeModelLabels),
                text: reply
              })
            }
          }
        }
      }
      sendToClient(msg)
      continue
    }

    // Passively mirror Antigravity streamed assistant chunks into session history
    if (msg.method === 'session/update' && msg.params?.sessionId) {
      const s = sessions.get(msg.params.sessionId)
      const upd = msg.params.update
      if (s && s.collectingNativeReply && upd?.sessionUpdate === 'agent_message_chunk' && upd.content?.text) {
        s.nativeReplyBuf += upd.content.text
      }
      if (s && upd?.sessionUpdate === 'config_option_update' && Array.isArray(upd.configOptions)) {
        injectModelsIntoResult({ configOptions: upd.configOptions }, s)
      }
    }

    sendToClient(msg)
  }
})

// 2. Messages from Orca -> bridge / agy.exe
let clientStdinBuf = ''
process.stdin.on('data', (chunk) => {
  clientStdinBuf += chunk.toString('utf8')
  const lines = clientStdinBuf.split('\n')
  clientStdinBuf = lines.pop() ?? ''

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let msg
    try {
      msg = JSON.parse(trimmed)
    } catch {
      agyProc.stdin.write(line + '\n')
      continue
    }
    void handleClientMessage(msg)
  }
})

async function handleClientMessage(msg) {
  const method = msg.method
  const params = msg.params || {}
  const sessionId = params.sessionId

  // Handle switching model or thinking level
  if (method === 'session/set_config_option' && sessionId) {
    const s = getOrCreateSession(sessionId)
    if (params.configId === 'model') {
      s.selectedModel = params.value
      if (EXTRA_BY_ID.has(params.value)) {
        // Intercepted locally — no need to error against agy.exe!
        sendToClient({
          jsonrpc: '2.0',
          id: msg.id,
          result: { configOptions: buildUpdatedConfigOptions(s) }
        })
        return
      }
      pendingClientRequests.set(msg.id, { method, params, sessionId })
      agyProc.stdin.write(JSON.stringify(msg) + '\n')
      return
    }
    if (params.configId === 'thought_level') {
      s.selectedEffort = params.value
      if (EXTRA_BY_ID.has(s.selectedModel)) {
        sendToClient({
          jsonrpc: '2.0',
          id: msg.id,
          result: { configOptions: buildUpdatedConfigOptions(s) }
        })
        return
      }
      pendingClientRequests.set(msg.id, { method, params, sessionId })
      agyProc.stdin.write(JSON.stringify(msg) + '\n')
      return
    }
  }

  if (method === 'session/set_model' && sessionId) {
    const s = getOrCreateSession(sessionId)
    s.selectedModel = params.modelId
    if (EXTRA_BY_ID.has(params.modelId)) {
      sendToClient({ jsonrpc: '2.0', id: msg.id, result: {} })
      return
    }
    pendingClientRequests.set(msg.id, { method, params, sessionId })
    agyProc.stdin.write(JSON.stringify(msg) + '\n')
    return
  }

  // Handle cancel for external providers
  if (method === 'session/cancel' && sessionId) {
    const s = sessions.get(sessionId)
    if (s?.activeExternalProc) {
      try {
        s.activeExternalProc.kill()
      } catch {
        // ignore
      }
      s.activeExternalProc = null
      return
    }
    if (s?.dshSessionId && EXTRA_BY_ID.get(s.selectedModel)?.provider === 'dsh') {
      dshClient.cancel(s.dshSessionId)
      return
    }
  }

  // Handle prompt execution (Native Antigravity OR External Codex / DeepSeek)
  if (method === 'session/prompt' && sessionId) {
    const s = getOrCreateSession(sessionId)
    const userText = extractPromptText(params.prompt)
    const extra = EXTRA_BY_ID.get(s.selectedModel)

    if (extra) {
      await handleExternalPrompt(msg.id, s, extra, userText)
      return
    }

    // Native Antigravity turn
    const toLabel = resolveModelLabel(s.selectedModel, s.nativeModelLabels)
    let forwardedMsg = msg
    if (s.unseenByAntigravity.length > 0) {
      const fromLabel = s.lastExecutedModelLabel || 'External Agent'
      emitTextChunk(sessionId, `> ⇄ **Context handoff:** ${fromLabel} → **${toLabel}**\n\n`)
      const handoffPrefix = buildBudgetedHandoff(
        s.unseenByAntigravity,
        userText,
        fromLabel,
        toLabel,
        s.cwd
      )
      forwardedMsg = {
        ...msg,
        params: {
          ...params,
          prompt: [{ type: 'text', text: handoffPrefix }]
        }
      }
      s.unseenByAntigravity = []
    }

    if (userText) {
      s.turns.push({ role: 'user', provider: 'antigravity', modelLabel: toLabel, text: userText })
    }
    s.lastExecutedProvider = 'antigravity'
    s.lastExecutedModelLabel = toLabel
    s.collectingNativeReply = true
    s.nativeReplyBuf = ''

    pendingClientRequests.set(msg.id, { method, params, sessionId })
    agyProc.stdin.write(JSON.stringify(forwardedMsg) + '\n')
    return
  }

  // Track lifecycle RPCs
  if (msg.id !== undefined) {
    pendingClientRequests.set(msg.id, { method, params, sessionId })
  }
  agyProc.stdin.write(JSON.stringify(msg) + '\n')
}

async function handleExternalPrompt(rpcId, session, extra, userText) {
  const toLabel = session.selectedEffort
    ? `${extra.name} (${session.selectedEffort})`
    : extra.name
  const switchedProvider =
    session.lastExecutedProvider !== null &&
    (session.lastExecutedProvider !== extra.provider ||
      session.lastExecutedModelLabel !== toLabel)
  const fromLabel = session.lastExecutedModelLabel || 'Previous Model'

  if (switchedProvider) {
    emitTextChunk(session.sessionId, `> ⇄ **Context handoff:** ${fromLabel} → **${toLabel}**\n\n`)
  }

  const needsFullHandoff = switchedProvider || (session.turns.length > 0 && !session.codexThreadId && extra.provider === 'codex') || (session.turns.length > 0 && !session.dshSessionId && extra.provider === 'dsh')
  const promptToSend = needsFullHandoff
    ? buildBudgetedHandoff(session.turns, userText, fromLabel, toLabel, session.cwd)
    : userText

  session.turns.push({ role: 'user', provider: extra.provider, modelLabel: toLabel, text: userText })
  session.unseenByAntigravity.push({
    role: 'user',
    provider: extra.provider,
    modelLabel: toLabel,
    text: userText
  })

  try {
    let reply = ''
    if (extra.provider === 'codex') {
      const canResume = !switchedProvider && Boolean(session.codexThreadId)
      reply = await runCodexTurn(session, extra, promptToSend, canResume)
    } else if (extra.provider === 'dsh') {
      reply = await dshClient.runTurn(session, extra, promptToSend)
    }

    if (reply) {
      session.turns.push({
        role: 'assistant',
        provider: extra.provider,
        modelLabel: toLabel,
        text: reply
      })
      session.unseenByAntigravity.push({
        role: 'assistant',
        provider: extra.provider,
        modelLabel: toLabel,
        text: reply
      })
    }

    session.lastExecutedProvider = extra.provider
    session.lastExecutedModelLabel = toLabel

    sendToClient({
      jsonrpc: '2.0',
      id: rpcId,
      result: { stopReason: 'end_turn' }
    })
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err)
    emitTextChunk(session.sessionId, `\n\n> ⚠️ **${extra.name} error:** ${errMsg}`)
    sendToClient({
      jsonrpc: '2.0',
      id: rpcId,
      result: { stopReason: 'end_turn' }
    })
  }
}

agyProc.on('exit', (code) => {
  dshClient.shutdown()
  process.exit(code ?? 0)
})

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    dshClient.shutdown()
    if (!agyProc.killed) agyProc.kill(sig)
    process.exit(0)
  })
}
