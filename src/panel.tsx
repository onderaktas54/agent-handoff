// Agent Handoff sidebar panel — built with Orca native declarative components.
import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  EmptyState,
  Heading,
  IconButton,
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
import { AGENT_CATALOG, agentLabel, HANDOFF_TEMPLATES, isAgentId, isTemplateId } from './handoff'
import type {
  AgentId,
  HandoffRecord,
  HandoffSnapshot,
  HandoffTemplateId,
  LiveAgentInfo,
  PastSessionInfo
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
    set(feedback, {
      tone: 'success',
      title: `Handed off to ${agentLabel(target)}`,
      detail:
        result.record.attachedTerminalLines > 0
          ? `Launched with ${result.record.attachedTerminalLines} lines of captured context.`
          : 'Launched with workspace & session brief.',
      terminalId: result.terminalId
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
    await plugin.request('handoff.focus', { terminalId })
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

function HandoffForm({ data }: { data: HandoffSnapshot }) {
  const target = read(targetAgent)
  const tpl = read(template)
  const sourceKey = read(selectedSourceKey)
  const note = read(instruction)
  const attachTerm = read(includeTerminalOutput)
  const busy = read(submitting)
  const banner = read(feedback)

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

      <Card title="Transfer Context" description="Launch another agent with a structured brief from this workspace.">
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

          <Textarea
            label="Next instruction (optional)"
            value={note}
            rows={4}
            placeholder="e.g. Take over the Cloudflare 403 debug, inspect recent diffs, and test a fix..."
            onChange={(value) => set(instruction, value)}
            onSubmit={() => {
              void runHandoff()
            }}
          />

          <Switch
            label="Attach recent terminal output"
            checked={attachTerm}
            onChange={(checked) => set(includeTerminalOutput, checked)}
          />

          {effectiveSource ? (
            <Text muted size="xs">
              Source: {agentLabel(effectiveSource.agent)}
              {effectiveSource.title ? ` — ${effectiveSource.title}` : ''}
              {effectiveSource.terminalId ? ' (terminal capture ready)' : ''}
            </Text>
          ) : (
            <Text muted size="xs">
              Will brief {agentLabel(target)} on {data.workspace?.name ?? 'current workspace'}.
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
