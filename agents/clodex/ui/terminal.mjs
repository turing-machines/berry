import {pathToFileURL} from 'node:url'
import {outcomeError} from './outcome.mjs'

// The launcher supplies @berry/sdk and scoped session access. Generic terminal
// transport, framebuffer diffing, input decoding, line editing, scrolling, and
// Markdown rendering come from the SDK; this file owns only Clodex UX.
const {
  LineEditor, MenuSelection, ScrollableTranscript, TerminalInput, TerminalScreen,
  clipPlain, completedValue, displayWidth, padRight, renderMarkdown,
  retryMessage, sanitizeLine, sanitizeMultiline, sanitizeRow, terminalFrames, terminalSession, terminalThemes: themes, wrapPlain,
} = await import(pathToFileURL(process.env.BERRY_SDK_MODULE).href)

const RESET = '\x1b[0m'
const BOLD = '\x1b[1m'
const INVERSE = '\x1b[7m'
const UNDERLINE = '\x1b[4m'

const session = terminalSession()
const screen = new TerminalScreen(process.stdout, {focus: false})
const editor = new LineEditor(100)
const transcript = new ScrollableTranscript()
const done = Promise.withResolvers()

const EXEC_PREVIEW = 5
const DIFF_PREVIEW = 8
const REVIEW_PREVIEW = 6
const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
const COMMANDS = [
  {label: 'model', args: '[slot|reset] [filter]', detail: 'Switch generation model for subsequent turns'},
  {label: 'theme', args: '[name]', detail: 'Preview and choose a color theme'},
  {label: 'effort', args: '<level|default>', detail: 'Set reasoning effort supported by the active model'},
  {label: 'review', args: '[paths...]', detail: 'Run read-only reviewer on modified files or explicit paths'},
  {label: 'copy', detail: 'Copy selected text or the last assistant reply to clipboard'},
  {label: 'status', detail: 'Show session ID, model, effort, tokens and modified files'},
  {label: 'help', detail: 'Show keyboard shortcuts and slash commands'},
  {label: 'exit', detail: 'Quit this terminal interface'},
]
const TOOL_KINDS = Object.freeze({
  'files.list': 'list', 'files.inspect': 'inspect', 'files.search': 'search', 'files.read_text': 'read',
  'files.create_directory': 'mkdir', 'files.edit': 'edit', 'files.write': 'write', 'files.delete': 'delete',
  'computer.exec': 'exec', 'computer.write_stdin': 'exec',
  'web.search': 'web_search', 'web.fetch': 'web_fetch',
  'context_read': 'context_read', 'context_list': 'context_list', 'history_read_entries': 'history',
})

const timeline = []
const modifiedFiles = new Set()
const pendingTools = new Map()
let turn = null
let activeLabel = 'Thinking'
let activeStream = null
let queued = []
let notice = ''
let expandedAll = false
let composerTop = 1
let toastTimer = null
let turns = 0
let remainingCalls = null
let sessionUsage = null
let sessionModel = null
let sessionConfig = null
let picker = null
let commands = null
let activeTheme = themes[0]
let modelProgress = ''
let spinIndex = 0

function pushEntry(entry) {
  timeline.push(entry)
  if (timeline.length > 400) timeline.splice(0, timeline.length - 400)
}

function startTurn(startedAt) {
  if (turn) clearInterval(turn.timer)
  activeLabel = 'Thinking'
  const timer = setInterval(() => {spinIndex = (spinIndex + 1) % SPINNER.length; render()}, 80)
  timer.unref()
  turn = {startedAt, timer}
}

function endTurn() {
  if (turn) clearInterval(turn.timer)
  turn = null
}

function clearPendingTools() {
  for (const entry of pendingTools.values()) entry.pending = false
  pendingTools.clear()
}

function showToast(message) {
  notice = message
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {toastTimer = null; if (notice === message) {notice = ''; render()}}, 2000)
  toastTimer.unref?.()
}

function copyText(text) {
  if (!screen.copy(text)) return false
  showToast(`Copied ${Array.from(text).length} chars`)
  return true
}

function isExpanded(entry) {return entry.expanded ?? expandedAll}

function formatTokens(n) {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M'
  if (n >= 1000) return (n / 1000).toFixed(1) + 'k'
  return String(n)
}

function toolRow(styled, toggle) {
  return {styled, plain: sanitizeLine(styled), toggle}
}

function expandHintRow(fg, text, toggle) {
  return toolRow('  ' + fg.muted + '│ ' + text + RESET, toggle)
}

function toolPendingLabel(entry) {
  if (entry.kind === 'exec') return sanitizeLine('Running ' + [entry.command, ...(entry.args ?? [])].join(' '))
  if (entry.kind === 'read') return sanitizeLine('Reading ' + entry.path)
  if (entry.kind === 'inspect') return sanitizeLine('Inspecting ' + entry.path)
  if (entry.kind === 'search') return sanitizeLine('Searching ' + JSON.stringify(entry.query))
  if (entry.kind === 'list') return sanitizeLine('Listing ' + entry.path)
  if (entry.kind === 'mkdir') return sanitizeLine('Creating ' + entry.path)
  if (entry.kind === 'edit') return sanitizeLine('Editing ' + entry.path)
  if (entry.kind === 'write') return sanitizeLine('Writing ' + entry.path)
  if (entry.kind === 'delete') return sanitizeLine('Deleting ' + entry.path)
  if (entry.kind === 'review') return sanitizeLine(entry.detail ? 'Reviewing · ' + entry.detail : 'Reviewing ' + ((entry.paths ?? []).join(', ') || '.'))
  if (entry.kind === 'web_search') return sanitizeLine('Searching web ' + JSON.stringify(entry.query))
  if (entry.kind === 'web_fetch') return sanitizeLine('Fetching ' + entry.url)
  if (entry.kind === 'context_read') return 'Reading saved tool output'
  if (entry.kind === 'context_list') return sanitizeLine('Listing tool history' + (entry.target ? ' · ' + entry.target : ''))
  if (entry.kind === 'history') return 'Reading session history'
  return 'Running tool'
}

