import { assert, test } from 'orca/testing'
import {
  buildPortableHandoffPrompt,
  createEmptyChatDocument,
  formatSelectionLabel,
  needsContextHandoff,
  parseChatDocument
} from './chat-handoff'
import { extractLatestTurnFromEntries } from './orca-cli'

test('detects when a mid-thread model/agent switch requires context handoff', () => {
  const emptyDoc = createEmptyChatDocument({
    id: 'c1',
    workspaceId: 'ws-1',
    workspaceName: 'acme-api',
    workspacePath: '/work/acme-api',
    branch: 'main',
    agent: 'antigravity',
    modelId: 'gemini-4-neon',
    modelLabel: 'Gemini 4 Neon',
    effort: 'high'
  })

  // First message never needs a handoff
  assert.equal(needsContextHandoff(emptyDoc, 'antigravity', 'gemini-4-neon'), false)
  assert.equal(needsContextHandoff(emptyDoc, 'codex', 'gpt-6.2-astra'), false)

  // After a conversation starts on Antigravity / Gemini 4 Neon:
  emptyDoc.activeAgent = 'antigravity'
  emptyDoc.activeModel = 'gemini-4-neon'
  emptyDoc.activeModelLabel = 'Gemini 4 Neon'
  emptyDoc.messages.push(
    { id: 'u1', role: 'user', text: 'Build auth middleware', createdAt: 1000 },
    {
      id: 'a1',
      role: 'assistant',
      text: 'Implemented JWT middleware in src/auth.ts.',
      createdAt: 2000,
      agent: 'antigravity',
      agentName: 'Antigravity',
      modelId: 'gemini-4-neon',
      modelLabel: 'Gemini 4 Neon'
    }
  )

  // Same agent & model -> no handoff needed
  assert.equal(needsContextHandoff(emptyDoc, 'antigravity', 'gemini-4-neon'), false)
  // Switching to Codex -> handoff needed
  assert.equal(needsContextHandoff(emptyDoc, 'codex', 'gpt-6.2-astra'), true)
  // Switching model within same agent -> handoff needed
  assert.equal(needsContextHandoff(emptyDoc, 'antigravity', 'claude-opus-5-5'), true)
})

test('builds a T3-style budgeted portable handoff prompt preserving goal and newest turns', () => {
  const doc = createEmptyChatDocument({
    id: 'c2',
    workspaceId: 'ws-1',
    workspaceName: 'acme-api',
    workspacePath: '/work/acme-api',
    branch: 'feat/auth',
    agent: 'codex',
    modelId: 'gpt-6.2-astra',
    modelLabel: 'GPT-6.2-Astra',
    effort: 'low',
    activeAgent: 'antigravity',
    activeModel: 'gemini-4-neon',
    activeModelLabel: 'Gemini 4 Neon'
  })

  doc.messages.push(
    { id: 'u1', role: 'user', text: 'Original goal: build OAuth2 login flow', createdAt: 1 },
    { id: 'a1', role: 'assistant', text: 'Middle filler '.repeat(120), createdAt: 2 },
    { id: 'u2', role: 'user', text: 'Another middle turn '.repeat(120), createdAt: 3 },
    {
      id: 'a2',
      role: 'assistant',
      text: 'Latest status: refresh token tests pass.',
      createdAt: 4,
      agent: 'antigravity',
      agentName: 'Antigravity',
      modelLabel: 'Gemini 4 Neon',
      tools: [{ name: 'execute', state: 'completed' }]
    }
  )

  const { prompt, includedTurns, omittedTurns } = buildPortableHandoffPrompt({
    doc,
    nextUserMessage: 'Now audit for CSRF vulnerabilities.',
    fromLabel: formatSelectionLabel('Antigravity', 'Gemini 4 Neon', 'high'),
    toLabel: formatSelectionLabel('Codex', 'GPT-6.2-Astra', 'low'),
    threadFilePath: '.orca-handoff/chat-1.handoff-chat',
    maxChars: 2400
  })

  assert.match(prompt, /Switched: Antigravity · Gemini 4 Neon \(high\) → Codex · GPT-6\.2-Astra \(low\)/)
  assert.match(prompt, /Original goal: build OAuth2 login flow/)
  assert.match(prompt, /Latest status: refresh token tests pass\./)
  assert.match(prompt, /Now audit for CSRF vulnerabilities\./)
  assert.match(prompt, /omitted to fit context budget/)
  assert.equal(includedTurns, 2)
  assert.equal(omittedTurns, 2)
})

test('parses valid .handoff-chat documents and extracts latest turn replies & tools', () => {
  const doc = createEmptyChatDocument({
    id: 'c3',
    workspaceId: 'ws-1',
    workspaceName: 'acme-api',
    workspacePath: '/work/acme-api',
    branch: 'main',
    agent: 'dsh',
    modelId: 'deepseek-v4',
    modelLabel: 'DeepSeek V4',
    effort: 'high'
  })
  const parsed = parseChatDocument(JSON.stringify(doc))
  assert.ok(parsed)
  assert.equal(parsed?.id, 'c3')
  assert.equal(parseChatDocument('not-json'), null)

  const extracted = extractLatestTurnFromEntries([
    { kind: 'message', role: 'user', text: 'First question' },
    { kind: 'message', role: 'assistant', text: 'First answer' },
    { kind: 'message', role: 'user', text: 'Second question' },
    { kind: 'tool', name: 'read_file', state: 'completed' },
    { kind: 'message', role: 'assistant', text: 'Second answer with fix' }
  ])
  assert.equal(extracted.assistantCount, 2)
  assert.equal(extracted.assistantText, 'Second answer with fix')
  assert.deepEqual(extracted.tools, [{ name: 'read_file', state: 'completed' }])
})
