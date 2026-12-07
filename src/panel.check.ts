// Scenarios rendered by `orca plugin check` and `orca plugin shot --scenario`.
import { defineCheck } from 'orca/testing'

const NOW = 1_796_644_000_000

export default defineCheck({
  noWorkspace: {
    results: {
      'workspace.readContext': null
    }
  },
  activeWorkspace: {
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-blg',
        displayName: 'BLG · Otomasyon',
        branch: 'main',
        terminals: [{ id: 'term-dsh-1', title: 'DeepSeek Harness' }]
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-blg',
            kind: 'worktree',
            name: 'BLG · Otomasyon',
            path: '/workspaces/blg',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'agents.list': {
        agents: [
          {
            terminalId: 'term-dsh-1',
            title: 'Ana Akış & Bot',
            agent: 'dsh',
            state: 'done',
            stateStartedAt: NOW - 120_000,
            sessionId: 'sess-dsh-1',
            task: null
          },
          {
            terminalId: 'term-agy-1',
            title: 'Provider Setup',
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
            sessionId: 'sess-dsh-old',
            agent: 'dsh',
            title: 'OTP & Hız',
            workspaceId: 'ws-blg',
            hostId: 'local',
            branch: 'main',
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
      'handoff.history.v1': [
        {
          id: 'ho_demo_1',
          createdAt: NOW - 600_000,
          workspaceId: 'ws-blg',
          workspaceName: 'BLG · Otomasyon',
          branch: 'main',
          sourceAgent: 'dsh',
          sourceTitle: 'Ana Akış & Bot',
          sourceSessionId: 'sess-dsh-1',
          targetAgent: 'antigravity',
          template: 'continue',
          instruction: 'Inspect Cloudflare 403 on generateuserotp and test a fix.',
          attachedTerminalLines: 45,
          launchedTerminalId: 'term-agy-2'
        }
      ]
    }
  }
})