function statusLabel() {
  const active = [...pendingTools.values()]
  if (active.length === 1) return toolPendingLabel(active[0])
  if (active.length > 1) return sanitizeLine(`Running ${active.length} tools: ` + active.slice(0, 3).map(e => e.kind === 'exec' ? [e.command, ...(e.args ?? [])].join(' ') : e.path ?? e.query ?? e.url ?? e.kind).join(', '))
  return sanitizeLine(modelProgress || activeLabel)
}

function formatProgressNotice(ev) {
  const kb = typeof ev.bytes === 'number' && ev.bytes > 0 ? ` · ${(ev.bytes / 1024).toFixed(1)} KB` : ''
  if (ev.phase === 'connecting') return 'Connecting to model'
  if (ev.phase === 'reasoning') return 'Thinking (reasoning' + kb + ')'
  if (ev.phase === 'tool_args') return (ev.detail ? 'Preparing ' + ev.detail : 'Preparing tool call') + kb
  if (ev.phase === 'generating') return 'Responding'
  if (ev.phase === 'running') return (ev.detail ? ev.detail : 'Running command') + kb
  return ''
}

function renderBanner(width, fg) {
  const inner = Math.max(12, width - 4)
  const left = '>_ Clodex'
  const right = 'session ' + session.shortId
  const gap = Math.max(1, inner - displayWidth(left) - displayWidth(right))
  const line = (styled, plain) => ({
    styled: fg.muted + '│ ' + RESET + styled + padRight(displayWidth(plain), inner) + fg.muted + ' │' + RESET,
    plain: '│ ' + plain + padRight(displayWidth(plain), inner) + ' │',
  })
  const cmdText = clipPlain('commands   ' + COMMANDS.map(item => '/' + item.label).join(' · '), inner)
  const keyText = clipPlain('shortcuts  Enter send · Alt+Enter newline · Ctrl+O expand · Esc interrupt · Ctrl+] leave', inner)
  const titlePlain = clipPlain(left + ' '.repeat(gap) + right, inner)
  const titleStyled = displayWidth(left + ' ' + right) <= inner
    ? BOLD + fg.accent + left + RESET + ' '.repeat(gap) + fg.muted + right + RESET
    : BOLD + fg.accent + clipPlain(left, inner) + RESET
  return [
    {styled: fg.muted + '╭' + '─'.repeat(width - 2) + '╮' + RESET, plain: '╭' + '─'.repeat(width - 2) + '╮'},
    line(titleStyled, titlePlain),
    line('', ''),
    line(fg.muted + cmdText + RESET, cmdText),
    line(fg.muted + keyText + RESET, keyText),
    {styled: fg.muted + '╰' + '─'.repeat(width - 2) + '╯' + RESET, plain: '╰' + '─'.repeat(width - 2) + '╯'},
    {styled: '', plain: ''},
  ]
}

