// Agent Handoff sidebar panel — built with Orca native declarative components.
import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  CodeView,
  Collapsible,
  EmptyState,
  Heading,
  IconButton,
  Input,
  List,
  ListItem,
  on,
  plugin,
  read,
  RelativeTime,
  Row,
  Select,
  Separator,
  set,
  Spinner,
  Stack,
  Switch,
  Tab,
  Tabs,
  Text,
  Textarea,
  type PanelContext,
  type Tone
} from 'orca'
import {
  AGENT_CATALOG,
  agentLabel,
  buildHandoffPrompt,
  BUILTIN_NOTE_TEMPLATES,
  describeTerminalStatus,
  HANDOFF_TEMPLATES,
  isAgentId,
  isTemplateId
} from './handoff'
import type {
  AgentId,
  HandoffRecord,
  HandoffSnapshot,
  HandoffTemplateId,
  LiveAgentInfo,
  NoteTemplate,
  PastSessionInfo,
  PreviewHandoffOutput,
  TerminalCaptureStatus
} from './protocol'

type FeedbackBanner = {
  tone: Tone
  title: string
  detail: string
  terminalId?: string
}

type SourceSelection = {
  key: string
  agent: string | null
  title: string | null
  sessionId: string | null
  terminalId: string | null
}

const snapshot = atom<HandoffSnapshot | null>(null)
const loading = atom<boolean>(true)
const submitting = atom<boolean>(false)
const loadError = atom<string | null>(null)
const feedback = atom<FeedbackBanner | null>(null)

const activeTab = atom('activeTab', 'handoff', { persist: 'plugin' })
const selectedSourceKey = atom('sourceKey', 'auto')
const targetAgent = atom<AgentId>('targetAgent', 'antigravity', { persist: 'plugin' })
const template = atom<HandoffTemplateId>('template', 'continue', { persist: 'plugin' })
const instruction = atom('instruction', '', { persist: 'workspace' })
const includeTerminalOutput = atom('includeTerminalOutput', true, { persist: 'plugin' })
const settingsHydrated = atom(false)

const newTemplateName = atom<string>('')
const savingTemplate = atom<boolean>(false)
const templateNotice = atom<{ tone: Tone; text: string } | null>(null)

const previewOpen = atom<boolean>(false)
const previewLoading = atom<boolean>(false)
const previewResult = atom<PreviewHandoffOutput | null>(null)
const previewSignature = atom<string>('')
const previewError = atom<string | null>(null)
const openingUnifiedChat = atom<boolean>(false)

function stateTone(state: LiveAgentInfo['state']): Tone {
  switch (state) {
    case 'working':
      return 'accent'
    case 'waiting':
    case 'blocked':
      return 'warning'
    case 'done':
      return 'success'
  }
}

function sourceOptions(data: HandoffSnapshot): {
  options: { value: string; label: string }[]
  map: Map<string, SourceSelection>
} {
  const map = new Map<string, SourceSelection>()
  const options: { value: string; label: string }[] = [
    { value: 'auto', label: 'Auto (active agent in workspace)' },
    { value: 'workspace', label: 'Workspace context only (no source session)' }
  ]

  data.liveAgents.forEach((agent, index) => {
    const key = `live:${agent.terminalId ?? agent.sessionId ?? index}`
    const title = agent.title || agentLabel(agent.agent)
    const status = agent.state
    options.push({
      value: key,
      label: `[Live · ${status}] ${agentLabel(agent.agent)} — ${title}`
    })
    map.set(key, {
      key,
      agent: agent.agent,
      title: agent.title,
      sessionId: agent.sessionId,
      terminalId: agent.terminalId
    })
  })

  for (const session of data.recentSessions) {
    const key = `session:${session.sessionId}`
    const title = session.title || session.sessionId.slice(0, 12)
    options.push({
      value: key,
      label: `[Session] ${agentLabel(session.agent)} — ${title}`
    })
    map.set(key, {
      key,
      agent: session.agent,
      title: session.title,
      sessionId: session.sessionId,
      terminalId: null
    })
  }

  return { options, map }
}

