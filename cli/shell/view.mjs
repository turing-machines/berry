import {Box, ScrollBar, Text as InkText, useTheme, createContext, h, useAnimation, useCursor} from './ink.mjs'
import {KeyBar} from './key-bar.mjs'
import {Spinner, Surface, Text} from './theme.mjs'

export const PaneFocus = createContext(false)
// Single source of truth for vertical workbench chrome:
// 1 header row + 1 top gap + pane body + 1 bottom gap + 1 compositor key bar.
export const paneTopOffset = 2
export const paneChromeRows = 4

// Embedded applications own their terminal cells. Sanitize the PTY frame
// before displaying it inside Ink so control sequences cannot move Shell's cursor.
export function PtyFrame({sdk, rows, width}) {
  const text = rows.map(row => sdk.sanitizeRow(row, width)).join('\n')
  return h(InkText, {wrap: 'truncate'}, useTheme().policy.color ? text : sdk.stripAnsi(text))
}

export function Line({children, ...style}) {
  return h(Text, {wrap: 'truncate-end', ...style}, children || ' ')
}

// Modal viewports already exclude the footer. Pane footers share the pane height.
export function pageContentRows(viewport) {
  return Math.max(1, viewport.rows - Number(!viewport.modal))
}

export function PaneBody({header, children, footer, scrollbar, overlay}) {
  const {colors} = useTheme()
  const showBar = scrollbar && scrollbar.contentHeight > scrollbar.viewportHeight && scrollbar.viewportHeight >= 2
  const content = h(Box, {flexDirection: 'column', flexGrow: 1, flexBasis: 0, overflow: 'hidden'}, children)
  return h(Box, {height: '100%', flexDirection: 'column'},
    header,
    h(Box, {flexDirection: 'row', flexGrow: 1, flexBasis: 0, overflow: 'hidden'},
      content,
      showBar && h(Box, {width: 1, flexShrink: 0, height: scrollbar.viewportHeight},
        h(ScrollBar, {
          placement: 'inset',
          style: 'line',
          contentHeight: scrollbar.contentHeight,
          viewportHeight: scrollbar.viewportHeight,
          scrollOffset: scrollbar.scrollOffset,
          color: colors.rule,
        }))),
    footer, overlay)
}

export function selectMouse(transcript, viewport, event, firstRow = 1, firstCol = 1) {
  const {copied, toggled} = transcript.handleMouse(event.action, event.col - firstCol + 1, event.row - firstRow + 1)
  if (copied) viewport.copy(copied)
  return toggled
}

export function copySelection(transcript, viewport, control) {
  if (!transcript.hasSelection) return false
  const text = transcript.selectedText()
  if (text) {viewport.copy(text); control.notice('Copied selection')}
  transcript.clearSelection()
  return true
}

export function selectedText(plain, start, end) {
  const chars = Array.from(plain)
  return h(Line, null, chars.slice(0, start).join(''),
    h(Text, {inverse: true}, chars.slice(start, end).join('')), chars.slice(end).join(''))
}

function Activity({startedAt, label}) {
  const {time} = useAnimation({interval: 1000})
  const seconds = Math.floor(Math.max(0, startedAt == null ? time : Date.now() - startedAt) / 1000)
  const elapsed = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
  return h(Spinner, {label: label + ' · ' + elapsed})
}

function renderRow(node, key) {
  return typeof node === 'string' ? h(Line, {key}, node)
    : h(Box, {key, height: 1, flexShrink: 0, flexDirection: 'column'}, node)
}

export function renderRows(nodes) {
  return nodes.map(renderRow)
}

export function MenuOverlay({menu}) {
  return h(Surface, {position: 'absolute', top: menu.top ?? 0, width: '100%', height: menu.height, flexDirection: 'column'}, menu.content)
}

export function chatBody(viewport, editor, activity) {
  const activityRows = activity ? (editor ? 2 : 1) : 0
  const box = editor?.layout(Math.max(1, viewport.columns - 4), Math.max(1, Math.min(5, viewport.rows - 6 - activityRows)))
  const available = Math.max(0, viewport.rows - (box ? box.visible.length + 4 : 1) - activityRows)
  return {available, box, activityRows, activity}
}