function renderToolEntry(rows, entry, width, palette, indent = 0) {
  const fg = palette.fg
  const w = Math.max(8, width)
  const addHead = (title, detail, toggle) => {
    const marker = entry.ok === false ? fg.error + '✗' : entry.pending ? fg.warning + SPINNER[spinIndex] : indent ? ' ' : fg.muted + '•'
    const prefix = indent ? ' '.repeat(indent - 2) + marker + RESET + ' '
      : marker + RESET + ' ' + BOLD + fg.text + title + RESET
    rows.push(toolRow(sanitizeRow(prefix + detail, w), toggle))
    if (!indent) indent = 2 + displayWidth(title)
  }
  if (entry.pending) {
    const label = sanitizeLine(entry.kind === 'review' ? 'Reviewing ' + ((entry.paths ?? []).join(', ') || '.') : toolPendingLabel(entry))
    const space = label.indexOf(' ')
    const verb = space < 0 ? label : label.slice(0, space + 1)
    const target = space < 0 ? '' : label.slice(space + 1)
    addHead(verb, fg.accent + target + RESET)
    if ((entry.kind === 'review' || entry.kind === 'exec') && entry.detail) {
      const sub = clipPlain(entry.detail, Math.max(4, w - 4))
      rows.push(toolRow('  ' + fg.muted + '↳ ' + sub + RESET))
    }
    return indent
  }
  const path = sanitizeLine(entry.path ?? '')
  const err = sanitizeLine(entry.error ?? '')
  const result = (title, target, detail) => addHead(title,
    (target ? fg.text + target + ' ' : '') + fg.muted + '(' + (entry.ok === false ? err : detail) + ')' + RESET)
  if (entry.kind === 'read') {
    result('Read ', path, `lines ${entry.offset + 1}–${entry.offset + entry.lines} of ${entry.totalLines}`)
  } else if (entry.kind === 'search') {
    const query = sanitizeLine(JSON.stringify(entry.query))
    result('Search ', query, `${entry.count} match${entry.count === 1 ? '' : 'es'}${entry.more ? ', more available' : ''}`)
  } else if (entry.kind === 'list') {
    result('List ', path, `${entry.count} entries`)
  } else if (entry.kind === 'inspect') {
    const detail = entry.fileKind === 'directory' ? `directory · ${entry.entries ?? 0} entries`
      : `${entry.fileKind || 'file'} · ${entry.bytes ?? 0} B`
    result('Inspected ', path, detail)
  } else if (entry.kind === 'mkdir' || entry.kind === 'delete') {
    const detail = entry.ok === false ? fg.error + ' (' + err + ')' : ''
    addHead(entry.kind === 'mkdir' ? 'Created ' : 'Deleted ', fg.text + path + detail + RESET)
  } else if (entry.kind === 'write') {
    result('Wrote ', path, entry.lines ? `${entry.lines} lines, ${entry.bytes} B` : `${entry.bytes} B`)
  } else if (entry.kind === 'context_read') {
    result('Context read ', '', `${entry.bytes ?? 0} B`)
  } else if (entry.kind === 'context_list') {
    result('Context list ', sanitizeLine(entry.target), `${entry.count ?? 0} items`)
  } else if (entry.kind === 'history') {
    result('History ', '', `${entry.count ?? 0} entries`)
  } else if (entry.kind === 'web_search' || entry.kind === 'web_fetch') {
    const search = entry.kind === 'web_search', title = search ? 'Web search ' : 'Web fetch '
    const target = sanitizeLine(search ? JSON.stringify(entry.query) : entry.url ?? '')
    const detail = search ? `${entry.count} result${entry.count === 1 ? '' : 's'}`
      : `${entry.status ? 'HTTP ' + entry.status + ' · ' : ''}${entry.bytes} B${entry.truncated ? ', truncated' : ''}`
    const suffix = entry.ok === false ? '' : ' (' + detail + ')'
    addHead(title, (search ? fg.text : fg.link) + target + fg.muted + suffix + RESET)
    if (entry.ok === false) {
      const reason = clipPlain(err, Math.max(4, w - 4))
      rows.push(toolRow('  ' + fg.error + '└ ' + reason + RESET))
    }
  } else if (entry.kind === 'edit') {
    if (entry.ok === false) {
      addHead('Edit ', fg.text + path + ' ' + fg.error + '(' + err + ')' + RESET)
    } else {
      const diff = entry.diff ?? []
      const collapsible = diff.length > DIFF_PREVIEW
      const expanded = !collapsible || isExpanded(entry)
      const toggle = collapsible ? entry : undefined
      addHead('Edited ', fg.text + path + ' ' + fg.success + '+' + entry.added + RESET + ' ' + fg.error + '-' + entry.removed + RESET, toggle)
      for (const diffLine of expanded ? diff : diff.slice(0, DIFF_PREVIEW)) {
        const text = clipPlain(diffLine, Math.max(4, w - 4))
        const color = text.startsWith('+') ? fg.success : text.startsWith('-') ? fg.error : fg.muted
        rows.push(toolRow('  ' + fg.muted + '│ ' + RESET + color + text + RESET, toggle))
      }
      if (collapsible) {
        rows.push(expandHintRow(fg, expanded ? `... (showing all ${diff.length} diff lines, ctrl+o to collapse)` : `... (${diff.length - DIFF_PREVIEW} more lines, ctrl+o to expand)`, toggle))
      }
    }
  } else if (entry.kind === 'exec') {
    const cmd = sanitizeLine([entry.command, ...(entry.args ?? [])].join(' '))
    if (entry.ok === false) {
      addHead('Ran ', fg.text + cmd + ' ' + fg.error + '(' + err + ')' + RESET)
    } else {
      const ok = entry.exitCode === 0 && !entry.timedOut
      const badge = entry.exitCode === null ? fg.warning + sanitizeLine(entry.state || 'running') + RESET
        : (ok ? fg.success + '✓ ' + entry.exitCode : fg.error + '✗ ' + entry.exitCode) + RESET
      const ms = entry.durationMs !== undefined ? ` · ${entry.durationMs}ms` : ''
      const out = entry.output ?? []
      const collapsible = out.length > EXEC_PREVIEW
      const expanded = !collapsible || isExpanded(entry)
      const toggle = collapsible ? entry : undefined
      addHead('Ran ', fg.text + cmd + ' ' + badge + fg.muted + ms + RESET, toggle)
      if (collapsible && !expanded) rows.push(expandHintRow(fg, `... (${out.length - EXEC_PREVIEW} earlier lines, ctrl+o to expand)`, toggle))
      const visible = expanded ? out : out.slice(-EXEC_PREVIEW)
      for (let i = 0; i < visible.length; i++) {
        const branch = i === visible.length - 1 && !(collapsible && expanded) ? '└ ' : '│ '
        const line = clipPlain(visible[i], Math.max(4, w - 4))
        rows.push(toolRow('  ' + fg.muted + branch + line + RESET, toggle))
      }
      if (collapsible && expanded) rows.push(expandHintRow(fg, `... (showing all ${out.length} lines, ctrl+o to collapse)`, toggle))
    }
  } else if (entry.kind === 'review') {
    const paths = sanitizeLine((entry.paths ?? []).join(', ') || '.')
    if (entry.ok === false) {
      addHead('Review ', fg.text + paths + ' ' + fg.error + '(' + err + ')' + RESET)
    } else {
      const allLines = renderMarkdown(entry.summary || '', Math.max(8, w - 4), palette.markdown)
      const collapsible = allLines.length > REVIEW_PREVIEW
      const expanded = !collapsible || isExpanded(entry)
      const toggle = collapsible ? entry : undefined
      const ms = entry.durationMs !== undefined ? ` · ${(entry.durationMs / 1000).toFixed(1)}s` : ''
      addHead('Reviewed ', fg.text + paths + fg.muted + ms + RESET, toggle)
      const visible = expanded ? allLines : allLines.slice(0, REVIEW_PREVIEW)
      for (let i = 0; i < visible.length; i++) {
        const branch = i === visible.length - 1 && !collapsible ? '└ ' : '│ '
        rows.push(toolRow('  ' + fg.muted + branch + RESET + visible[i].styled, toggle))
      }
      if (collapsible) {
        rows.push(expandHintRow(fg, expanded ? `... (showing all ${allLines.length} lines, ctrl+o to collapse)` : `... (${allLines.length - REVIEW_PREVIEW} more lines, ctrl+o to expand)`, toggle))
      }
    }
  }
  return indent
}

function buildTranscript(width, palette) {
  const fg = palette.fg
  const rows = renderBanner(width, fg)
  for (let index = 0; index < timeline.length; index++) {
    const entry = timeline[index]
    if (entry.type === 'user') {
      const wrapped = wrapPlain(entry.text, Math.max(4, width - 3))
      for (let i = 0; i < wrapped.length; i++) {
        const lead = i === 0 ? '› ' : '  '
        const plain = lead + wrapped[i]
        rows.push({
          styled: palette.bg.surface + (i === 0 ? BOLD + fg.accent + '› ' + RESET + palette.bg.surface : '  ') + fg.text + wrapped[i] + padRight(displayWidth(plain), width) + RESET,
          plain,
        })
      }
      rows.push({styled: '', plain: ''})
    } else if (entry.type === 'tool') {
      const indent = renderToolEntry(rows, entry, width, palette)
      while (timeline[index + 1]?.type === 'tool' && timeline[index + 1].binding === entry.binding) {
        index++
        renderToolEntry(rows, timeline[index], width, palette, indent)
      }
      rows.push({styled: '', plain: ''})
    } else if (entry.type === 'assistant') {
      if (entry.text) {
        const mdRows = renderMarkdown(entry.text, Math.max(8, width - 2), palette.markdown)
        for (let i = 0; i < mdRows.length; i++) {
          rows.push({
            styled: (i === 0 ? fg.success + '• ' + RESET : '  ') + mdRows[i].styled,
            plain: (i === 0 ? '• ' : '  ') + mdRows[i].plain,
          })
        }
        rows.push({styled: '', plain: ''})
      }
    } else if (entry.type === 'interrupted') {
      rows.push({styled: fg.warning + '■ Interrupted' + RESET, plain: '■ Interrupted'}, {styled: '', plain: ''})
    } else if (entry.type === 'failed') {
      const head = `✗ Turn failed (${sanitizeLine(entry.status || 'error')}): ${sanitizeLine(entry.error || 'Unknown error')}`
      for (const line of wrapPlain(head, Math.max(4, width))) rows.push({styled: fg.error + line + RESET, plain: line})
      const hint = '  Session is still open — send a message to continue or retry.'
      rows.push({styled: fg.muted + hint + RESET, plain: hint}, {styled: '', plain: ''})
    } else if (entry.type === 'notice') {
      for (const line of wrapPlain(entry.text, Math.max(4, width - 2))) rows.push({styled: fg.muted + '  ' + line + RESET, plain: '  ' + line})
      rows.push({styled: '', plain: ''})
    }
  }
  return rows
}