function resolveSource(data: HandoffSnapshot, key: string, target: AgentId): SourceSelection | null {
  if (key === 'workspace') return null
  const { map } = sourceOptions(data)
  if (key !== 'auto') {
    const explicit = map.get(key)
    if (explicit) return explicit
  }
  const preferredLive =
    data.liveAgents.find((item) => item.agent !== target) ?? data.liveAgents[0] ?? null
  if (preferredLive) {
    return {
      key: 'auto',
      agent: preferredLive.agent,
      title: preferredLive.title,
      sessionId: preferredLive.sessionId,
      terminalId: preferredLive.terminalId
    }
  }
  const preferredSession =
    data.recentSessions.find((item) => item.agent !== target) ?? data.recentSessions[0] ?? null
  if (preferredSession) {
    return {
      key: 'auto',
      agent: preferredSession.agent,
      title: preferredSession.title,
      sessionId: preferredSession.sessionId,
      terminalId: null
    }
  }
  return null
}

async function refreshSnapshot(): Promise<void> {
  set(loadError, null)
  try {
    const data = await plugin.request('handoff.snapshot')
    set(snapshot, data)
    if (!read(settingsHydrated)) {
      set(targetAgent, data.settings.defaultTargetAgent)
      set(template, data.settings.defaultTemplate)
      set(includeTerminalOutput, data.settings.includeTerminalOutput)
      set(settingsHydrated, true)
    }
  } catch (err) {
    set(loadError, err instanceof Error ? err.message : 'Failed to load workspace state.')
  } finally {
    set(loading, false)
  }
}

function buildFormSignature(
  data: HandoffSnapshot,
  source: SourceSelection | null,
  target: AgentId,
  tpl: HandoffTemplateId,
  note: string,
  attachTerm: boolean
): string {
  return JSON.stringify({
    w: data.workspace?.id ?? '',
    s: source?.key ?? 'workspace',
    sa: source?.agent ?? null,
    st: source?.title ?? null,
    ss: source?.sessionId ?? null,
    stm: source?.terminalId ?? null,
    t: target,
    m: tpl,
    i: note.trim(),
    a: attachTerm
  })
}

async function fetchPromptPreview(): Promise<void> {
  const data = read(snapshot)
  if (!data?.workspace) return

  const target = read(targetAgent)
  const tpl = read(template)
  const note = read(instruction)
  const attachTerm = read(includeTerminalOutput)
  const source = resolveSource(data, read(selectedSourceKey), target)
  const sig = buildFormSignature(data, source, target, tpl, note, attachTerm)

  set(previewLoading, true)
  set(previewError, null)
  try {
    const res = await plugin.request('handoff.preview', {
      workspaceId: data.workspace.id,
      sourceAgent: source?.agent ?? null,
      sourceTitle: source?.title ?? null,
      sourceSessionId: source?.sessionId ?? null,
      sourceTerminalId: source?.terminalId ?? null,
      targetAgent: target,
      template: tpl,
      instruction: note,
      includeTerminalOutput: attachTerm
    })
    set(previewResult, res)
    set(previewSignature, sig)
  } catch (err) {
    set(previewError, err instanceof Error ? err.message : 'Could not load terminal preview.')
  } finally {
    set(previewLoading, false)
  }
}

async function saveCustomNoteTemplate(): Promise<void> {
  const name = read(newTemplateName).trim()
  const body = read(instruction).trim()
  if (!name || !body || read(savingTemplate)) return

  set(savingTemplate, true)
  set(templateNotice, null)
  try {
    const res = await plugin.request('handoff.saveNoteTemplate', { name, body })
    const current = read(snapshot)
    if (current) {
      set(snapshot, { ...current, customNoteTemplates: res.templates })
    }
    set(newTemplateName, '')
    set(templateNotice, { tone: 'success', text: `Saved template "${res.template.name}".` })
  } catch (err) {
    set(templateNotice, {
      tone: 'danger',
      text: err instanceof Error ? err.message : 'Could not save template.'
    })
  } finally {
    set(savingTemplate, false)
  }
}

