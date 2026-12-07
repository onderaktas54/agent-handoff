import { assert, mockHost, mountWorker, test } from 'orca/testing'
import {
  buildHandoffPrompt,
  cleanTerminalExcerpt,
  describeTerminalStatus,
  stripAnsi
} from './handoff'
import * as main from './worker'

test('strips CSI/OSC ANSI sequences, trims long excerpts, and builds a structured handoff prompt', () => {
  assert.equal(stripAnsi('\x1b[32mPASS\x1b[0m src/app.ts\r'), 'PASS src/app.ts')
  assert.equal(
    stripAnsi('\x1b]0;Window Title\x07\x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\'),
    'link'
  )
  assert.equal(
    cleanTerminalExcerpt(['\x1b[31mError: 403\x1b[0m', '', '', 'retry ok']),
    'Error: 403\n\nretry ok'
  )
  assert.equal(cleanTerminalExcerpt(['   ', '\x1b[0m\r']), '')

  const longLines = ['a'.repeat(120), 'b'.repeat(120)]
  const trimmed = cleanTerminalExcerpt(longLines, 100)
  assert.match(trimmed, /^…\(earlier output trimmed\)…\n/)
  assert.equal(trimmed.endsWith('b'.repeat(100)), true)

  const { prompt, attachedLines } = buildHandoffPrompt({
    workspaceName: 'acme-api',
    branch: 'main',
    workspacePath: '/work/acme-api',
    sourceAgent: 'dsh',
    sourceTitle: 'Auth Debug',
    sourceSessionId: 'sess-1',
    targetAgent: 'antigravity',
    template: 'debug',
    instruction: 'Fix 403 on token endpoint',
    terminalLines: ['\x1b[33mWARN\x1b[0m HTTP 403', 'Done']
  })

  assert.equal(attachedLines, 2)
  assert.match(prompt, /# Agent Handoff Brief/)
  assert.match(prompt, /Mode: Debug & Unblock/)
  assert.match(prompt, /Handed off from: DeepSeek — "Auth Debug"/)
  assert.match(prompt, /Target agent: Antigravity/)
  assert.match(prompt, /Fix 403 on token endpoint/)
  assert.match(prompt, /WARN HTTP 403/)
})

test('prompt builder includes explicit fallback metadata when no terminal is available', () => {
  const { prompt, attachedLines } = buildHandoffPrompt({
    workspaceName: 'docs-site',
    branch: 'main',
    targetAgent: 'claude',
    template: 'plan',
    terminalLines: [],
    terminalStatus: 'no-source-terminal'
  })

  assert.equal(attachedLines, 0)
  assert.match(prompt, /Terminal context: None \(workspace\/session handoff without a live terminal\)/)
  assert.equal(prompt.includes('## Recent Source Output'), false)
  assert.match(describeTerminalStatus('no-source-terminal', 0), /fallback/i)
  assert.match(describeTerminalStatus('unavailable', 0), /unavailable/i)
  assert.match(describeTerminalStatus('attached', 1), /Attached 1 line\b/)
})

test('worker executes handoff, captures terminal output, launches target, and stores history', async () => {
  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-1',
        displayName: 'acme-api',
        branch: 'main',
        terminals: [{ id: 'term-dsh', title: 'DeepSeek' }]
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'acme-api',
            path: '/work/acme-api',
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
            title: 'Auth Flow',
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
  assert.equal(snap.hasLiveTerminals, true)

  const preview = await worker.request('handoff.preview', {
    workspaceId: 'ws-1',
    sourceAgent: 'dsh',
    sourceTitle: 'Auth Flow',
    sourceSessionId: 'sess-dsh',
    sourceTerminalId: 'term-dsh',
    targetAgent: 'antigravity',
    template: 'continue',
    instruction: 'Continue with Gemini',
    includeTerminalOutput: true
  })
  assert.equal(preview.terminalStatus, 'attached')
  assert.equal(preview.attachedLines, 2)
  assert.match(preview.prompt, /403 Forbidden/)
  assert.equal(preview.charCount, preview.prompt.length)

  const res = await worker.request('handoff.execute', {
    workspaceId: 'ws-1',
    sourceAgent: 'dsh',
    sourceTitle: 'Auth Flow',
    sourceSessionId: 'sess-dsh',
    sourceTerminalId: 'term-dsh',
    targetAgent: 'antigravity',
    template: 'continue',
    instruction: 'Continue with Gemini',
    includeTerminalOutput: true
  })

  assert.equal(res.terminalId, 'term-agy-new')
  assert.equal(res.focused, true)
  assert.equal(res.terminalStatus, 'attached')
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

  await worker.request('handoff.clearHistory')
  assert.deepEqual(host.data().storage['handoff.history.v1'], [])
  assert.deepEqual(worker.refusals, [])

  await worker.deactivate()
})

test('falls back cleanly when workspace has no terminals or terminal.read fails', async () => {
  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-noterm',
        displayName: 'docs-site',
        branch: 'main',
        terminals: []
      },
      'workspace.list': { workspaces: [], truncated: false },
      'agents.list': { agents: [] },
      'agent.listSessions': { sessions: [], truncated: false },
      'terminal.read': () => {
        throw new Error('terminal closed')
      },
      'agent.launch': { terminalId: 'term-claude-1' },
      'terminal.focus': () => {
        throw new Error('cannot focus')
      },
      'notifications.show': { delivered: true },
      'statusBar.update': { ok: true }
    }
  })

  const worker = await mountWorker(main, { host })

  const snap = await worker.request('handoff.snapshot')
  assert.equal(snap.hasLiveTerminals, false)

  // Case 1: No source terminal at all (workspace-only handoff)
  const noTermRes = await worker.request('handoff.execute', {
    workspaceId: 'ws-noterm',
    targetAgent: 'claude',
    template: 'plan',
    instruction: 'Plan the docs restructure',
    includeTerminalOutput: true
  })
  assert.equal(noTermRes.terminalStatus, 'no-source-terminal')
  assert.equal(noTermRes.record.attachedTerminalLines, 0)
  assert.equal(noTermRes.focused, false)

  // Case 2: Source terminal ID was provided, but terminal.read throws
  const unavailablePreview = await worker.request('handoff.preview', {
    workspaceId: 'ws-noterm',
    sourceAgent: 'codex',
    sourceTerminalId: 'term-gone',
    targetAgent: 'gemini',
    template: 'debug',
    includeTerminalOutput: true
  })
  assert.equal(unavailablePreview.terminalStatus, 'unavailable')
  assert.equal(unavailablePreview.attachedLines, 0)
  assert.match(unavailablePreview.prompt, /Terminal context: Unavailable/)

  // Case 3: Focusing an empty or dead terminal returns focused: false without throwing
  const focusEmpty = await worker.request('handoff.focus', { terminalId: '' })
  assert.equal(focusEmpty.focused, false)
  const focusDead = await worker.request('handoff.focus', { terminalId: 'term-gone' })
  assert.equal(focusDead.focused, false)

  // Case 4: quick-handoff works even with zero live agents and zero sessions
  const quickMsg = await worker.command('quick-handoff')
  assert.match(String(quickMsg), /Workspace → Antigravity/)

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('treats whitespace-only terminal output as empty fallback', async () => {
  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-1',
        displayName: 'acme-api',
        branch: 'main',
        terminals: [{ id: 'term-1', title: 'Codex' }]
      },
      'workspace.list': { workspaces: [], truncated: false },
      'agents.list': { agents: [] },
      'agent.listSessions': { sessions: [], truncated: false },
      'terminal.read': {
        lines: ['\x1b[0m   ', ''],
        truncated: false
      },
      'statusBar.update': { ok: true }
    }
  })

  const worker = await mountWorker(main, { host })
  const preview = await worker.request('handoff.preview', {
    workspaceId: 'ws-1',
    sourceAgent: 'codex',
    sourceTerminalId: 'term-1',
    targetAgent: 'claude',
    template: 'review',
    includeTerminalOutput: true
  })

  assert.equal(preview.terminalStatus, 'empty')
  assert.equal(preview.attachedLines, 0)
  assert.match(preview.prompt, /Terminal context: Empty/)
  await worker.deactivate()
})