function activeMenu() {
  if (picker || !/^\/\S*$/u.test(editor.draft)) {
    commands = null
    return picker?.menu
  }
  if (!commands) commands = new MenuSelection(COMMANDS)
  commands.filter(editor.draft.slice(1))
  return commands
}

function highlightSelection(palette, plain, c0, c1) {
  const fg = palette.fg
  const ch = Array.from(plain)
  return fg.text + ch.slice(0, c0).join('') + palette.bg.surface + UNDERLINE + fg.text + ch.slice(c0, c1).join('') + RESET + fg.text + ch.slice(c1).join('') + RESET
}

// Layout and pointer coordinates use the same rectangle inside the painted screen.
function contentArea() {
  const left = 1
  const top = screen.rows >= 12 ? 1 : 0
  return {left, top, cols: screen.columns - 2 * left, rows: screen.rows - 2 * top}
}

function render() {
  if (session.signal.aborted) return
  const {left, top, cols, rows} = contentArea()
  const menu = activeMenu()
  const highlighted = menu?.selected
  const palette = picker?.kind === 'theme' && highlighted ? highlighted.value : activeTheme
  const fg = palette.fg

  const dockLines = ['']
  if (turn) {
    const elapsed = turn.startedAt === undefined ? '' : (Math.max(0, Date.now() - turn.startedAt) / 1000).toFixed(1) + 's · '
    const suffix = ` (${elapsed}esc to interrupt)`
    const labelBudget = Math.max(0, cols - 2 - displayWidth(suffix))
    const rawLabel = statusLabel()
    const clippedLabel = clipPlain(rawLabel, labelBudget)
    const labelText = clippedLabel.length < rawLabel.length && labelBudget > 1
      ? clipPlain(rawLabel, labelBudget - 1) + '…' : clippedLabel
    dockLines.push(fg.warning + SPINNER[spinIndex] + ' ' + RESET + BOLD + fg.text + labelText + RESET + fg.muted + suffix + RESET)
    for (const item of queued.slice(0, Math.max(0, Math.min(2, rows - 8)))) {
      dockLines.push('  ' + fg.muted + '↳ Queued: ' + clipPlain(item, Math.max(0, cols - 12)) + RESET)
    }
    if (!menu) dockLines.push('')
  }

  const fixedTail = 3
  const available = rows - 1 - dockLines.length - fixedTail
  const composer = editor.layout(cols, Math.max(1, Math.min(6, available - (menu ? 1 : 0))))
  const menuBudget = available - composer.visible.length
  if (menu) {
    const kind = picker?.kind ?? 'command'
    const empty = 'No matching ' + kind + 's'
    const framed = menuBudget >= (picker ? 4 : 3)
    const width = framed ? cols - 4 : cols
    const row = (text, style) => {
      const cut = clipPlain(text, width)
      const content = style + cut + RESET
      dockLines.push(framed ? fg.muted + '│ ' + RESET + content + padRight(displayWidth(cut), width) + fg.muted + ' │' + RESET : content)
    }
    if (framed) {
      dockLines.push(fg.muted + '╭' + '─'.repeat(cols - 2) + '╮' + RESET)
      if (picker) row('Select ' + kind + (menu.query ? ' · filter: ' + menu.query : ''), BOLD + fg.accent)
    }
    if (!highlighted) row(empty, fg.muted)
    for (const item of menu.visible(framed ? menuBudget - (picker ? 3 : 2) : 1)) {
      const label = picker ? item.label + ' (' + item.detail + ')' + (item.active ? ' [current]' : '') : ('/' + item.label).padEnd(10) + ' ' + item.detail
      if (item === highlighted) row('› ' + label, fg.accent + BOLD)
      else row('  ' + label, item.active ? fg.success : fg.muted)
    }
    if (framed) dockLines.push(fg.muted + '╰' + '─'.repeat(cols - 2) + '╯' + RESET)
  }

  const bodyRows = rows - dockLines.length - composer.visible.length - fixedTail
  const padded = transcript.slice(buildTranscript(cols, palette), bodyRows,
    (text, start, end) => highlightSelection(palette, text, start, end))

  const rule = fg.accent + '─'.repeat(cols) + RESET
  composerTop = bodyRows + dockLines.length + 1
  dockLines.push(rule)
  for (let i = 0; i < composer.visible.length; i++) {
    const lead = i === 0 ? BOLD + fg.accent + '› ' + RESET : '  '
    const text = composer.visible[i]
    let lineBody
    if (editor.empty && i === 0) {
      const hint = clipPlain(turn ? 'Queue a follow-up message…' : 'Ask Clodex to inspect, edit or test code…', composer.inner)
      lineBody = INVERSE + (hint[0] || ' ') + '\x1b[27m' + fg.muted + hint.slice(1) + RESET
    } else if (i === composer.cursorRow) {
      const ch = Array.from(text)
      const at = ch[composer.cursorCol] ?? ' '
      lineBody = fg.text + ch.slice(0, composer.cursorCol).join('') + INVERSE + at + '\x1b[27m' + ch.slice(composer.cursorCol + 1).join('') + RESET
    } else {
      lineBody = fg.text + text + RESET
    }
    dockLines.push(lead + lineBody)
  }
  dockLines.push(rule)

  const leftHint = notice ? sanitizeLine(notice)
    : transcript.offset > 0 ? `↑ ${transcript.offset} lines${transcript.unread ? ' · +' + transcript.unread + ' new' : ''} · wheel/PgDn · Ctrl+End bottom`
    : '? help · / cmd · ^O expand'
  const shortModel = sessionModel ? sessionModel.model.split('/').pop() : ''
  const effortTag = typeof sessionConfig?.effort === 'string' ? sessionConfig.effort : ''
  const modelPart = shortModel ? `${shortModel}${effortTag ? '·' + effortTag : ''} · ` : effortTag ? `effort ${effortTag} · ` : ''
  const ctxPart = sessionUsage?.lastInputTokens
    ? ` · ctx ${formatTokens(sessionUsage.lastInputTokens)}${sessionUsage.cachedTokens ? ` (${Math.round(100 * sessionUsage.cachedTokens / Math.max(1, sessionUsage.inputTokens))}% cached)` : ''}`
    : ''
  const callPart = remainingCalls !== null ? ` · calls ${remainingCalls}` : ''
  const rightHint = `${modelPart}turns: ${turns}${ctxPart}${callPart} · ^] leave · ^D exit`
  const rightColor = remainingCalls !== null && remainingCalls < 64 ? fg.warning : fg.muted
  const maxFooter = Math.max(1, cols - 1)
  const leftW = displayWidth(leftHint)
  const rightW = displayWidth(rightHint)
  const leftColor = notice ? fg.warning : transcript.offset > 0 ? fg.accent : fg.muted
  let footerLine
  if (menu) {
    footerLine = fg.muted + clipPlain('↑/↓ move · Enter select · Esc cancel', maxFooter) + RESET
  } else if (leftW + rightW + 1 <= maxFooter) {
    footerLine = leftColor + leftHint + RESET + ' '.repeat(Math.max(1, maxFooter - leftW - rightW)) + rightColor + rightHint + RESET
  } else if (!notice && transcript.offset === 0 && rightW <= maxFooter) {
    const compactLeft = clipPlain('? help · / cmd', Math.max(0, maxFooter - rightW - 2))
    const compactW = displayWidth(compactLeft)
    footerLine = compactLeft
      ? fg.muted + compactLeft + RESET + ' '.repeat(Math.max(1, maxFooter - compactW - rightW)) + rightColor + rightHint + RESET
      : rightColor + rightHint + RESET
  } else if (!notice && transcript.offset === 0) {
    const shortRight = `${modelPart}turns: ${turns}${ctxPart}${callPart}`
    footerLine = rightColor + clipPlain(shortRight, maxFooter) + RESET
  } else {
    footerLine = leftColor + clipPlain(leftHint, maxFooter) + RESET
  }

  const cursorLineChars = Array.from(composer.visible[composer.cursorRow] ?? '')
  // Markdown resets end inline styling. Every cell still belongs to this canvas.
  const base = palette.bg.canvas + fg.text
  const lines = [...padded, ...dockLines, footerLine]
  if (top) {
    lines.unshift('')
    lines.push('')
  }
  const frame = lines.map(line => {
    const content = sanitizeRow(line, cols)
    return base + ' '.repeat(left) + content.replaceAll(RESET, RESET + base)
      + padRight(displayWidth(sanitizeLine(content)), cols + left) + RESET
  })
  screen.draw(frame, {
    row: top + Math.min(rows - 1, composerTop + 1 + composer.cursorRow),
    col: left + 3 + displayWidth(cursorLineChars.slice(0, composer.cursorCol).join('')),
  }, palette.canvas)
}

