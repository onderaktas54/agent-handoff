import { assert, mockHost, mount, test } from 'orca/testing'
import type { ExecuteHandoffInput, HandoffSnapshot, NoteTemplate } from './protocol'
import * as panel from './panel'

function makeSnapshot(overrides?: Partial<HandoffSnapshot>): HandoffSnapshot {
  return {
    workspace: {
      id: 'ws-api',
      name: 'acme-api',
      branch: 'main',
      path: '/work/acme-api',
      kind: 'worktree'
    },
    liveAgents: [
      {
        terminalId: 'term-dsh-1',
        title: 'Auth Flow',
        agent: 'dsh',
        state: 'done',
        stateStartedAt: 1_796_644_000_000,
        sessionId: 'sess-dsh-1',
        taskTitle: null
      }
    ],
    recentSessions: [
      {
        sessionId: 'sess-claude-old',
        agent: 'claude',
        title: 'Rate Limiter',
        workspaceId: 'ws-api',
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
    customNoteTemplates: [],
    hasLiveTerminals: true,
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
            workspaceName: 'acme-api',
            branch: 'main',
            sourceAgent: input.sourceAgent ?? null,
            sourceTitle: input.sourceTitle ?? null,
            sourceSessionId: input.sourceSessionId ?? null,
            targetAgent: input.targetAgent,
            template: input.template,
            instruction: input.instruction ?? '',
            attachedTerminalLines: 12,
            terminalStatus: 'attached',
            launchedTerminalId: 'term-agy-new'
          },
          terminalId: 'term-agy-new',
          focused: true,
          promptPreview: '# Agent Handoff Brief',
          terminalStatus: 'attached'
        }
      },
      'handoff.focus': () => ({ focused: true })
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ text: /acme-api/ }))

  await view.type({ label: 'Next instruction (optional)' }, 'Take over with Gemini')
  await view.press({ text: 'Hand Off to Antigravity' })

  assert.ok(receivedInput)
  assert.equal((receivedInput as ExecuteHandoffInput).workspaceId, 'ws-api')
  assert.equal((receivedInput as ExecuteHandoffInput).targetAgent, 'antigravity')
  assert.equal((receivedInput as ExecuteHandoffInput).sourceAgent, 'dsh')
  assert.equal((receivedInput as ExecuteHandoffInput).instruction, 'Take over with Gemini')
  assert.ok(view.find({ text: /Handed off to Antigravity/ }))
  assert.ok(view.find({ text: /Attached 12 lines/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])

  await view.unmount()
})

test('shows clean no-terminal fallback messaging and succeeds when workspace has no live terminals', async () => {
  const snap = makeSnapshot({
    liveAgents: [],
    recentSessions: [],
    hasLiveTerminals: false
  })

  const host = mockHost({
    requests: {
      'handoff.snapshot': () => snap,
      'handoff.execute': (input) => ({
        record: {
          id: 'ho-noterm',
          createdAt: 1_796_644_600_000,
          workspaceId: input.workspaceId,
          workspaceName: 'acme-api',
          branch: 'main',
          sourceAgent: null,
          sourceTitle: null,
          sourceSessionId: null,
          targetAgent: input.targetAgent,
          template: input.template,
          instruction: input.instruction ?? '',
          attachedTerminalLines: 0,
          terminalStatus: 'no-source-terminal',
          launchedTerminalId: ''
        },
        terminalId: '',
        focused: false,
        promptPreview: '# Agent Handoff Brief',
        terminalStatus: 'no-source-terminal'
      })
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ text: /Workspace-only handoff/ }))
  assert.ok(view.find({ text: /no terminal required/ }))

  await view.press({ text: 'Hand Off to Antigravity' })
  assert.ok(view.find({ text: /No live source terminal/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])

  await view.unmount()
})

test('saves and deletes custom note templates and fetches prompt preview', async () => {
  let savedTemplates: NoteTemplate[] = []
  let previewCalls = 0

  const host = mockHost({
    requests: {
      'handoff.snapshot': () => makeSnapshot({ customNoteTemplates: savedTemplates }),
      'handoff.preview': (input) => {
        previewCalls += 1
        return {
          prompt: `# Agent Handoff Brief\n- Target: ${input.targetAgent}\n## User Instructions\n${input.instruction ?? ''}\n## Recent Source Output\n\`\`\`text\nOK 200\n\`\`\``,
          attachedLines: 1,
          terminalStatus: 'attached',
          charCount: 110
        }
      },
      'handoff.saveNoteTemplate': (input) => {
        const created: NoteTemplate = {
          id: 'tpl-custom-1',
          name: input.name,
          body: input.body
        }
        savedTemplates = [created]
        return { template: created, templates: savedTemplates }
      },
      'handoff.deleteNoteTemplate': () => {
        savedTemplates = []
        return { deleted: true, templates: [] }
      }
    }
  })

  const view = await mount(panel, { host })

  // Applying a built-in preset populates the instruction field
  await view.select({ label: 'Quick note template' }, 'builtin:root-cause')
  assert.ok(view.find({ text: /Applied "Root-Cause Fix"/ }))
  assert.match(String(view.valueOf({ label: 'Next instruction (optional)' })), /pinpoint the root cause/)

  await view.type(
    { label: 'Next instruction (optional)' },
    'Check SQL migrations carefully',
    { replace: true }
  )

  // Expand Custom Note Templates collapsible
  await view.toggle({ label: 'Custom Note Templates' })
  await view.type({ label: 'Template name' }, 'Migration Audit')
  await view.press({ text: 'Save Current Note' })

  assert.ok(view.find({ text: /Saved template "Migration Audit"/ }))
  assert.ok(view.find({ text: /Migration Audit/ }))

  // Expand Preview Handoff Brief collapsible (automatically fetches preview)
  await view.toggle({ label: 'Preview Handoff Brief' })
  assert.equal(previewCalls, 1)
  assert.ok(view.find({ text: /1 terminal lines/ }))

  // Manual refresh fetches again
  await view.press({ text: 'Refresh Preview' })
  assert.equal(previewCalls, 2)

  await view.press({ text: 'Delete' })
  assert.ok(view.find({ text: /Template removed/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])

  await view.unmount()
})

test('shows empty state when no workspace is focused', async () => {
  const host = mockHost({
    requests: {
      'handoff.snapshot': () =>
        makeSnapshot({
          workspace: null,
          liveAgents: [],
          recentSessions: [],
          hasLiveTerminals: false
        })
    }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: /No workspace focused/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