test('saves, deduplicates, and deletes custom note templates in plugin storage', async () => {
  const host = mockHost({
    results: {
      'workspace.readContext': null,
      'statusBar.update': { ok: true }
    }
  })

  const worker = await mountWorker(main, { host })

  const saved = await worker.request('handoff.saveNoteTemplate', {
    name: '  Security Check  ',
    body: '  Inspect auth headers and CSRF checks.  '
  })
  assert.equal(saved.template.name, 'Security Check')
  assert.equal(saved.template.body, 'Inspect auth headers and CSRF checks.')
  assert.equal(saved.templates.length, 1)

  // Saving with same name (case-insensitive) updates instead of duplicating
  const updated = await worker.request('handoff.saveNoteTemplate', {
    name: 'security check',
    body: 'Updated security checklist.'
  })
  assert.equal(updated.templates.length, 1)
  assert.equal(updated.templates[0].body, 'Updated security checklist.')

  // Validation rejects empty name or body
  await assert.rejects(
    worker.request('handoff.saveNoteTemplate', { name: '   ', body: 'Hello' }),
    /requires both/
  )

  const deleted = await worker.request('handoff.deleteNoteTemplate', {
    id: updated.template.id
  })
  assert.equal(deleted.deleted, true)
  assert.equal(deleted.templates.length, 0)

  const snap = await worker.request('handoff.snapshot')
  assert.deepEqual(snap.customNoteTemplates, [])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('quick-handoff and resume-latest commands handle active, missing workspace, and settings clamping', async () => {
  const host = mockHost({
    settings: {
      defaultTargetAgent: 'antigravity',
      defaultTemplate: 'review',
      includeTerminalOutput: false,
      terminalLines: 9999,
      autoFocusLaunched: true
    },
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-1',
        displayName: 'acme-api',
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
      'agent.listSessions': {
        sessions: [
          {
            sessionId: 'sess-running',
            agent: 'dsh',
            title: 'Active Run',
            workspaceId: 'ws-1',
            hostId: 'local',
            branch: 'feat/otp',
            createdAt: 1000,
            updatedAt: 2000,
            messageCount: 10,
            totalTokens: 1000,
            running: true
          },
          {
            sessionId: 'sess-stopped',
            agent: 'claude',
            title: 'Previous Review',
            workspaceId: 'ws-1',
            hostId: 'local',
            branch: 'feat/otp',
            createdAt: 500,
            updatedAt: 1500,
            messageCount: 8,
            totalTokens: 800,
            running: false
          }
        ],
        truncated: false
      },
      'agent.launch': { terminalId: 'term-agy-9' },
      'agent.resume': { terminalId: 'term-claude-resumed', started: true },
      'terminal.focus': { focused: true },
      'notifications.show': { delivered: true },
      'statusBar.update': { ok: true }
    }
  })

  const worker = await mountWorker(main, { host })

  const snap = await worker.request('handoff.snapshot')
  assert.equal(snap.settings.terminalLines, 300)

  const msg = await worker.command('quick-handoff')
  assert.match(String(msg), /DeepSeek → Antigravity/)

  const resumeMsg = await worker.command('resume-latest')
  assert.match(String(resumeMsg), /Resumed Claude \("Previous Review"\)/)

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('commands return friendly guidance when no workspace is focused', async () => {
  const host = mockHost({
    results: {
      'workspace.readContext': null,
      'statusBar.update': { ok: true }
    }
  })

  const worker = await mountWorker(main, { host })
  const quickMsg = await worker.command('quick-handoff')
  assert.match(String(quickMsg), /Focus a workspace/)

  const resumeMsg = await worker.command('resume-latest')
  assert.match(String(resumeMsg), /Focus a workspace/)
  await worker.deactivate()
})