function sendPayload(value) {
  void session.send(value).catch(error => {if (!session.signal.aborted) done.reject(error)})
}

function revealComposer() {
  transcript.clearSelection()
  if (transcript.offset > 0) transcript.scrollToBottom()
}

function scrollFeed(delta) {
  transcript.scrollBy(delta)
  if (toastTimer) {clearTimeout(toastTimer); toastTimer = null; notice = ''}
}

function applySessionModel(choice, slot) {
  const req = choice === null
    ? {...(slot && {slot}), model: null}
    : {...(slot && {slot}), model: {provider: choice.provider, model: choice.model}}
  void session.configure(req).then(cfg => {
    if (cfg.model) sessionModel = cfg.model
    sessionConfig = cfg.config ?? null
    showToast(choice === null ? 'Model reset to default' : `Model: ${choice.model} (${choice.provider})`)
    render()
  }, err => {
    if (!session.signal.aborted) {showToast(sanitizeLine(err?.message || 'Model switch failed')); render()}
  })
}

function openPicker(kind, items, query, select) {
  const menu = new MenuSelection(items, query, query ? undefined : items.find(item => item.active))
  const choice = query && menu.uniqueMatch
  if (choice) {
    select(choice.value)
    return
  }
  picker = {kind, menu, select}
}

function openModelPicker(query) {
  showToast('Loading models…')
  render()
  void session.listModels().then(view => {
    if (view.current) sessionModel = view.current
    sessionConfig = view.config ?? null
    const items = view.models ?? []
    if (!items.length) {showToast('No models available on this runtime'); render(); return}
    const parts = query ? query.split(/\s+/) : []
    if (parts[0] === 'reset') {
      const slot = parts[1] && view.slots?.[parts[1]] ? parts[1] : undefined
      applySessionModel(null, slot)
      return
    }
    const slot = parts[0] && view.slots && Object.hasOwn(view.slots, parts[0]) ? parts[0] : undefined
    const filter = slot ? parts.slice(1).join(' ') : query
    const slotView = slot ? view.slots[slot] : (view.slots?.default ?? Object.values(view.slots ?? {})[0])
    const active = slotView ? {provider: slotView.provider, model: slotView.model} : sessionModel
    openPicker('model', items.map(item => ({
      value: item, label: item.model, detail: item.provider + (item.settings?.effort?.length ? ' · effort' : ''),
      active: item.provider === active?.provider && item.model === active?.model,
    })), filter, choice => applySessionModel(choice, slot))
    notice = ''
    render()
  }, err => {
    if (!session.signal.aborted) {showToast(sanitizeLine(err?.message || 'Failed to list models')); render()}
  })
}