export function drawChat(sdk, viewport, transcript, rows, {available, box, activityRows, activity}, status, startedAt, draftSelection, palette, {top, bar, initialOffset, moreBelow}) {
  const showBar = moreBelow || rows.length > available && (initialOffset > 0 || (top === undefined ? transcript.offset > 0 : top < rows.length - available))
  const body = Math.max(0, available - (showBar && !box ? 2 : 0))
  const menu = palette.render(viewport, body)
  transcript.place(rows, body, initialOffset ? Math.max(0, rows.length - body - initialOffset) : top)
  const composerTop = body + activityRows + 2
  const prompt = ' › '
  const draftCol = prompt.length + 1
  const draftRow = box ? composerTop + 1 : 0
  let draftRows
  let cursor
  if (box) {
    const prefix = Array.from(box.visible[box.cursorRow]).slice(0, box.cursorCol).join('')
    cursor = {row: draftRow + box.cursorRow, col: draftCol + sdk.displayWidth(prefix), visible: true}
    const lines = box.visible.map((value, i) => {
      const plain = sdk.sanitizeLine(value)
      return {plain, styled: plain, joinBefore: box.continued[i] ? '' : '\n'}
    })
    draftRows = draftSelection.slice(lines, lines.length, selectedText).map((line, i) =>
      h(Line, {key: i, tone: 'onSelection'},
        h(Text, {bold: true, tone: i === 0 ? 'selectionAccent' : 'onSelection'}, i === 0 ? prompt : ' '.repeat(prompt.length)), line))
  }
  const scrollbar = showBar ? (bar ?? {contentHeight: rows.length, scrollOffset: transcript.top}) : undefined
  const jumpLabel = transcript.unread > 0
    ? ` ↓ ${transcript.unread} new · Jump to latest (End) `
    : ' ↓ Jump to latest (End) '
  const jumpWidth = Math.min(viewport.columns, sdk.displayWidth(jumpLabel))
  const jump = showBar && {width: jumpWidth, left: Math.floor((viewport.columns - jumpWidth) / 2),
    row: box ? composerTop - 1 : composerTop}
  const footer = h(Box, {flexDirection: 'column'},
    activityRows > 0 && h(Box, {marginTop: box ? 1 : 0, height: 1, overflow: 'hidden'},
      h(Activity, {startedAt, label: activity})),
    jump && h(Surface, {alignSelf: 'flex-start', marginLeft: jump.left, marginTop: box ? 0 : 1, width: jump.width,
      height: 1, flexShrink: 0, overflow: 'hidden'}, h(Line, {tone: 'onSelection', bold: true}, jumpLabel)),
    box && h(Surface, {marginTop: jump ? 0 : 1, paddingY: 1, flexShrink: 0, flexDirection: 'column'}, draftRows),
    h(Line, {dimColor: true}, status))
  // A bounded strip keeps its row keys while Ink scrolls the viewport between screen boundaries.
  const offset = body ? transcript.top % body : 0
  const start = transcript.top - offset
  const strip = rows.slice(start, start + 2 * body).map((row, i) => {
    const node = transcript.styledRow(row, start + i, selectedText)
    return renderRow(node, row.position ? row.position + '/' + row.line : start + i)
  })
  viewport.draw(h(PaneBody, {
    footer,
    overlay: menu && h(MenuOverlay, {menu}),
    scrollbar: scrollbar && {...scrollbar, viewportHeight: body},
  }, h(Box, {height: body, flexShrink: 0, flexDirection: 'column', overflow: 'hidden', contentOffsetY: offset},
    h(Box, {flexDirection: 'column', flexShrink: 0}, strip))), cursor)
  return {jump, scrollbar, draftRow, draftCol, draftHeight: box?.visible.length ?? 0}
}

// The same three sections position Ink content, the terminal caret and mouse targets.
function modalFrame(columns, rows, width, maxHeight, footerRows, contentRows = Infinity) {
  const chrome = 3 + footerRows // two borders, title and footer
  const height = Math.min(rows, maxHeight, chrome + 3 + contentRows)
  const gap = height >= chrome + 4 ? 1 : 0 // keep a content row in short terminals
  const left = Math.floor((columns - width) / 2), top = Math.floor((rows - height) / 2)
  return {left, top, width, height, gap,
    body: {left: left + 2, top: top + 2 + gap, width: Math.max(1, width - 4), height: height - chrome - 3 * gap}}
}

export function panelDialogFrame(columns, rows, footerRows = 1) {
  return modalFrame(columns, rows, Math.max(1, Math.min(86, columns - 4)), Math.max(6, Math.min(28, rows - 4)), footerRows)
}

