// T3-style Unified Multi-Agent Chat custom editor for `.handoff-chat` files in Orca.
// Runs in Orca's isolated editor frame right in the main center tab area and communicates
// with the trusted worker (`chat.catalog`, `chat.send`, `chat.progress`).
/// <reference types="orca/frame" />
import {
  createEmptyChatDocument,
  formatSelectionLabel,
  needsContextHandoff,
  parseChatDocument,
  sessionKey,
  type UnifiedChatDocument,
  type UnifiedChatMessage,
  type UnifiedChatToolActivity,
  type UnifiedModelOption
} from './chat-handoff'
import type { ChatProgressEvent } from './protocol'

const STYLE = `
  :root {
    --bg: var(--orca-background, #0d1017);
    --surface: var(--orca-card, #141923);
    --surface-2: var(--orca-muted, #1a2130);
    --border: var(--orca-border, rgba(148, 163, 184, 0.18));
    --fg: var(--orca-foreground, #e5e7eb);
    --fg-muted: var(--orca-muted-foreground, #94a3b8);
    --accent: var(--orca-accent, #38bdf8);
    --accent-2: #818cf8;
    --danger: #f87171;
    --success: #4ade80;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    height: 100%;
    width: 100%;
    overflow: hidden;
    background: var(--bg);
    color: var(--fg);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
    font-size: 13.5px;
    line-height: 1.55;
  }
  .app {
    display: flex;
    flex-direction: column;
    height: 100vh;
    width: 100%;
  }
  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 18px;
    border-bottom: 1px solid var(--border);
    background: var(--surface);
    flex-shrink: 0;
  }
  .topbar-left {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .title {
    font-weight: 650;
    font-size: 14px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    background: var(--surface-2);
    border: 1px solid var(--border);
    color: var(--fg-muted);
    white-space: nowrap;
  }
  .pill.accent {
    color: var(--accent);
    border-color: rgba(56, 189, 248, 0.35);
    background: rgba(56, 189, 248, 0.1);
  }
  .topbar-actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .btn-ghost {
    appearance: none;
    background: transparent;
    color: var(--fg-muted);
    border: 1px solid var(--border);
    border-radius: 7px;
    padding: 4px 10px;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
  }
  .btn-ghost:hover {
    color: var(--fg);
    background: var(--surface-2);
  }
  .messages {
    flex: 1;
    overflow-y: auto;
    padding: 20px 24px 28px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .messages-inner {
    width: 100%;
    max-width: 860px;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .empty {
    margin: 48px auto;
    max-width: 520px;
    text-align: center;
    padding: 28px;
    border-radius: 14px;
    border: 1px dashed var(--border);
    background: var(--surface);
  }
  .empty h2 {
    margin: 0 0 8px;
    font-size: 16px;
    font-weight: 650;
  }
  .empty p {
    margin: 0;
    color: var(--fg-muted);
    font-size: 13px;
  }
  .msg-row {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .msg-row.user {
    align-items: flex-end;
  }
  .msg-row.assistant {
    align-items: flex-start;
  }
  .msg-meta {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 11px;
    color: var(--fg-muted);
  }
  .msg-bubble {
    max-width: 88%;
    padding: 11px 14px;
    border-radius: 12px;
    word-break: break-word;
  }
  .msg-row.user .msg-bubble {
    background: rgba(56, 189, 248, 0.14);
    border: 1px solid rgba(56, 189, 248, 0.28);
    white-space: pre-wrap;
  }
  .msg-row.assistant .msg-bubble {
    max-width: 100%;
    width: 100%;
    background: var(--surface);
    border: 1px solid var(--border);
  }
  .md p { margin: 0 0 8px; }
  .md p:last-child { margin-bottom: 0; }
  .md h1, .md h2, .md h3 {
    margin: 12px 0 6px;
    font-weight: 650;
    line-height: 1.3;
  }
  .md h1 { font-size: 16px; }
  .md h2 { font-size: 14.5px; }
  .md h3 { font-size: 13.5px; }
  .md ul, .md ol { margin: 6px 0 8px; padding-left: 20px; }
  .md li { margin: 2px 0; }
  .md code {
    font-family: "Cascadia Code", Consolas, ui-monospace, monospace;
    font-size: 12px;
    padding: 1px 5px;
    border-radius: 5px;
    background: var(--surface-2);
  }
  .md pre {
    margin: 8px 0;
    padding: 10px 12px;
    border-radius: 8px;
    background: #080b12;
    border: 1px solid var(--border);
    overflow-x: auto;
  }
  .md pre code {
    background: transparent;
    padding: 0;
    font-size: 12px;
    line-height: 1.5;
  }
  .tools-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 4px;
  }
  .tool-chip {
    font-family: ui-monospace, Consolas, monospace;
    font-size: 11px;
    padding: 2px 7px;
    border-radius: 6px;
    background: var(--surface-2);
    border: 1px solid var(--border);
    color: var(--fg-muted);
  }
  .handoff-divider {
    display: flex;
    align-items: center;
    gap: 12px;
    margin: 4px 0;
    color: var(--fg-muted);
    font-size: 11.5px;
    font-weight: 600;
  }
  .handoff-divider::before,
  .handoff-divider::after {
    content: "";
    flex: 1;
    height: 1px;
    background: var(--border);
  }
  .handoff-badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 3px 10px;
    border-radius: 999px;
    background: rgba(129, 140, 248, 0.12);
    border: 1px solid rgba(129, 140, 248, 0.35);
    color: #c7d2fe;
  }
  .progress-card {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 10px 14px;
    border-radius: 10px;
    background: var(--surface);
    border: 1px solid rgba(56, 189, 248, 0.3);
  }
  .progress-head {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--accent);
  }
  .pulse-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--accent);
    animation: pulse 1.2s ease-in-out infinite;
  }
  @keyframes pulse {
    0%, 100% { opacity: 0.35; transform: scale(0.85); }
    50% { opacity: 1; transform: scale(1.1); }
  }
  .error-banner {
    padding: 9px 12px;
    border-radius: 9px;
    background: rgba(248, 113, 113, 0.12);
    border: 1px solid rgba(248, 113, 113, 0.35);
    color: #fecaca;
    font-size: 12.5px;
  }

  /* Composer + T3 pending handoff banner */
  .composer-wrap {
    flex-shrink: 0;
    padding: 8px 24px 16px;
    background: var(--bg);
  }
  .composer-inner {
    position: relative;
    width: 100%;
    max-width: 860px;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .pending-handoff {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 12px;
    font-weight: 600;
    color: var(--fg-muted);
    padding: 2px 4px;
  }
  .pending-handoff::before,
  .pending-handoff::after {
    content: "";
    flex: 1;
    height: 1px;
    background: var(--border);
  }
  .pending-handoff-label {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    white-space: nowrap;
  }
  .pending-from { color: var(--accent); }
  .pending-to { color: var(--fg); font-weight: 700; }
  .composer-box {
    display: flex;
    flex-direction: column;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 10px 12px 8px;
    transition: border-color 0.15s ease;
  }
  .composer-box:focus-within {
    border-color: rgba(56, 189, 248, 0.55);
  }
  .composer-input {
    width: 100%;
    min-height: 44px;
    max-height: 200px;
    resize: none;
    border: 0;
    outline: none;
    background: transparent;
    color: var(--fg);
    font: inherit;
    font-size: 13.5px;
    line-height: 1.5;
  }
  .composer-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-top: 6px;
  }
  .composer-hint {
    font-size: 11px;
    color: var(--fg-muted);
  }
  .composer-controls {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .picker-trigger {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 10px;
    border-radius: 8px;
    background: transparent;
    border: 1px solid transparent;
    color: var(--fg);
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
  }
  .picker-trigger:hover {
    background: var(--surface-2);
    border-color: var(--border);
  }
  .picker-effort-tag {
    color: var(--fg-muted);
    font-weight: 500;
  }
  .send-btn {
    appearance: none;
    width: 30px;
    height: 30px;
    border-radius: 50%;
    border: 0;
    background: var(--fg);
    color: var(--bg);
    font-size: 15px;
    font-weight: 800;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .send-btn:disabled {
    opacity: 0.35;
    cursor: not-allowed;
  }

  /* Unified Searchable Model Picker Popover (T3-style) */
  .picker-popover {
    position: absolute;
    right: 0;
    bottom: 58px;
    width: 340px;
    max-width: calc(100vw - 32px);
    background: #151821;
    border: 1px solid rgba(148, 163, 184, 0.28);
    border-radius: 12px;
    box-shadow: 0 18px 48px rgba(0, 0, 0, 0.65);
    overflow: hidden;
    z-index: 40;
    display: flex;
    flex-direction: column;
  }
  .picker-search-wrap {
    padding: 8px 10px;
    border-bottom: 1px solid var(--border);
  }
  .picker-search {
    width: 100%;
    background: #0e1118;
    border: 1px solid var(--border);
    border-radius: 7px;
    padding: 6px 9px;
    color: var(--fg);
    font-size: 12.5px;
    outline: none;
  }
  .picker-list {
    max-height: 280px;
    overflow-y: auto;
    padding: 6px;
  }
  .picker-group-label {
    font-size: 10.5px;
    font-weight: 700;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: var(--fg-muted);
    padding: 6px 8px 3px;
  }
  .picker-item {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 7px 9px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--fg);
    font-size: 12.5px;
    font-weight: 500;
    text-align: left;
    cursor: pointer;
  }
  .picker-item:hover {
    background: rgba(148, 163, 184, 0.12);
  }
  .picker-item.selected {
    background: rgba(56, 189, 248, 0.14);
    color: #e0f2fe;
    font-weight: 600;
  }
  .picker-item.unavailable {
    opacity: 0.5;
  }
  .picker-unavail {
    font-size: 10.5px;
    color: #fbbf24;
  }
  .picker-effort-footer {
    border-top: 1px solid var(--border);
    padding: 8px 10px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    background: #11141c;
  }
  .effort-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .effort-chip {
    border: 1px solid var(--border);
    background: transparent;
    color: var(--fg-muted);
    border-radius: 6px;
    padding: 2px 7px;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
  }
  .effort-chip.active {
    background: rgba(56, 189, 248, 0.18);
    border-color: rgba(56, 189, 248, 0.5);
    color: #e0f2fe;
  }
`

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function appendInlineFormatted(parent: HTMLElement, text: string): void {
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*)/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parent.append(document.createTextNode(text.slice(lastIndex, match.index)))
    }
    const token = match[0]
    if (token.startsWith('`') && token.endsWith('`')) {
      parent.append(el('code', undefined, token.slice(1, -1)))
    } else if (token.startsWith('**') && token.endsWith('**')) {
      parent.append(el('strong', undefined, token.slice(2, -2)))
    }
    lastIndex = match.index + token.length
  }
  if (lastIndex < text.length) {
    parent.append(document.createTextNode(text.slice(lastIndex)))
  }
}