function runSlashCommand(line) {
  const parts = line.trim().split(/\s+/)
  const cmd = parts[0].toLowerCase()
  const args = parts.slice(1)
  if (cmd === '/exit') {done.resolve(); return}
  if (cmd === '/theme') {
    openPicker('theme', themes.map(theme => ({
      value: theme, label: theme.name, detail: theme.mode,
      active: theme === activeTheme,
    })), args.join(' '), theme => {
      activeTheme = theme
      showToast('Theme: ' + theme.name)
    })
    return
  }
  if (cmd === '/model') {
    openModelPicker(args.join(' ').trim())
    return
  }
  if (cmd === '/effort') {
    const level = (args[0] ?? '').toLowerCase()
    void session.listModels().then(view => {
      if (view.current) sessionModel = view.current
      sessionConfig = view.config ?? null
      const activeSlot = view.slots?.default ?? Object.values(view.slots ?? {})[0]
      const supported = activeSlot?.settings?.effort ?? []
      if (!supported.length) {
        pushEntry({type: 'notice', text: `${activeSlot?.model ?? sessionModel?.model ?? 'Current model'} does not support reasoning effort.`})
        transcript.scrollToBottom()
        render()
        return
      }
      if (!level) {
        const cur = typeof sessionConfig?.effort === 'string' ? sessionConfig.effort : 'default'
        pushEntry({type: 'notice', text: `Reasoning effort: ${cur}. Usage: /effort <${supported.join('|')}|default>`})
        transcript.scrollToBottom()
        render()
        return
      }
      if (level !== 'default' && level !== 'reset' && !supported.includes(level)) {
        showToast(`Unknown effort "${level}". Supported: ${supported.join(', ')} or default`)
        render()
        return
      }
      const nextVal = level === 'default' || level === 'reset' ? null : level
      return session.configure({config: {effort: nextVal}}).then(cfg => {
        sessionConfig = cfg.config ?? null
        showToast(nextVal ? `Effort set to ${nextVal}` : 'Effort reset to default')
        render()
      })
    }).catch(err => {
      if (!session.signal.aborted) {showToast(sanitizeLine(err?.message || 'Failed to update effort')); render()}
    })
    return
  }
  if (cmd === '/copy') {
    const picked = transcript.selectedText()
    const lastReply = [...timeline].reverse().find(item => item.type === 'assistant' && item.text)?.text ?? ''
    if (!copyText(picked || lastReply)) showToast('Nothing to copy yet')
    return
  }
  if (cmd === '/help') {
    pushEntry({type: 'notice', text: [
      'Commands: ' + COMMANDS.map(item => '/' + item.label + (item.args ? ' ' + item.args : '')).join(' · '),
      'Scroll, copy & tools: drag/double-click copy · click or Ctrl+O expand output · wheel · PgUp/PgDn · Ctrl+Home/End',
      'Keys: Enter send · Alt+Enter/Ctrl+J newline · Esc interrupt · ↑/↓ history · Ctrl+] leave · Ctrl+D exit',
    ].join('\n')})
    transcript.scrollToBottom()
    return
  }
  if (cmd === '/status') {
    const files = modifiedFiles.size ? [...modifiedFiles].join(', ') : 'none yet'
    const mod = sessionModel ? ` · Model: ${sessionModel.provider}/${sessionModel.model}` : ''
    const eff = typeof sessionConfig?.effort === 'string' ? ` · Effort: ${sessionConfig.effort}` : ''
    const budget = remainingCalls !== null ? ` · Calls left: ${remainingCalls}` : ''
    const cachePct = sessionUsage?.inputTokens ? Math.round(100 * sessionUsage.cachedTokens / sessionUsage.inputTokens) : 0
    const tok = sessionUsage ? ` · Tokens: ${formatTokens(sessionUsage.inputTokens)} in / ${formatTokens(sessionUsage.outputTokens)} out (${cachePct}% cached)` : ''
    pushEntry({type: 'notice', text: `Session: ${session.shortId}${mod}${eff} · Turns: ${turns}${budget}${tok} · Status: ${turn ? statusLabel() : 'Idle'} · Modified: ${files}`})
    transcript.scrollToBottom()
    return
  }
  if (cmd === '/review') {
    if (turn) {notice = 'Finish or interrupt (Esc) the current turn before /review'; return}
    const paths = args.length ? args : modifiedFiles.size ? [...modifiedFiles] : ['.']
    sendPayload({command: 'review', paths})
    return
  }
  pushEntry({type: 'notice', text: `Unknown command: ${cmd}. Type /help for available commands.`})
  transcript.scrollToBottom()
}

function triggerEscape() {
  if (turn) {
    notice = 'Interrupting current turn…'
    void session.interrupt().catch(err => {if (!session.signal.aborted) {notice = sanitizeLine(err?.message || 'Interrupt failed'); render()}})
  } else if (transcript.hasSelection) {
    transcript.clearSelection()
  } else if (transcript.offset > 0) {
    transcript.scrollToBottom()
  } else if (!editor.empty) {
    editor.clear()
  }
  render()
}

