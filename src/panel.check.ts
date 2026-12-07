// Scenarios rendered by `orca plugin check` and `orca plugin shot --scenario`.
import { defineCheck } from 'orca/testing'

const NOW = 1_796_644_000_000

export default defineCheck({
  noWorkspace: {
    results: {
      'workspace.readContext': null
    }
  },
  noTerminalWorkspace: {
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-docs',
        displayName: 'docs-site',
        branch: 'feat/onboarding',
        terminals: []
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-docs',
            kind: 'folder',
            name: 'docs-site',
            path: '/workspaces/docs-site',
            branch: 'feat/onboarding',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'agents.list': {
        agents: []
      },
      'agent.listSessions': {
        sessions: [],
        truncated: false
      }
    }
  },
  activeWorkspace: {
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-api',
        displayName: 'acme-api',
        branch: 'feat/auth-refresh',
        terminals: [{ id: 'term-dsh-1', title: 'DeepSeek Harness' }]
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-api',
            kind: 'worktree',
            name: 'acme-api',
            path: '/workspaces/acme-api',
            branch: 'feat/auth-refresh',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'agents.list': {
        agents: [
          {
            terminalId: 'term-dsh-1',
            title: 'Token Refresh Flow',
            agent: 'dsh',
            state: 'done',
            stateStartedAt: NOW - 120_000,
            sessionId: 'sess-dsh-1',
            task: null
          },
          {
            terminalId: 'term-agy-1',
            title: 'Middleware Refactor',
            agent: 'antigravity',
            state: 'working',
            stateStartedAt: NOW - 30_000,
            sessionId: 'sess-agy-1',
            task: null
          }
        ]
      },
      'agent.listSessions': {
        sessions: [
          {
            sessionId: 'sess-claude-old',
            agent: 'claude',
            title: 'Rate Limiter Benchmarks',
            workspaceId: 'ws-api',
            hostId: 'local',
            branch: 'feat/auth-refresh',
            createdAt: NOW - 3_600_000,
            updatedAt: NOW - 1_800_000,
            messageCount: 24,
            totalTokens: 48_200,
            running: false
          }
        ],
        truncated: false
      }
    },
    storage: {
      'handoff.noteTemplates.v1': [
        {
          id: 'tpl_demo_1',
          name: 'PR Readiness Check',
          body: 'Run full test suite, verify types, and list any breaking changes before merging.'
        }
      ],
      'handoff.history.v1': [
        {
          id: 'ho_demo_1',
          createdAt: NOW - 600_000,
          workspaceId: 'ws-api',
          workspaceName: 'acme-api',
          branch: 'feat/auth-refresh',
          sourceAgent: 'dsh',
          sourceTitle: 'Token Refresh Flow',
          sourceSessionId: 'sess-dsh-1',
          targetAgent: 'antigravity',
          template: 'continue',
          instruction: 'Verify refresh token rotation edge cases and add unit tests.',
          attachedTerminalLines: 45,
          terminalStatus: 'attached',
          launchedTerminalId: 'term-agy-2'
        }
      ]
    }
  }
})
