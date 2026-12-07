import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { buildHandoffPrompt, cleanTerminalExcerpt, stripAnsi } from './handoff'
import * as main from './worker'

test('strips ANSI sequences and builds a structured handoff prompt', () => {
  assert.equal(stripAnsi('\x1b[32mPASS\x1b[0m src/app.ts\r'), 'PASS src/app.ts')
  assert.equal(
    cleanTerminalExcerpt(['\x1b[31mError: 403\x1b[0m', '', '', 'retry ok']),
    'Error: 403\n\nretry ok'
  )

  const { prompt, attachedLines } = buildHandoffPrompt({
    workspaceName: 'BLG · Otomasyon',
    branch: 'main',
    workspacePath: '/work/blg',
    sourceAgent: 'dsh',
    sourceTitle: 'Ana Akış & Bot',
    sourceSessionId: 'sess-1',
    targetAgent: 'antigravity',
    template: 'debug',
    instruction: 'Fix 403 on OTP endpoint',
    terminalLines: ['\x1b[33mWARN\x1b[0m HTTP 403', 'Done']
  })

  assert.equal(attachedLines, 2)
  assert.match(prompt, /# Agent Handoff Brief/)
  assert.match(prompt, /Mode: Debug & Unblock/)
  assert.match(prompt, /Handed off from: DeepSeek — "Ana Akış & Bot"/)
  assert.match(prompt, /Target agent: Antigravity/)
  assert.match(prompt, /Fix 403 on OTP endpoint/)
  assert.match(prompt, /WARN HTTP 403/)
})

test('worker executes handoff, captures terminal output, launches target, and stores history', async () => {
  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-1',
        displayName: 'BLG',
        branch: 'main',
        terminals: [{ id: 'term-dsh', title: 'DeepSeek' }]
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'BLG',
            path: '/work/blg',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'agents.list': {
        agents: [
          {
            terminalId: 'term-dsh',
            title: 'Ana Akış',
            agent: 'dsh',
            state: 'done',
            stateStartedAt: 1000,
            sessionId: 'sess-dsh',
            task: null
          }
        ]
      },
      'agent.listSessions': { sessions: [], truncated: false },
      'terminal.read': {
        lines: ['\x1b[31m403 Forbidden\x1b[0m', 'Stopped cleanly'],
        truncated: false
      },
      'agent.launch': { terminalId: 'term-agy-new' },
      'terminal.focus': { focused: true },
      'notifications.show': { delivered: true },
      'statusBar.update': { ok: true }
    }
  })

  const worker = await mountWorker(main, { host })

  const snap = await worker.request('handoff.snapshot')
  assert.equal(snap.workspace?.id, 'ws-1')
  assert.equal(snap.liveAgents.length, 1)

  const res = await worker.request('handoff.execute', {
    workspaceId: 'ws-1',
    sourceAgent: 'dsh',
    sourceTitle: 'Ana Akış',
    sourceSessionId: 'sess-dsh',
    sourceTerminalId: 'term-dsh',
    targetAgent: 'antigravity',
    template: 'continue',
    instruction: 'Continue with Gemini',
    includeTerminalOutput: true
  })

  assert.equal(res.terminalId, 'term-agy-new')
  assert.equal(res.focused, true)
  assert.equal(res.record.attachedTerminalLines, 2)
  assert.equal(res.record.targetAgent, 'antigravity')

  const launchCalls = host.callsOf('agent.launch') as Array<{
    workspaceId: string
    agent: string
    prompt?: string
  }>
  assert.equal(launchCalls.length, 1)
  assert.equal(launchCalls[0].agent, 'antigravity')
  assert.match(launchCalls[0].prompt ?? '', /403 Forbidden/)
  assert.match(launchCalls[0].prompt ?? '', /Continue with Gemini/)

  const stored = host.data().storage['handoff.history.v1'] as unknown[]
  assert.equal(Array.isArray(stored), true)
  assert.equal(stored.length, 1)
  assert.equal(
    worker.posts.some((p) => p.event === 'handoff.updated'),
    true
  )
  assert.deepEqual(worker.refusals, [])

  await worker.deactivate()
})

test('quick-handoff command picks non-target active agent and launches default target', async () => {
  const host = mockHost({
    settings: {
      defaultTargetAgent: 'antigravity',
      defaultTemplate: 'review',
      includeTerminalOutput: false,
      autoFocusLaunched: true
    },
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-1',
        displayName: 'BLG',
        branch: 'feat/otp',
        terminals: [{ id: 'term-dsh', title: 'DSH' }]
      },
      'workspace.list': { workspaces: [], truncated: false },
      'agents.list': {
        agents: [
          {
            terminalId: 'term-dsh',
            title: 'OTP Task',
            agent: 'dsh',
            state: 'done',
            stateStartedAt: 1000,
            sessionId: 'sess-dsh',
            task: null
          }
        ]
      },
      'agent.listSessions': { sessions: [], truncated: false },
      'agent.launch': { terminalId: 'term-agy-9' },
      'terminal.focus': { focused: true },
      'notifications.show': { delivered: true },
      'statusBar.update': { ok: true }
    }
  })

  const worker = await mountWorker(main, { host })
  const msg = await worker.command('quick-handoff')
  assert.match(String(msg), /DeepSeek → Antigravity/)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})