function handleInput(ev) {
  if (ev.type === 'eof') {done.resolve(); return}
  if (ev.type === 'focus') return
  const menu = activeMenu()
  if (ev.type === 'key' && menu?.move(ev.key)) {render(); return}
  if (picker) {
    if (ev.type === 'text') {menu.filter(menu.query + sanitizeLine(ev.text)); render(); return}
    if (ev.type === 'key') {
      const k = ev.key
      if (k === 'escape' || k === 'ctrl+c') {picker = null; render(); return}
      if (k === 'ctrl+d') {done.resolve(); return}
      if (k === 'backspace') {menu.backspace(); render(); return}
      if (k === 'enter' && menu.selected) {
        const select = picker.select
        picker = null
        select(menu.selected.value)
        render()
        return
      }
    }
    return
  }
  if (ev.type === 'mouse') {
    const area = contentArea()
    const row = ev.row - area.top, col = ev.col - area.left
    if (ev.action === 'down' && (col < 1 || col > area.cols || row < 1 || row > area.rows)) return
    if (ev.action === 'down' && row >= composerTop) {
      revealComposer()
      editor.clickCol(col - 3)
      render()
      return
    }
    const res = transcript.handleMouse(ev.action, col, row)
    if (res.copied) copyText(res.copied)
    if (res.toggled) res.toggled.expanded = !isExpanded(res.toggled)
    render()
    return
  }
  if (ev.type === 'text') {
    if (ev.text === '?' && editor.empty && !turn) {runSlashCommand('/help'); render(); return}
    revealComposer()
    editor.insert(ev.text)
    render()
    return
  }
  const page = Math.max(4, contentArea().rows - 8)
  const k = ev.key
  if (k === 'ctrl+d') {done.resolve(); return}
  if (k === 'escape' && menu) {editor.clear(); render(); return}
  if (k === 'escape') {triggerEscape(); return}
  if (k === 'ctrl+c') {
    const picked = transcript.selectedText()
    if (picked) {copyText(picked); transcript.clearSelection()}
    else if (!editor.empty) editor.clear()
    else if (turn) {triggerEscape(); return}
    else {done.resolve(); return}
  } else if (k === 'ctrl+o') {
    expandedAll = !expandedAll
    for (const entry of timeline) if (entry.type === 'tool') entry.expanded = undefined
  } else if (k === 'ctrl+l') screen.invalidate()
  else if (k === 'pageup') scrollFeed(page)
  else if (k === 'pagedown') scrollFeed(-page)
  else if (k === 'scroll+up') scrollFeed(3)
  else if (k === 'scroll+down') scrollFeed(-3)
  else if (k === 'ctrl+home') transcript.scrollToTop()
  else if (k === 'ctrl+end') transcript.scrollToBottom()
  else if (k === 'up') {if (transcript.offset > 0 || !editor.historyPrev()) scrollFeed(2)}
  else if (k === 'down') {if (!editor.historyNext()) scrollFeed(-2)}
  else if (k === 'tab') {
    if (menu?.selected) editor.set('/' + menu.selected.label + (menu.selected.args ? ' ' : ''))
  } else if (k === 'enter') {
    if (menu?.selected) editor.set('/' + menu.selected.label)
    const text = editor.submit(!editor.draft.trim().startsWith('/'))
    if (text) {
      if (text.startsWith('/')) runSlashCommand(text)
      else {
        if (turn) queued.push(text)
        notice = ''
        transcript.scrollToBottom()
        sendPayload(text)
      }
    }
  } else {
    if (k === 'newline') revealComposer()
    editor.edit(k)
  }
  render()
}


function diffFromEdits(edits) {
  let added = 0, removed = 0
  const diff = []
  for (const edit of Array.isArray(edits) ? edits : []) {
    const oldLines = edit?.oldText ? String(edit.oldText).split('\n') : []
    const newLines = edit?.newText ? String(edit.newText).split('\n') : []
    removed += oldLines.length
    added += newLines.length
    for (const line of oldLines) if (diff.length < 200) diff.push('- ' + line)
    for (const line of newLines) if (diff.length < 200) diff.push('+ ' + line)
  }
  return {added, removed, diff}
}

function outputTail(stdout, stderr) {
  const combined = sanitizeMultiline([typeof stdout === 'string' ? stdout : '', typeof stderr === 'string' ? stderr : ''].filter(Boolean).join('\n')).trimEnd()
  return combined ? combined.split('\n').slice(-200).map(line => line.slice(0, 400)) : []
}

function activityKind(ev) {
  if (TOOL_KINDS[ev.binding]) return TOOL_KINDS[ev.binding]
  if (ev.name === 'review' || (ev.input && typeof ev.input === 'object' && Array.isArray(ev.input.paths) && typeof ev.input.goal === 'string')) return 'review'
  return null
}

function activityStartFields(kind, input) {
  const inp = input && typeof input === 'object' ? input : {}
  if (kind === 'list' || kind === 'inspect') return {path: inp.path ?? '.'}
  if (kind === 'search') return {mode: inp.mode, query: inp.query ?? '', path: inp.path ?? '.'}
  if (kind === 'read' || kind === 'delete' || kind === 'mkdir') return {path: inp.path ?? ''}
  if (kind === 'edit') return {path: inp.path ?? '', edits: inp.edits}
  if (kind === 'write') {
    const content = typeof inp.content === 'string' ? inp.content : ''
    const exact = content && !content.includes('\n…\n')
    return {path: inp.path ?? '', contentLines: exact ? content.replace(/\n$/, '').split('\n').length : 0}
  }
  if (kind === 'exec') return {command: inp.command ?? inp.process_id ?? '', args: Array.isArray(inp.args) ? inp.args : [], ...(inp.process_id && {processId: inp.process_id})}
  if (kind === 'web_search') return {query: inp.query ?? ''}
  if (kind === 'web_fetch') return {url: inp.url ?? ''}
  if (kind === 'review') return {paths: Array.isArray(inp.paths) ? inp.paths : ['.']}
  if (kind === 'context_list') return {target: inp.name ?? ''}
  return {}
}