async function deleteCustomNoteTemplate(id: string): Promise<void> {
  set(templateNotice, null)
  try {
    const res = await plugin.request('handoff.deleteNoteTemplate', { id })
    const current = read(snapshot)
    if (current) {
      set(snapshot, { ...current, customNoteTemplates: res.templates })
    }
    if (res.deleted) {
      set(templateNotice, { tone: 'neutral', text: 'Template removed.' })
    }
  } catch (err) {
    set(templateNotice, {
      tone: 'danger',
      text: err instanceof Error ? err.message : 'Could not delete template.'
    })
  }
}

function applyNoteTemplate(allTemplates: readonly NoteTemplate[], templateId: string): void {
  const match = allTemplates.find((item) => item.id === templateId)
  if (!match) return
  set(instruction, match.body)
  set(templateNotice, { tone: 'accent', text: `Applied "${match.name}".` })
}

async function openUnifiedChat(importSession?: {
  orcaSessionId?: string
  agent?: string
  title?: string
}): Promise<void> {
  const data = read(snapshot)
  if (!data?.workspace || read(openingUnifiedChat)) return

  set(openingUnifiedChat, true)
  set(feedback, null)
  try {
    const res = await plugin.request('chat.create', {
      workspaceId: data.workspace.id,
      importOrcaSessionId: importSession?.orcaSessionId,
      importAgent: importSession?.agent,
      importTitle: importSession?.title
    })
    set(feedback, {
      tone: 'success',
      title: res.importedCount > 0 ? 'Imported into Unified Chat' : 'Unified Chat opened',
      detail:
        res.importedCount > 0
          ? `Opened ${res.path} with ${res.importedCount} imported message${res.importedCount === 1 ? '' : 's'}. Switch models anytime in the bottom-right picker.`
          : `Opened ${res.path} in the center pane. Switch between Antigravity, Codex, DeepSeek, and Claude in the same thread.`
    })
  } catch (err) {
    set(feedback, {
      tone: 'danger',
      title: 'Could not open Unified Chat',
      detail: err instanceof Error ? err.message : 'Failed to create unified chat tab.'
    })
  } finally {
    set(openingUnifiedChat, false)
  }
}

async function runHandoff(): Promise<void> {
  const data = read(snapshot)
  if (!data?.workspace || read(submitting)) return

  const target = read(targetAgent)
  const source = resolveSource(data, read(selectedSourceKey), target)

  set(submitting, true)
  set(feedback, null)
  try {
    const result = await plugin.request('handoff.execute', {
      workspaceId: data.workspace.id,
      sourceAgent: source?.agent ?? null,
      sourceTitle: source?.title ?? null,
      sourceSessionId: source?.sessionId ?? null,
      sourceTerminalId: source?.terminalId ?? null,
      targetAgent: target,
      template: read(template),
      instruction: read(instruction),
      includeTerminalOutput: read(includeTerminalOutput)
    })
    set(instruction, '')
    set(previewResult, null)
    set(previewSignature, '')
    set(feedback, {
      tone: 'success',
      title: `Handed off to ${agentLabel(target)}`,
      detail: describeTerminalStatus(
        result.terminalStatus ?? (result.record.attachedTerminalLines > 0 ? 'attached' : 'no-source-terminal'),
        result.record.attachedTerminalLines
      ),
      terminalId: result.terminalId || undefined
    })
    await refreshSnapshot()
  } catch (err) {
    set(feedback, {
      tone: 'danger',
      title: 'Handoff failed',
      detail: err instanceof Error ? err.message : 'Could not launch the target agent.'
    })
  } finally {
    set(submitting, false)
  }
}