export function dialogLayout(sdk, columns, rows, dialog) {
  const confirmText = '[ ' + sdk.sanitizeLine(dialog.confirmLabel) + ' ]'
  const cancelText = '[ ' + sdk.sanitizeLine(dialog.cancelLabel) + ' ]'
  const gap = 3
  const confirmWidth = sdk.displayWidth(confirmText), cancelWidth = sdk.displayWidth(cancelText)
  const buttonsWidth = confirmWidth + gap + cancelWidth
  const footerRows = dialog.fields ? 2 : 1
  const width = Math.max(Math.min(columns - 2, Math.max(dialog.fields ? 72 : 38, buttonsWidth + 6)), Math.min(columns, 32))
  const questionLines = dialog.fields ? [] : sdk.wrapPlain(sdk.sanitizeLine(dialog.question), width - 4)
  const frame = dialog.inline ? panelDialogFrame(columns, rows, footerRows)
    : modalFrame(columns, rows, width, rows, footerRows, dialog.fields?.length ?? questionLines.length)
  const capacity = Math.min(dialog.fields?.length ?? 0, frame.body.height)
  const first = Math.max(0, (dialog.field ?? 0) + 1 - capacity)
  const buttonsLeft = frame.body.left + Math.max(0, Math.floor((frame.body.width - buttonsWidth) / 2)) + 1
  return {...frame, questionLines: questionLines.slice(0, frame.body.height), capacity, first, confirmText, cancelText, buttonGap: gap,
    buttonRow: frame.top + frame.height - frame.gap - 1, firstFieldRow: frame.body.top + 1,
    confirmStart: buttonsLeft, confirmEnd: buttonsLeft + confirmWidth - 1,
    cancelStart: buttonsLeft + confirmWidth + gap, cancelEnd: buttonsLeft + buttonsWidth - 1}
}

// One projection supplies the visible input and its terminal-cell caret, including masked values.
export function fieldRow(sdk, field, focused, width, labelWidth) {
  const inputWidth = Math.max(1, width - labelWidth)
  const chars = Array.from(field.editor.draft)
  if (field.mask) chars.fill('*')
  let start = 0, before = 0
  if (focused && !field.toggle) {
    start = field.editor.cursor
    while (start > 0) {
      const size = sdk.displayWidth(chars[start - 1])
      if (before + size >= inputWidth) break
      before += size
      start--
    }
  }
  const value = field.toggle ? (field.editor.draft === 'true' ? '[x]' : '[ ]') : sdk.clipPlain(chars.slice(start).join(''), inputWidth)
  return {col: focused && !field.toggle ? labelWidth + before + 1 : undefined,
    node: h(FieldRow, {key: field.label, label: field.label, focused, labelWidth, value, toggle: field.toggle, tag: field.tag})}
}

export function drawFieldPage(viewport, title, description, fields, hint) {
  const lines = [h(Line, {bold: true}, title), h(Line, {dimColor: true}, description), h(Line, null)]
  const focused = fields.findIndex(field => field.col !== undefined)
  const row = lines.length + focused
  for (const field of fields) lines.push(field.node)
  const height = pageContentRows(viewport)
  const top = Math.max(0, Math.min(lines.length - height, focused < 0 ? lines.length : row))
  viewport.draw(lines.slice(top, top + height), focused < 0 ? undefined : {row: row - top + 1, col: fields[focused].col, visible: true},
    h(Line, {dimColor: true}, hint))
}

function FieldRow({label, focused, labelWidth, value, toggle, tag}) {
  const {preset, policy} = useTheme()
  const rowFill = focused && policy.color ? preset.menu.cursor.background : undefined
  return h(Box, {height: 1, flexShrink: 0},
    h(Box, {width: labelWidth, backgroundColor: rowFill}, h(Line, {tone: focused ? 'onMenu' : 'onSelection'}, (focused ? '› ' : '  ') + label)),
    h(Surface, {tone: toggle ? 'selection' : 'input', flexGrow: 1},
      h(Line, {tone: 'onSelection'}, value, tag && h(Text, {tone: 'onSurfaceMuted'}, ' (' + tag + ')'))))
}

function Modal({frame, title, children, footer, danger}) {
  const {colors} = useTheme()
  return h(Surface, {left: frame.left, top: frame.top, width: frame.width, height: frame.height,
    position: 'absolute', borderStyle: 'double', borderColor: danger ? colors.error : colors.rule,
    flexDirection: 'column', paddingX: 1, paddingBottom: frame.gap, rowGap: frame.gap, overflow: 'hidden'},
    h(Line, {bold: true, tone: danger ? 'error' : 'onSelection'}, title),
    h(Box, {height: frame.body.height, flexShrink: 0, flexDirection: 'column', overflow: 'hidden'}, children), footer)
}