function handleActivity(ev) {
  if (ev.parent === session.primaryCall) {
    if (ev.phase === 'started') startTurn(ev.startedAt)
    if (activityKind(ev) !== 'review') return
  }
  const parentTool = ev.parent ? pendingTools.get(ev.parent) : undefined
  if (parentTool?.kind === 'review') {
    if (ev.phase === 'started') {
      const subKind = activityKind(ev)
      if (subKind) parentTool.detail = toolPendingLabel({kind: subKind, ...activityStartFields(subKind, ev.input)})
    }
    return
  }
  const kind = activityKind(ev)
  if (!kind) return
  activeStream = null
  if (ev.phase === 'started') {
    if (ev.binding === 'computer.write_stdin' && ev.input?.process_id) {
      const existing = [...pendingTools.values()].find(e => e.processId === ev.input.process_id)
      if (existing) {pendingTools.set(ev.call, existing); return}
    }
    const entry = {type: 'tool', binding: ev.binding, kind, startedAt: ev.startedAt ?? Date.now(), pending: true, ...activityStartFields(kind, ev.input)}
    pushEntry(entry)
    pendingTools.set(ev.call, entry)
    return
  }
  const existing = pendingTools.get(ev.call)
  if (!existing) return
  pendingTools.delete(ev.call)
  const durationMs = ev.durationMs ?? Math.max(0, Date.now() - (existing.startedAt ?? Date.now()))
  const ok = ev.outcome?.status === 'completed'
  const val = ok && ev.outcome?.value && typeof ev.outcome.value === 'object' ? ev.outcome.value : null
  const stillRunning = ev.binding === 'computer.write_stdin' && ok && val?.state === 'running'
  const patch = {pending: stillRunning, ok, durationMs, ...(!ok && {error: outcomeError(ev.outcome)})}
  if (ok) {
    if (kind === 'list') Object.assign(patch, {path: val?.path ?? existing.path, count: Array.isArray(val?.entries) ? val.entries.length : 0})
    else if (kind === 'inspect') Object.assign(patch, {path: val?.path ?? existing.path, fileKind: val?.kind ?? 'file', bytes: val?.bytes ?? 0, entries: val?.entries ?? 0})
    else if (kind === 'mkdir') Object.assign(patch, {path: val?.path ?? existing.path})
    else if (kind === 'search') Object.assign(patch, {count: Array.isArray(val?.matches) ? val.matches.length : 0, more: !!val?.next})
    else if (kind === 'read') Object.assign(patch, {path: val?.path ?? existing.path, offset: val?.offset ?? 0,
      lines: typeof val?.content === 'string' && val.content ? val.content.replace(/\n$/, '').split('\n').length : 0, totalLines: val?.total_lines ?? 0})
    else if (kind === 'edit') {
      const path = val?.path ?? existing.path
      if (path) modifiedFiles.add(path)
      Object.assign(patch, {path, ...diffFromEdits(existing.edits)})
    } else if (kind === 'write') {
      const path = val?.path ?? existing.path
      if (path) modifiedFiles.add(path)
      Object.assign(patch, {path, bytes: val?.bytes ?? 0, lines: existing.contentLines ?? 0})
    } else if (kind === 'delete') Object.assign(patch, {path: val?.path ?? existing.path})
    else if (kind === 'exec') Object.assign(patch, {
      exitCode: val?.exitCode ?? null, timedOut: !!val?.timedOut, truncated: !!val?.truncated,
      ...(val?.process_id && {processId: val.process_id, state: val.state}),
      output: outputTail(val?.stdout, val?.stderr),
    })
    else if (kind === 'web_search') Object.assign(patch, {count: Array.isArray(val?.results) ? val.results.length : 0})
    else if (kind === 'web_fetch') Object.assign(patch, {url: val?.url ?? existing.url, status: val?.status ?? null, bytes: val?.bytes ?? 0, truncated: !!val?.truncated})
    else if (kind === 'review') Object.assign(patch, {summary: String(ev.outcome?.value ?? '')})
    else if (kind === 'context_read') Object.assign(patch, {bytes: typeof val?.text === 'string' ? Buffer.byteLength(val.text) : (val?.bytes ?? 0)})
    else if (kind === 'context_list') Object.assign(patch, {count: Array.isArray(val?.items) ? val.items.length : 0})
    else if (kind === 'history') Object.assign(patch, {count: Array.isArray(val?.entries) ? val.entries.length : 0})
  }
  Object.assign(existing, patch)
  if (!pendingTools.size) activeLabel = 'Thinking'
}

function applyEvent(event) {
  if (event.type === 'retry') {modelProgress = retryMessage(event.value); return}
  if (event.type === 'telemetry') {
    remainingCalls = event.value.budget.remaining
    if (event.value.usage) sessionUsage = event.value.usage
    if (event.value.model) sessionModel = event.value.model
    sessionConfig = event.value.config ?? null
    return
  }
  if (event.type === 'progress') {
    const ev = event.value
    if (ev.phase === 'running' && ev.detail) {
      const active = pendingTools.get(ev.call)
      if (active) active.detail = ev.detail
    }
    const label = formatProgressNotice(ev)
    if (label && label !== modelProgress) modelProgress = label
    return
  }
  if (event.type === 'activity') {handleActivity(event.value); return}
  if (event.type === 'input') {
    if (typeof event.value === 'string') {
      const text = sanitizeMultiline(event.value)
      if (queued[0] === text) queued.shift()
      pushEntry({type: 'user', text})
      notice = ''
      transcript.scrollToBottom()
    }
    return
  }
  if (event.type !== 'output') return
  const val = event.value
  if (typeof val === 'string') {
    if (!val || (!activeStream && !val.trim())) return
    if (!activeStream) {
      activeStream = {type: 'assistant', text: val.replace(/^\s*\n+/, '')}
      pushEntry(activeStream)
    } else activeStream.text += val
    activeLabel = 'Responding'
    modelProgress = ''
    return
  }
  if (!val || typeof val !== 'object') return
  if (val.event === 'turn') {
    if (val.phase === 'start') {
      modelProgress = ''; activeStream = null; clearPendingTools()
    } else if (val.phase === 'end') {
      const reply = typeof val.reply === 'string' ? val.reply : ''
      if (reply) {if (activeStream) activeStream.text = reply; else pushEntry({type: 'assistant', text: reply})}
      activeStream = null; modelProgress = ''; clearPendingTools()
      notice = ''; turns++; endTurn()
    } else if (val.phase === 'interrupted' || val.phase === 'failed') {
      clearPendingTools(); activeStream = null; modelProgress = ''
      queued = []; notice = ''; endTurn()
      pushEntry(val.phase === 'interrupted' ? {type: 'interrupted'} : {type: 'failed', status: val.status, error: val.error})
    }
  }
}

async function observe() {
  for await (const frame of terminalFrames(screen.rows, session.stream)) {
    for (const event of frame) {
      if (event.type === 'outcome' || event.type === 'detached') return completedValue(event.value)
      applyEvent(event)
    }
    render()
  }
}

const input = new TerminalInput(handleInput, process.stdin)
const stopResize = screen.onResize(() => render())
screen.open()
input.open()
render()

let failure, reply
try {
  reply = await Promise.race([observe(), done.promise])
} catch (error) {
  failure = sanitizeLine(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
} finally {
  if (toastTimer) clearTimeout(toastTimer)
  endTurn()
  stopResize()
  input.close()
  screen.close()
  session.dispose()
}
if (failure) process.stderr.write(failure + '\n')
else if (reply != null) process.stdout.write(sanitizeMultiline(reply) + '\n')