async function resumeSession(session: PastSessionInfo): Promise<void> {
  const data = read(snapshot)
  const workspaceId = session.workspaceId ?? data?.workspace?.id
  if (!workspaceId) return
  set(feedback, null)
  try {
    const res = await plugin.request('handoff.resume', {
      workspaceId,
      agent: session.agent,
      sessionId: session.sessionId
    })
    set(feedback, {
      tone: 'success',
      title: res.started
        ? `Resumed ${agentLabel(session.agent)}`
        : `${agentLabel(session.agent)} is already running`,
      detail: session.title || session.sessionId,
      terminalId: res.terminalId
    })
    await refreshSnapshot()
  } catch (err) {
    set(feedback, {
      tone: 'danger',
      title: 'Resume failed',
      detail: err instanceof Error ? err.message : 'Could not resume session.'
    })
  }
}

async function focusTerminal(terminalId: string): Promise<void> {
  try {
    const res = await plugin.request('handoff.focus', { terminalId })
    if (!res.focused) {
      set(feedback, {
        tone: 'warning',
        title: 'Could not focus pane',
        detail: 'The target terminal pane is no longer open or focus is unavailable.'
      })
    }
  } catch (err) {
    set(feedback, {
      tone: 'warning',
      title: 'Could not focus pane',
      detail: err instanceof Error ? err.message : 'Pane may have closed.'
    })
  }
}

function pickSourceForHandoff(key: string): void {
  set(selectedSourceKey, key)
  set(activeTab, 'handoff')
}

async function rerunHistory(item: HandoffRecord): Promise<void> {
  set(targetAgent, item.targetAgent)
  set(template, item.template)
  set(instruction, item.instruction)
  set(
    selectedSourceKey,
    item.sourceSessionId ? `session:${item.sourceSessionId}` : 'auto'
  )
  set(activeTab, 'handoff')
}

async function clearHistory(): Promise<void> {
  await plugin.request('handoff.clearHistory')
  const current = read(snapshot)
  if (current) {
    set(snapshot, { ...current, history: [] })
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('handoff.updated', ({ history }) => {
      const current = read(snapshot)
      if (current) {
        set(snapshot, { ...current, history })
      }
    }),
    plugin.on('handoff.noteTemplatesUpdated', ({ templates }) => {
      const current = read(snapshot)
      if (current) {
        set(snapshot, { ...current, customNoteTemplates: templates })
      }
    }),
    plugin.on('handoff.refresh', () => {
      void refreshSnapshot()
    }),
    on('workspace.changed', () => {
      void refreshSnapshot()
    }),
    on('agent.status.changed', () => {
      void refreshSnapshot()
    })
  )
  void refreshSnapshot()
}

function previewTone(status: TerminalCaptureStatus): Tone {
  switch (status) {
    case 'attached':
      return 'success'
    case 'disabled':
      return 'neutral'
    case 'no-source-terminal':
    case 'empty':
      return 'accent'
    case 'unavailable':
      return 'warning'
  }
}

function previewStatusLabel(status: TerminalCaptureStatus, lines: number): string {
  switch (status) {
    case 'attached':
      return `${lines} terminal lines`
    case 'disabled':
      return 'Terminal output off'
    case 'no-source-terminal':
      return 'Workspace fallback (no terminal)'
    case 'empty':
      return 'Terminal empty (fallback)'
    case 'unavailable':
      return 'Terminal unavailable (fallback)'
  }
}