function renderSafeMarkdown(text: string): HTMLElement {
  const container = el('div', 'md')
  const parts = text.split(/(```[\s\S]*?```)/g)

  for (const part of parts) {
    if (part.startsWith('```') && part.endsWith('```')) {
      const inner = part.slice(3, -3)
      const firstNl = inner.indexOf('\n')
      const codeBody = firstNl >= 0 ? inner.slice(firstNl + 1) : inner
      const pre = el('pre')
      pre.append(el('code', undefined, codeBody.replace(/\n$/, '')))
      container.append(pre)
      continue
    }

    const lines = part.split('\n')
    let listEl: HTMLUListElement | null = null
    const flushList = (): void => {
      if (listEl) {
        container.append(listEl)
        listEl = null
      }
    }

    for (const rawLine of lines) {
      const line = rawLine.trimEnd()
      if (!line.trim()) {
        flushList()
        continue
      }
      const h3 = line.match(/^###\s+(.+)/)
      const h2 = line.match(/^##\s+(.+)/)
      const h1 = line.match(/^#\s+(.+)/)
      const li = line.match(/^[-*]\s+(.+)/)

      if (h3) {
        flushList()
        const h = el('h3')
        appendInlineFormatted(h, h3[1])
        container.append(h)
      } else if (h2) {
        flushList()
        const h = el('h2')
        appendInlineFormatted(h, h2[1])
        container.append(h)
      } else if (h1) {
        flushList()
        const h = el('h1')
        appendInlineFormatted(h, h1[1])
        container.append(h)
      } else if (li) {
        if (!listEl) listEl = el('ul')
        const item = el('li')
        appendInlineFormatted(item, li[1])
        listEl.append(item)
      } else {
        flushList()
        const p = el('p')
        appendInlineFormatted(p, line)
        container.append(p)
      }
    }
    flushList()
  }

  return container
}

async function boot(): Promise<void> {
  const styleEl = el('style', undefined, STYLE)
  document.head.append(styleEl)

  const app = el('div', 'app')
  const topbar = el('div', 'topbar')
  const messagesScroll = el('div', 'messages')
  const messagesInner = el('div', 'messages-inner')
  messagesScroll.append(messagesInner)

  const composerWrap = el('div', 'composer-wrap')
  const composerInner = el('div', 'composer-inner')
  composerWrap.append(composerInner)

  app.append(topbar, messagesScroll, composerWrap)
  document.body.append(app)

  let docSession: Awaited<ReturnType<NonNullable<typeof orca.document>['session']>> | null = null
  let doc: UnifiedChatDocument = createEmptyChatDocument({
    id: `uchat_${Date.now()}`,
    workspaceId: '',
    workspaceName: 'Workspace',
    workspacePath: null,
    branch: '',
    agent: 'antigravity',
    modelId: '',
    modelLabel: 'Antigravity',
    effort: ''
  })

  let catalog: UnifiedModelOption[] = []
  let pickerOpen = false
  let pickerQuery = ''
  let sending = false
  let errorText: string | null = null
  let liveProgress: ChatProgressEvent | null = null
  let draftText = ''

  const persistDoc = (flushNow = false): void => {
    if (docSession && !docSession.readOnly) {
      docSession.change(JSON.stringify(doc, null, 2))
      if (flushNow) {
        void docSession.flush().catch(() => {})
      }
    }
  }

  const findSelectedOption = (): UnifiedModelOption | undefined =>
    catalog.find((m) => m.agent === doc.selectedAgent && m.modelId === doc.selectedModel) ??
    catalog.find((m) => m.agent === doc.selectedAgent)

  const agentDisplayName = (agentId: string): string => {
    const found = catalog.find((m) => m.agent === agentId)
    return found?.agentName || agentId
  }

  const scrollToBottom = (): void => {
    messagesScroll.scrollTop = messagesScroll.scrollHeight
  }

  const renderTopbar = (): void => {
    topbar.replaceChildren()
    const left = el('div', 'topbar-left')
    left.append(el('span', 'title', doc.title || 'Unified Multi-Agent Chat'))
    if (doc.workspaceName) {
      left.append(
        el('span', 'pill', doc.branch ? `${doc.workspaceName} · ${doc.branch}` : doc.workspaceName)
      )
    }
    if (doc.activeAgent) {
      left.append(
        el(
          'span',
          'pill accent',
          `Active: ${formatSelectionLabel(
            agentDisplayName(doc.activeAgent),
            doc.activeModelLabel,
            doc.activeEffort
          )}`
        )
      )
    }

    const actions = el('div', 'topbar-actions')
    const refreshBtn = el('button', 'btn-ghost', '↻ Models')
    refreshBtn.type = 'button'
    refreshBtn.addEventListener('click', () => {
      void loadCatalog(true)
    })
    actions.append(refreshBtn)

    topbar.append(left, actions)
  }

  const renderMessages = (): void => {
    messagesInner.replaceChildren()

    if (doc.messages.length === 0 && !liveProgress) {
      const empty = el('div', 'empty')
      empty.append(el('h2', undefined, 'Unified Multi-Agent Chat'))
      empty.append(
        el(
          'p',
          undefined,
          'Chat with Antigravity, Codex, DeepSeek Harness, Claude, or OpenCode in one continuous thread. Switch models anytime below for seamless T3-style context handoff.'
        )
      )
      messagesInner.append(empty)
    } else {
      for (const msg of doc.messages) {
        if (msg.role === 'handoff') {
          const divider = el('div', 'handoff-divider')
          divider.append(
            el(
              'span',
              'handoff-badge',
              `⇄ Context handed off · ${msg.fromLabel ?? 'Previous'} → ${msg.toLabel ?? 'Next'}`
            )
          )
          messagesInner.append(divider)
          continue
        }

        const row = el('div', `msg-row ${msg.role}`)
        if (msg.role === 'assistant') {
          const meta = el('div', 'msg-meta')
          meta.append(
            el(
              'span',
              'pill',
              formatSelectionLabel(msg.agentName ?? msg.agent, msg.modelLabel, msg.effort)
            )
          )
          row.append(meta)
        }

        const bubble = el('div', 'msg-bubble')
        if (msg.role === 'user') {
          bubble.textContent = msg.text
        } else {
          bubble.append(renderSafeMarkdown(msg.text))
          if (msg.tools && msg.tools.length > 0) {
            const toolsRow = el('div', 'tools-row')
            for (const t of msg.tools.slice(-8)) {
              toolsRow.append(el('span', 'tool-chip', `${t.name} · ${t.state}`))
            }
            bubble.append(toolsRow)
          }
        }
        row.append(bubble)
        messagesInner.append(row)
      }
    }

    if (liveProgress) {
      const card = el('div', 'progress-card')
      const head = el('div', 'progress-head')
      head.append(el('span', 'pulse-dot'))
      const statusText =
        liveProgress.state === 'handoff'
          ? `Handing off context: ${liveProgress.fromLabel ?? ''} → ${liveProgress.toLabel ?? ''}…`
          : `${liveProgress.agentName} · ${liveProgress.modelLabel} (${liveProgress.state})…`
      head.append(el('span', undefined, statusText))
      card.append(head)

      if (liveProgress.tools.length > 0) {
        const toolsRow = el('div', 'tools-row')
        for (const t of liveProgress.tools.slice(-6)) {
          toolsRow.append(el('span', 'tool-chip', `${t.name} · ${t.state}`))
        }
        card.append(toolsRow)
      }
      if (liveProgress.partialText) {
        card.append(renderSafeMarkdown(liveProgress.partialText))
      }
      messagesInner.append(card)
    }

    if (errorText) {
      messagesInner.append(el('div', 'error-banner', errorText))
    }

    scrollToBottom()
  }

  let textareaRef: HTMLTextAreaElement | null = null

  const renderComposer = (): void => {
    composerInner.replaceChildren()

    const pending = needsContextHandoff(doc, doc.selectedAgent, doc.selectedModel)
    if (pending) {
      const banner = el('div', 'pending-handoff')
      const label = el('span', 'pending-handoff-label')
      label.append(el('span', undefined, '⇄ Context handoff pending'))
      label.append(
        el(
          'span',
          'pending-from',
          formatSelectionLabel(
            doc.activeAgent ? agentDisplayName(doc.activeAgent) : 'Previous',
            doc.activeModelLabel,
            doc.activeEffort
          )
        )
      )
      label.append(el('span', undefined, '→'))
      label.append(
        el(
          'span',
          'pending-to',
          formatSelectionLabel(
            agentDisplayName(doc.selectedAgent),
            doc.selectedModelLabel,
            doc.selectedEffort
          )
        )
      )
      banner.append(label)
      composerInner.append(banner)
    }

    if (pickerOpen) {
      const popover = el('div', 'picker-popover')

      const searchWrap = el('div', 'picker-search-wrap')
      const searchInput = el('input', 'picker-search')
      searchInput.type = 'search'
      searchInput.placeholder = 'Search models & agents...'
      searchInput.value = pickerQuery
      searchInput.addEventListener('input', () => {
        pickerQuery = searchInput.value
        renderPickerList(listEl)
      })
      searchWrap.append(searchInput)
      popover.append(searchWrap)

      const listEl = el('div', 'picker-list')
      renderPickerList(listEl)
      popover.append(listEl)

      const selectedOpt = findSelectedOption()
      if (selectedOpt && selectedOpt.efforts.length > 0) {
        const footer = el('div', 'picker-effort-footer')
        footer.append(el('span', 'composer-hint', 'Effort'))
        const chips = el('div', 'effort-chips')
        for (const eff of selectedOpt.efforts) {
          const chip = el(
            'button',
            `effort-chip${doc.selectedEffort === eff.value ? ' active' : ''}`,
            eff.label
          )
          chip.type = 'button'
          chip.addEventListener('click', () => {
            doc.selectedEffort = eff.value
            persistDoc()
            renderComposer()
          })
          chips.append(chip)
        }
        footer.append(chips)
        popover.append(footer)
      }

      composerInner.append(popover)
      setTimeout(() => searchInput.focus(), 0)
    }

    const box = el('div', 'composer-box')
    const textarea = el('textarea', 'composer-input')
    textarea.placeholder = 'Ask anything… Switch models anytime for seamless context handoff'
    textarea.value = draftText
    textarea.disabled = sending
    textarea.addEventListener('input', () => {
      draftText = textarea.value
      textarea.style.height = 'auto'
      textarea.style.height = `${Math.min(200, Math.max(44, textarea.scrollHeight))}px`
      sendBtn.disabled = sending || !draftText.trim()
    })
    textarea.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault()
        void handleSend()
      } else if (ev.key === 'Escape' && pickerOpen) {
        pickerOpen = false
        renderComposer()
      }
    })
    textareaRef = textarea

    const bar = el('div', 'composer-bar')
    bar.append(el('span', 'composer-hint', 'Enter to send · Shift+Enter newline'))

    const controls = el('div', 'composer-controls')
    const trigger = el('button', 'picker-trigger')
    trigger.type = 'button'
    trigger.append(
      el('span', undefined, `${agentDisplayName(doc.selectedAgent)} · ${doc.selectedModelLabel}`)
    )
    if (doc.selectedEffort && doc.selectedEffort !== 'default') {
      trigger.append(el('span', 'picker-effort-tag', doc.selectedEffort))
    }
    trigger.append(el('span', 'picker-effort-tag', '▾'))
    trigger.addEventListener('click', () => {
      pickerOpen = !pickerOpen
      renderComposer()
    })

    const sendBtn = el('button', 'send-btn', '↑')
    sendBtn.type = 'button'
    sendBtn.title = 'Send message'
    sendBtn.disabled = sending || !draftText.trim()
    sendBtn.addEventListener('click', () => {
      void handleSend()
    })

    controls.append(trigger, sendBtn)
    bar.append(controls)
    box.append(textarea, bar)
    composerInner.append(box)
  }

  const renderPickerList = (listEl: HTMLElement): void => {
    listEl.replaceChildren()
    const q = pickerQuery.trim().toLowerCase()
    const filtered = catalog.filter((m) => {
      if (!q) return true
      return (
        m.modelLabel.toLowerCase().includes(q) ||
        m.agentName.toLowerCase().includes(q) ||
        m.agent.toLowerCase().includes(q) ||
        m.modelId.toLowerCase().includes(q)
      )
    })

    if (filtered.length === 0) {
      listEl.append(el('div', 'picker-group-label', 'No matching models'))
      return
    }

    const grouped = new Map<string, UnifiedModelOption[]>()
    for (const item of filtered) {
      const bucket = grouped.get(item.agentName) ?? []
      bucket.push(item)
      grouped.set(item.agentName, bucket)
    }

    for (const [groupName, items] of grouped) {
      listEl.append(el('div', 'picker-group-label', groupName))
      for (const item of items) {
        const isSel = item.agent === doc.selectedAgent && item.modelId === doc.selectedModel
        const btn = el(
          'button',
          `picker-item${isSel ? ' selected' : ''}${item.available ? '' : ' unavailable'}`
        )
        btn.type = 'button'
        btn.append(el('span', undefined, item.modelLabel))
        if (!item.available) {
          btn.append(el('span', 'picker-unavail', item.unavailableReason || 'Unavailable'))
        } else if (isSel) {
          btn.append(el('span', undefined, '✓'))
        }
        btn.addEventListener('click', () => {
          doc.selectedAgent = item.agent
          doc.selectedModel = item.modelId
          doc.selectedModelLabel = item.modelLabel
          if (
            item.efforts.length > 0 &&
            !item.efforts.some((e) => e.value === doc.selectedEffort)
          ) {
            doc.selectedEffort = item.defaultEffort || item.efforts[0].value
          } else if (item.efforts.length === 0) {
            doc.selectedEffort = ''
          }
          pickerOpen = false
          pickerQuery = ''
          persistDoc()
          renderTopbar()
          renderComposer()
        })
        listEl.append(btn)
      }
    }
  }

  const renderAll = (): void => {
    renderTopbar()
    renderMessages()
    renderComposer()
  }

  const loadCatalog = async (forceRefresh = false): Promise<void> => {
    try {
      const res = await orca.plugin.request(
        'chat.catalog',
        { forceRefresh },
        { timeoutMs: 30_000 }
      )
      catalog = res.models
      if (!doc.selectedModel && catalog.length > 0) {
        const match =
          catalog.find((m) => m.agent === doc.selectedAgent && m.available) ??
          catalog.find((m) => m.available) ??
          catalog[0]
        if (match) {
          doc.selectedAgent = match.agent
          doc.selectedModel = match.modelId
          doc.selectedModelLabel = match.modelLabel
          doc.selectedEffort = match.defaultEffort
        }
      }
      renderAll()
    } catch (err) {
      errorText = err instanceof Error ? err.message : 'Could not load installed agent models.'
      renderMessages()
    }
  }

  const handleSend = async (): Promise<void> => {
    const text = draftText.trim()
    if (!text || sending) return

    const targetAgent = doc.selectedAgent
    const targetAgentName = agentDisplayName(targetAgent)
    const targetModel = doc.selectedModel
    const targetModelLabel = doc.selectedModelLabel
    const targetEffort = doc.selectedEffort
    const willHandoff = needsContextHandoff(doc, targetAgent, targetModel)
    const fromLabel = doc.activeAgent
      ? formatSelectionLabel(
          agentDisplayName(doc.activeAgent),
          doc.activeModelLabel,
          doc.activeEffort
        )
      : undefined
    const toLabel = formatSelectionLabel(targetAgentName, targetModelLabel, targetEffort)

    const docSnapshotForWorker: UnifiedChatDocument = JSON.parse(JSON.stringify(doc))

    if (willHandoff) {
      doc.messages.push({
        id: `ho_${Date.now()}`,
        role: 'handoff',
        text: '',
        createdAt: Date.now(),
        fromLabel,
        toLabel
      })
    }

    doc.messages.push({
      id: `u_${Date.now()}`,
      role: 'user',
      text,
      createdAt: Date.now()
    })

    if (doc.messages.filter((m) => m.role === 'user').length === 1) {
      doc.title = text.slice(0, 56) + (text.length > 56 ? '…' : '')
    }

    draftText = ''
    pickerOpen = false
    sending = true
    errorText = null
    liveProgress = {
      chatId: doc.id,
      state: willHandoff ? 'handoff' : 'sending',
      agentName: targetAgentName,
      modelLabel: targetModelLabel,
      handedOff: willHandoff,
      fromLabel,
      toLabel,
      tools: [],
      partialText: ''
    }
    persistDoc(true)
    renderAll()

    try {
      const started = await orca.plugin.request(
        'chat.start',
        {
          chatId: doc.id,
          doc: docSnapshotForWorker,
          text,
          targetAgent,
          targetAgentName,
          targetModel,
          targetModelLabel,
          targetEffort
        },
        { timeoutMs: 60_000 }
      )

      const key = sessionKey(targetAgent, targetModel)
      if (started.orcaSessionId) {
        doc.sessions[key] = started.orcaSessionId
        persistDoc(true)
      }

      // Poll chat.poll every 1.2s until done (never hits Orca's 120s single-RPC timeout!)
      let sawActivity = false
      let finalReply = ''
      let finalTools: UnifiedChatToolActivity[] = []
      const pollDeadline = Date.now() + 15 * 60 * 1000 // up to 15 minutes for long coding turns

      while (Date.now() < pollDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 1200))
        const polled = await orca.plugin.request(
          'chat.poll',
          {
            orcaSessionId: started.orcaSessionId,
            previousAssistantCount: started.previousAssistantCount,
            sawActivity
          },
          { timeoutMs: 25_000 }
        )

        if (
          polled.state === 'working' ||
          polled.assistantCount > started.previousAssistantCount
        ) {
          sawActivity = true
        }

        liveProgress = {
          chatId: doc.id,
          state: polled.state,
          agentName: targetAgentName,
          modelLabel: targetModelLabel,
          handedOff: started.handedOff,
          ...(started.fromLabel ? { fromLabel: started.fromLabel } : {}),
          ...(started.toLabel ? { toLabel: started.toLabel } : {}),
          tools: polled.tools,
          partialText: polled.assistantText
        }
        renderMessages()

        if (polled.done) {
          finalReply = polled.assistantText
          finalTools = polled.tools
          break
        }
      }

      doc.activeAgent = targetAgent
      doc.activeModel = targetModel
      doc.activeModelLabel = targetModelLabel
      doc.activeEffort = targetEffort

      doc.messages.push({
        id: `a_${Date.now()}`,
        role: 'assistant',
        text: finalReply || '(No text output returned.)',
        createdAt: Date.now(),
        agent: targetAgent,
        agentName: targetAgentName,
        modelId: targetModel,
        modelLabel: targetModelLabel,
        effort: targetEffort,
        tools: finalTools
      })
      persistDoc(true)
    } catch (err) {
      errorText = err instanceof Error ? err.message : 'Failed to run agent turn.'
    } finally {
      sending = false
      liveProgress = null
      renderAll()
      textareaRef?.focus()
    }
  }

  // Subscribe to live worker turn progress
  orca.plugin.on('chat.progress', (evt: ChatProgressEvent) => {
    if (evt.chatId !== doc.id || !sending) return
    liveProgress = evt
    renderMessages()
  })

  // Connect to Orca's custom editor document session
  if (orca.document) {
    docSession = await orca.document.session()
    const parsed = parseChatDocument(docSession.value)
    if (parsed) {
      doc = parsed
    }
    docSession.onReplace((nextRaw: string) => {
      const nextParsed = parseChatDocument(nextRaw)
      if (nextParsed) {
        doc = nextParsed
        renderAll()
      }
    })
  }

  renderAll()
  void loadCatalog(false)
}

void boot()