function DialogFooter({dialog, box}) {
  const {policy, preset} = useTheme()
  function button(label, index, tone) {
    const focused = dialog.field == null && dialog.selected === index
    return h(Text, {tone: focused ? 'onMenu' : tone, bold: focused, underline: focused && !policy.color,
      backgroundColor: focused && policy.color ? preset.menu.cursor.background : undefined}, label)
  }
  return h(Box, {flexDirection: 'column', flexShrink: 0},
    dialog.fields && h(Line, {tone: 'onSurfaceMuted'}, dialog.status || '↑↓ move · Type to edit · Space toggle · Tab buttons'),
    h(Box, {justifyContent: 'center', height: 1},
      button(box.confirmText, 0, dialog.fields ? 'onSelection' : 'error'),
      h(Text, null, ' '.repeat(box.buttonGap)), button(box.cancelText, 1, 'onSelection')))
}

export function WorkbenchView({sdk, columns, rows, panes, cells, notice, cursor, dialog, panelDialog}) {
  const {colors} = useTheme()
  const box = dialog && dialogLayout(sdk, columns, rows, dialog)
  const fields = dialog?.fields?.slice(box.first, box.first + box.capacity).map((field, i) =>
    fieldRow(sdk, field, !dialog.busy && i + box.first === dialog.field, box.body.width, Math.floor(box.body.width * 0.54)))
  const fieldIndex = fields?.findIndex(field => field.col !== undefined) ?? -1
  useCursor().setCursorPosition(fieldIndex >= 0 ? {x: box.body.left - 1 + fields[fieldIndex].col, y: box.firstFieldRow - 1 + fieldIndex} : dialog ? undefined : cursor)
  const prompt = dialog && h(Modal, {frame: box, title: dialog.inline ? panelDialog.title + ' → ' + dialog.title : sdk.sanitizeLine(dialog.title),
    footer: h(DialogFooter, {dialog, box}), danger: !fields}, fields ? fields.map(field => field.node)
      : box.questionLines.map((line, i) => h(Box, {key: i, justifyContent: 'center', height: 1}, h(Text, {tone: 'onSelection'}, line))))
  const backgroundColor = panes.some(pane => pane.width && pane.native) ? undefined : colors.canvas
  const children = []
  for (const pane of panes) {
    if (!pane.width) continue
    const focused = pane.focused && !dialog && !panelDialog
    if (children.length) children.push(h(Box, {key: 'divider', marginLeft: 1, width: 2, borderBackgroundColor: backgroundColor,
      borderStyle: 'single', borderRight: false, borderTop: false, borderBottom: false, borderColor: colors.rule}))
    children.push(h(Box, {key: pane.index, width: pane.width, backgroundColor: pane.native ? undefined : colors.canvas, flexDirection: 'column', overflow: 'hidden'},
      h(Box, {height: 1, backgroundColor: pane.focused ? colors.selection : colors.canvas},
        h(Box, {flexGrow: 1, flexBasis: 0}, h(Line, {bold: pane.focused, tone: pane.focused ? 'onSelection' : 'muted'}, pane.title)),
        pane.focused && h(Text, {bold: true, tone: 'selectionAccent'}, '◆ ')),
      h(Box, {marginTop: 1, height: Math.max(1, rows - paneChromeRows), flexDirection: 'column', overflow: 'hidden'},
        h(PaneFocus.Provider, {value: focused && !pane.overlay}, pane.content),
        pane.overlay && h(PaneFocus.Provider, {value: focused}, pane.overlay))))
  }
  return h(Box, {width: columns, height: rows, flexDirection: 'column', backgroundColor},
    h(Box, {height: rows - 2}, ...children),
    h(Box, {height: 1, backgroundColor: colors.canvas}),
    panelDialog && !dialog?.inline && h(Modal, {frame: panelDialog.frame, title: panelDialog.title, footer: panelDialog.footer},
      h(PaneFocus.Provider, {value: !dialog}, panelDialog.content)),
    notice && !dialog && h(Box, {position: 'absolute', bottom: 1, width: columns, height: 1,
      backgroundColor: colors.selection},
      h(Line, {tone: 'onSelection', bold: true}, notice)),
    prompt,
    h(KeyBar, {cells}))
}