function HandoffForm({ data }: { data: HandoffSnapshot }) {
  const target = read(targetAgent)
  const tpl = read(template)
  const sourceKey = read(selectedSourceKey)
  const note = read(instruction)
  const attachTerm = read(includeTerminalOutput)
  const busy = read(submitting)
  const banner = read(feedback)

  const tplName = read(newTemplateName)
  const isSavingTpl = read(savingTemplate)
  const tplMsg = read(templateNotice)

  const isPreviewOpen = read(previewOpen)
  const isPreviewLoading = read(previewLoading)
  const fetchedPreview = read(previewResult)
  const fetchedSig = read(previewSignature)
  const prevErr = read(previewError)
  const isOpeningChat = read(openingUnifiedChat)

  const { options: srcOptions } = sourceOptions(data)
  const effectiveSource = resolveSource(data, sourceKey, target)
  const agentOptions = AGENT_CATALOG.map((entry) => ({
    value: entry.id,
    label: entry.label
  }))
  const templateOptions = HANDOFF_TEMPLATES.map((entry) => ({
    value: entry.id,
    label: entry.label
  }))

  const customTemplates = data.customNoteTemplates ?? []
  const allNoteTemplates: NoteTemplate[] = [...customTemplates, ...BUILTIN_NOTE_TEMPLATES]
  const noteTemplateOptions = [
    ...customTemplates.map((item) => ({
      value: item.id,
      label: `[Custom] ${item.name}`
    })),
    ...BUILTIN_NOTE_TEMPLATES.map((item) => ({
      value: item.id,
      label: `[Preset] ${item.name}`
    }))
  ]

  const currentSig = buildFormSignature(data, effectiveSource, target, tpl, note, attachTerm)
  const hasFreshWorkerPreview = fetchedPreview !== null && fetchedSig === currentSig

  const localTerminalStatus: TerminalCaptureStatus = !attachTerm
    ? 'disabled'
    : effectiveSource?.terminalId
      ? 'attached'
      : 'no-source-terminal'

  const localBuilt = buildHandoffPrompt({
    workspaceName: data.workspace?.name ?? 'Workspace',
    branch: data.workspace?.branch ?? '',
    workspacePath: data.workspace?.path ?? null,
    sourceAgent: effectiveSource?.agent ?? null,
    sourceTitle: effectiveSource?.title ?? null,
    sourceSessionId: effectiveSource?.sessionId ?? null,
    targetAgent: target,
    template: tpl,
    instruction: note,
    terminalLines: [],
    terminalStatus:
      localTerminalStatus === 'attached' ? undefined : localTerminalStatus
  })

  const previewPrompt = hasFreshWorkerPreview ? fetchedPreview.prompt : localBuilt.prompt
  const previewStatus = hasFreshWorkerPreview ? fetchedPreview.terminalStatus : localTerminalStatus
  const previewAttachedLines = hasFreshWorkerPreview ? fetchedPreview.attachedLines : 0
  const needsLiveTerminalFetch =
    !hasFreshWorkerPreview && attachTerm && Boolean(effectiveSource?.terminalId)

  return (
    <Stack gap="md">
      {banner ? (
        <Callout tone={banner.tone} title={banner.title}>
          <Stack gap="xs">
            <Text size="xs">{banner.detail}</Text>
            {banner.terminalId ? (
              <Row gap="xs">
                <Button
                  size="xs"
                  variant="outline"
                  icon="next"
                  onPress={() => focusTerminal(banner.terminalId!)}
                >
                  Focus Agent
                </Button>
              </Row>
            ) : null}
          </Stack>
        </Callout>
      ) : null}

      <Card
        title="Unified Multi-Agent Chat (T3-Style)"
        description="Stay in one conversation tab and switch between Antigravity, Codex, DeepSeek, and Claude mid-thread with automatic context handoff."
      >
        <Row gap="xs" wrap>
          <Button
            tone="accent"
            icon="agent"
            disabled={isOpeningChat || !data.workspace}
            onPress={() => {
              void openUnifiedChat()
            }}
          >
            {isOpeningChat ? 'Opening…' : 'New Unified Chat (Mod+Shift+U)'}
          </Button>
        </Row>
      </Card>

      <Card
        title="Transfer Context"
        description="Launch another agent with a structured brief from this workspace."
      >
        <Stack gap="sm">
          <Select
            label="From conversation"
            value={srcOptions.some((o) => o.value === sourceKey) ? sourceKey : 'auto'}
            options={srcOptions}
            onChange={(value) => set(selectedSourceKey, value)}
          />

          <Select
            label="Hand off to agent"
            value={target}
            options={agentOptions}
            onChange={(value) => {
              if (isAgentId(value)) set(targetAgent, value)
            }}
          />

          <Select
            label="Handoff mode"
            value={tpl}
            options={templateOptions}
            onChange={(value) => {
              if (isTemplateId(value)) set(template, value)
            }}
          />

          <Select
            label="Quick note template"
            placeholder="Insert a note template…"
            options={noteTemplateOptions}
            onChange={(value) => {
              if (value) applyNoteTemplate(allNoteTemplates, value)
            }}
          />

          <Textarea
            label="Next instruction (optional)"
            value={note}
            rows={4}
            placeholder="e.g. Take over the API debug, inspect recent diffs, and verify a fix..."
            onChange={(value) => set(instruction, value)}
            onSubmit={() => {
              void runHandoff()
            }}
          />

          {tplMsg ? (
            <Text tone={tplMsg.tone} size="xs">
              {tplMsg.text}
            </Text>
          ) : null}

          <Switch
            label="Attach recent terminal output"
            checked={attachTerm}
            onChange={(checked) => set(includeTerminalOutput, checked)}
          />

          {effectiveSource ? (
            <Text muted size="xs">
              Source: {agentLabel(effectiveSource.agent)}
              {effectiveSource.title ? ` — ${effectiveSource.title}` : ''}
              {effectiveSource.terminalId
                ? ' (terminal capture ready)'
                : ' (no live terminal — workspace & session brief fallback)'}
            </Text>
          ) : (
            <Text muted size="xs">
              Workspace-only handoff — will brief {agentLabel(target)} on{' '}
              {data.workspace?.name ?? 'current workspace'} (no terminal required).
            </Text>
          )}

          <Button
            tone="accent"
            icon="rocket"
            disabled={busy || !data.workspace}
            onPress={runHandoff}
          >
            {busy ? 'Launching…' : `Hand Off to ${agentLabel(target)}`}
          </Button>
        </Stack>
      </Card>

      <Collapsible
        title="Preview Handoff Brief"
        description={`${previewPrompt.length} chars · ${previewStatusLabel(previewStatus, previewAttachedLines)}`}
        open={isPreviewOpen}
        onChange={(open) => {
          set(previewOpen, open)
          if (open && !hasFreshWorkerPreview) {
            void fetchPromptPreview()
          }
        }}
      >
        <Stack gap="sm">
          <Row justify="between" align="center" wrap>
            <Row gap="xs" align="center" wrap>
              <Badge tone={previewTone(previewStatus)}>
                {needsLiveTerminalFetch
                  ? 'Terminal preview pending'
                  : previewStatusLabel(previewStatus, previewAttachedLines)}
              </Badge>
              <Text muted size="xs">
                {previewPrompt.length} chars
              </Text>
            </Row>
            <Button
              size="xs"
              variant="outline"
              icon="refresh"
              disabled={isPreviewLoading}
              onPress={() => {
                void fetchPromptPreview()
              }}
            >
              {isPreviewLoading ? 'Loading…' : 'Refresh Preview'}
            </Button>
          </Row>

          {prevErr ? (
            <Callout tone="warning" title="Preview fallback">
              <Text size="xs">{prevErr}</Text>
            </Callout>
          ) : null}

          <CodeView
            code={previewPrompt}
            language="markdown"
            label="Handoff prompt preview"
            wrap
            maxHeight="md"
          />
        </Stack>
      </Collapsible>

      <Collapsible
        title="Custom Note Templates"
        description={
          customTemplates.length > 0
            ? `${customTemplates.length} saved custom template${customTemplates.length === 1 ? '' : 's'}`
            : 'Save reusable handoff instructions'
        }
      >
        <Stack gap="sm">
          <Input
            label="Template name"
            value={tplName}
            maxLength={80}
            placeholder="e.g. Security audit checklist"
            onChange={(value) => set(newTemplateName, value)}
            onSubmit={() => {
              void saveCustomNoteTemplate()
            }}
          />
          <Row gap="xs" align="center" wrap>
            <Button
              size="xs"
              variant="outline"
              icon="add"
              disabled={isSavingTpl || !tplName.trim() || !note.trim()}
              onPress={() => {
                void saveCustomNoteTemplate()
              }}
            >
              {isSavingTpl ? 'Saving…' : 'Save Current Note'}
            </Button>
            {!note.trim() ? (
              <Text muted size="xs">
                Type an instruction above first.
              </Text>
            ) : null}
          </Row>

          {customTemplates.length > 0 ? (
            <List label="Saved note templates">
              {customTemplates.map((item) => (
                <ListItem
                  key={item.id}
                  icon="file-text"
                  title={item.name}
                  description={item.body.slice(0, 90)}
                >
                  <Row gap="xs" wrap>
                    <Button
                      size="xs"
                      variant="ghost"
                      icon="check"
                      onPress={() => applyNoteTemplate(allNoteTemplates, item.id)}
                    >
                      Apply
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      tone="danger"
                      icon="delete"
                      onPress={() => deleteCustomNoteTemplate(item.id)}
                    >
                      Delete
                    </Button>
                  </Row>
                </ListItem>
              ))}
            </List>
          ) : (
            <Text muted size="xs">
              No custom templates saved yet. Built-in presets are always available in Quick note
              template.
            </Text>
          )}
        </Stack>
      </Collapsible>
    </Stack>
  )
}

