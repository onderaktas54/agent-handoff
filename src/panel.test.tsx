import { assert, mockHost, mount, test } from 'orca/testing'
import type { ExecuteHandoffInput, HandoffSnapshot } from './protocol'
import * as panel from './panel'

function makeSnapshot(overrides?: Partial<HandoffSnapshot>): HandoffSnapshot {
  return {
    workspace: {
      id: 'ws-blg',
      name: 'BLG · Otomasyon',
      branch: 'main',
      path: '/work/blg',
      kind: 'worktree'
    },
    liveAgents: [
      {
        terminalId: 'term-dsh-1',
        title: 'Ana Akış & Bot',
        agent: 'dsh',
        state: 'done',
        stateStartedAt: 1_796_644_000_000,
        sessionId: 'sess-dsh-1',
        taskTitle: null
      }
    ],
    recentSessions: [
      {
        sessionId: 'sess-dsh-old',
        agent: 'dsh',
        title: 'OTP & Hız',
        workspaceId: 'ws-blg',
        branch: 'main',
        updatedAt: 1_796_643_000_000,
        messageCount: 18,
        totalTokens: 32_000,
        running: false
      }
    ],
    settings: {
      defaultTargetAgent: 'antigravity',
      defaultTemplate: 'continue',
      includeTerminalOutput: true,
      terminalLines: 80,
      autoFocusLaunched: true
    },
    history: [],
    ...overrides
  }
}

test('renders active workspace and executes a handoff from the form', async () => {
  let receivedInput: ExecuteHandoffInput | null = null
  const snap = makeSnapshot()

  const host = mockHost({
    requests: {
      'handoff.snapshot': () => snap,
      'handoff.execute': (input) => {
        receivedInput = input
        return {
          record: {
            id: 'ho-1',
            createdAt: 1_796_644_500_000,
            workspaceId: input.workspaceId,
            workspaceName: 'BLG · Otomasyon',
            branch: 'main',
            sourceAgent: input.sourceAgent ?? null,
            sourceTitle: input.sourceTitle ?? null,
            sourceSessionId: input.sourceSessionId ?? null,
            targetAgent: input.targetAgent,
            template: input.template,
            instruction: input.instruction ?? '',
            attachedTerminalLines: 12,
            launchedTerminalId: 'term-agy-new'
          },
          terminalId: 'term-agy-new',
          focused: true,
          promptPreview: '# Agent Handoff Brief'
        }
      },
      'handoff.focus': () => ({ focused: true })
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ text: /BLG · Otomasyon/ }))

  await view.type({ label: 'Next instruction (optional)' }, 'Take over with Gemini')
  await view.press({ text: 'Hand Off to Antigravity' })

  assert.ok(receivedInput)
  assert.equal((receivedInput as ExecuteHandoffInput).workspaceId, 'ws-blg')
  assert.equal((receivedInput as ExecuteHandoffInput).targetAgent, 'antigravity')
  assert.equal((receivedInput as ExecuteHandoffInput).sourceAgent, 'dsh')
  assert.equal((receivedInput as ExecuteHandoffInput).instruction, 'Take over with Gemini')
  assert.ok(view.find({ text: /Handed off to Antigravity/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])

  await view.unmount()
})

test('shows empty state when no workspace is focused', async () => {
  const host = mockHost({
    requests: {
      'handoff.snapshot': () => makeSnapshot({ workspace: null, liveAgents: [], recentSessions: [] })
    }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: /No workspace focused/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