function SessionsView({ data }: { data: HandoffSnapshot }) {
  return (
    <Stack gap="md">
      <Card
        title="Active Agents"
        description={`${data.liveAgents.length} running in ${data.workspace?.name ?? 'workspace'}`}
      >
        {data.liveAgents.length === 0 ? (
          <EmptyState
            icon="bot"
            title="No active agents"
            description="Start any agent in this workspace to monitor or hand off from it."
          />
        ) : (
          <Stack gap="sm">
            {data.liveAgents.map((agent, index) => {
              const sourceKey = `live:${agent.terminalId ?? agent.sessionId ?? index}`
              return (
                <Card key={sourceKey}>
                  <Stack gap="xs">
                    <Row justify="between" align="center" wrap>
                      <Text weight="semibold" size="sm" truncate>
                        {agent.title || agentLabel(agent.agent)}
                      </Text>
                      <Badge tone={stateTone(agent.state)}>{agent.state}</Badge>
                    </Row>
                    <Row gap="xs" align="center" wrap>
                      <Badge tone="neutral">{agentLabel(agent.agent)}</Badge>
                      <Text muted size="xs">
                        <RelativeTime at={agent.stateStartedAt} />
                      </Text>
                    </Row>
                    <Row gap="xs" wrap>
                      <Button
                        size="xs"
                        variant="outline"
                        icon="next"
                        onPress={() => pickSourceForHandoff(sourceKey)}
                      >
                        Hand Off From Here
                      </Button>
                      {agent.terminalId ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          icon="terminal"
                          onPress={() => focusTerminal(agent.terminalId!)}
                        >
                          Focus
                        </Button>
                      ) : null}
                    </Row>
                  </Stack>
                </Card>
              )
            })}
          </Stack>
        )}
      </Card>

      <Card
        title="Recent Sessions"
        description="Pick a past session to hand off or resume."
      >
        {data.recentSessions.length === 0 ? (
          <EmptyState
            icon="book"
            title="No recent sessions"
            description="Past agent sessions for this workspace will appear here."
          />
        ) : (
          <Stack gap="sm">
            {data.recentSessions.slice(0, 12).map((session) => (
              <Card key={session.sessionId}>
                <Stack gap="xs">
                  <Row justify="between" align="center" wrap>
                    <Text weight="medium" size="sm" truncate>
                      {session.title || session.sessionId.slice(0, 14)}
                    </Text>
                    <Badge tone={session.running ? 'accent' : 'neutral'}>
                      {agentLabel(session.agent)}
                    </Badge>
                  </Row>
                  <Row gap="sm" align="center" wrap>
                    <Text muted size="xs">
                      {session.messageCount} msgs
                    </Text>
                    <Text muted size="xs">
                      <RelativeTime at={session.updatedAt} />
                    </Text>
                  </Row>
                  <Row gap="xs" wrap>
                    <Button
                      size="xs"
                      variant="outline"
                      icon="next"
                      onPress={() => pickSourceForHandoff(`session:${session.sessionId}`)}
                    >
                      Hand Off
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      icon="play"
                      onPress={() => resumeSession(session)}
                    >
                      {session.running ? 'Open' : 'Resume'}
                    </Button>
                  </Row>
                </Stack>
              </Card>
            ))}
          </Stack>
        )}
      </Card>
    </Stack>
  )
}

function HistoryView({ data }: { data: HandoffSnapshot }) {
  if (data.history.length === 0) {
    return (
      <EmptyState
        icon="activity"
        title="No handoffs yet"
        description="Completed handoffs will be logged here so you can jump back or re-run them."
      />
    )
  }

  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Text muted size="xs">
          {data.history.length} saved handoff{data.history.length === 1 ? '' : 's'}
        </Text>
        <Button size="xs" variant="ghost" tone="danger" icon="delete" onPress={clearHistory}>
          Clear
        </Button>
      </Row>
      <List label="Handoff history">
        {data.history.map((item) => (
          <ListItem
            key={item.id}
            icon="agent"
            title={`${agentLabel(item.sourceAgent)} → ${agentLabel(item.targetAgent)}`}
            description={
              item.instruction
                ? item.instruction.slice(0, 90)
                : `${item.workspaceName} · ${item.template}`
            }
          >
            <Row gap="xs" align="center" wrap>
              <Badge tone="neutral">{item.template}</Badge>
              <Text muted size="xs">
                <RelativeTime at={item.createdAt} />
              </Text>
              <Button
                size="xs"
                variant="ghost"
                icon="refresh"
                onPress={() => rerunHistory(item)}
              >
                Reuse
              </Button>
              {item.launchedTerminalId ? (
                <Button
                  size="xs"
                  variant="ghost"
                  icon="next"
                  onPress={() => focusTerminal(item.launchedTerminalId)}
                >
                  Focus
                </Button>
              ) : null}
            </Row>
          </ListItem>
        ))}
      </List>
    </Stack>
  )
}

export default function Panel() {
  const data = read(snapshot)
  const isLoading = read(loading)
  const err = read(loadError)
  const tab = read(activeTab)

  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Stack gap="none">
          <Heading level={2}>Agent Handoff</Heading>
          {data?.workspace ? (
            <Row gap="xs" align="center" wrap>
              <Text muted size="xs" truncate>
                {data.workspace.name}
              </Text>
              {data.workspace.branch ? (
                <Badge tone="neutral">{data.workspace.branch}</Badge>
              ) : null}
            </Row>
          ) : null}
        </Stack>
        <IconButton
          icon="refresh"
          label="Refresh workspace state"
          variant="ghost"
          size="sm"
          onPress={() => {
            void refreshSnapshot()
          }}
        />
      </Row>

      <Separator />

      {err ? (
        <Callout tone="danger" title="Could not read workspace">
          <Text size="xs">{err}</Text>
        </Callout>
      ) : null}

      {isLoading ? (
        <Row gap="xs" align="center">
          <Spinner label="Loading workspace agents" />
          <Text muted size="xs">
            Reading workspace sessions…
          </Text>
        </Row>
      ) : !data?.workspace ? (
        <EmptyState
          icon="folder"
          title="No workspace focused"
          description="Select a workspace in Orca to hand off conversations between agents."
        />
      ) : (
        <Tabs
          label="Agent Handoff sections"
          value={tab}
          onChange={(next) => set(activeTab, next)}
        >
          <Tab value="handoff" label="Handoff" icon="rocket">
            <HandoffForm data={data} />
          </Tab>
          <Tab
            value="sessions"
            label={`Sessions (${data.liveAgents.length + data.recentSessions.length})`}
            icon="bot"
          >
            <SessionsView data={data} />
          </Tab>
          <Tab value="history" label={`History (${data.history.length})`} icon="activity">
            <HistoryView data={data} />
          </Tab>
        </Tabs>
      )}
    </Stack>
  )
}
