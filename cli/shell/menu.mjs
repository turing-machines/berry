import {Box, Divider, h, useContext, useTheme} from './ink.mjs'
import {Text} from './theme.mjs'
import {Line, pageContentRows, PaneBody, PaneFocus, selectedText} from './view.mjs'

const headerRows = 2
const gutterWidth = 2

export function menuLabelWidth(sdk, items) {
  return items.reduce((width, item) => Math.max(width, sdk.displayWidth(sdk.sanitizeLine(item.label))), 0)
}

// Measure a page once. Filtering and cursor movement leave columns aligned.
export function tableLayout(sdk, {headers, flex, optional, rightAlign}, items) {
  const widths = headers.map(sdk.displayWidth)
  for (const item of items) {
    item.cells = item.cells.map(sdk.sanitizeLine)
    for (let i = 0; i < widths.length; i++) widths[i] = Math.max(widths[i], sdk.displayWidth(item.cells[i]))
  }
  function format(width) {
    const columns = headers.map((_, i) => i)
    for (const index of optional) {
      if (sdk.tableWidth(columns.map(i => widths[i])) <= width) break
      columns.splice(columns.indexOf(index), 1)
    }
    const flexWidth = Math.max(1, width - sdk.tableWidth(columns.map(i => i === flex ? 0 : widths[i])))
    return cells => columns.map(i => {
      const size = i === flex ? flexWidth : widths[i]
      const value = cells[i]
      const text = sdk.displayWidth(value) <= size ? value : sdk.clipPlain(value, size - 1) + '…'
      const padding = ' '.repeat(size - sdk.displayWidth(text))
      return i === rightAlign ? padding + text : text + padding
    }).join(sdk.tableGap).trimEnd()
  }
  return {format, minWidth: sdk.tableWidth(widths.map((w, i) => i === flex ? sdk.displayWidth(headers[i]) : w))}
}

function MenuRow({sdk, selected, current, marked, headerWidth, popup, children}) {
  const active = useContext(PaneFocus) && selected
  const {colors, preset, policy} = useTheme()
  const role = sdk.menuRowRole(active, current, marked)
  const style = {wrap: 'truncate-end', bold: Boolean(headerWidth) || role === 'chosen',
    underline: !policy.color && role === 'chosen', tone: role ? 'onMenu' : popup ? 'onSurfaceMuted' : 'text'}
  return h(Box, {flexShrink: 0, height: headerWidth ? headerRows : 1, flexDirection: 'column',
    backgroundColor: policy.color && role ? preset.menu[role].background : undefined},
    h(Box, null,
      h(Box, {width: gutterWidth, flexShrink: 0, backgroundColor: policy.color && active ? preset.menu.cursor.background : undefined},
        h(Text, style, selected ? '› ' : '  ')),
      h(Text, style, children)),
    headerWidth && h(Divider, {width: headerWidth, color: colors.rule}))
}

// The divider occupies one terminal cell. Both columns keep their own gutter.
function Columns({leftWidth, left, right}) {
  const {colors} = useTheme()
  return h(Box, {flexGrow: 1},
    h(Box, {width: leftWidth + 1, flexShrink: 0, flexDirection: 'column',
      borderStyle: 'single', borderColor: colors.rule, borderTop: false, borderBottom: false, borderLeft: false}, left),
    h(Box, {flexGrow: 1, flexBasis: 0, flexDirection: 'column'}, right))
}

// Rendering and hit testing use the same column-major window into MenuSelection.
export function menuWindow(sdk, viewport, menu, page, table, fallbackNotice, selection) {
  const marks = page.batch?.marked
  const popup = Boolean(viewport.popup)
  const aligned = page.labelWidth !== undefined
  const available = popup ? viewport.rows : pageContentRows(viewport)
  const tags = !popup && (marks?.size || menu.query)
  const showTitle = available > 1 && (popup || tags || !table && !aligned)
  const title = showTitle ? sdk.sanitizeLine(tags ? [page.title, marks?.size && marks.size + ' selected',
    menu.query && 'filter: ' + menu.query].filter(Boolean).join(' · ') : page.title) : ''
  const firstRow = 1 + (title ? 1 : 0) + (table ? headerRows : 0)
  const showHint = !popup || available > firstRow
  const chrome = firstRow - 1 + Number(popup && showHint)
  const height = popup ? Math.min(available, chrome + Math.max(1, menu.total)) : available
  const columnHeight = Math.max(1, height - chrome)
  const columns = page.table?.repeat && viewport.columns >= 2 * (gutterWidth + table.minWidth) + 2 ? 2 : 1
  const capacity = columnHeight * columns
  const list = menu.visible(capacity)
  const needsBar = menu.total > capacity
  const cols = Math.max(1, viewport.columns - Number(needsBar))
  const leftWidth = columns === 2 ? Math.floor((cols - 1) / 2) : cols
  const rightStart = leftWidth + 1
  const leftFormat = table?.format(leftWidth - gutterWidth)
  const rightFormat = columns === 2 && table.format(cols - rightStart - gutterWidth)
  const labelWidth = Math.min(page.labelWidth ?? 0, Math.floor((cols - gutterWidth) * 2 / 3))
  const rows = list.map((item, i) => {
    if (item.separator) return {plain: '', styled: ''}
    const format = i < columnHeight ? leftFormat : rightFormat
    let label = item.label
    if (item.detail && aligned) {
      label = sdk.clipPlain(label, labelWidth)
      label += sdk.padRight(sdk.displayWidth(label), labelWidth) + sdk.tableGap + item.detail
    } else if (item.detail) label += ' (' + item.detail + ')'
    const plain = item.line ? item.line(cols - gutterWidth) : format ? format(item.cells) : sdk.clipPlain(label, cols - gutterWidth)
    return {plain, styled: plain}
  })
  const errors = page.error && sdk.wrapPlain(page.error, cols - gutterWidth).slice(0, capacity)
  if (errors) for (const plain of errors) rows.push({plain, styled: plain})
  const visible = selection ? selection.slice(rows, rows.length, selectedText, 0) : rows.map(row => row.styled)
  const body = visible.map((text, i) => {
    const item = list[i]
    if (item?.separator) return h(Divider, {key: item.id, width: cols})
    return h(MenuRow, {key: item?.id ?? i, sdk, popup, current: item?.current, selected: item && item === menu.selected, marked: marks?.has(item?.id)}, text)
  })
  if (!body.length) body.push(h(Line, {key: 'empty', dimColor: true}, (page.query || menu.query) ? 'No matches' : 'Empty'))
  const heading = (format, width) => h(MenuRow, {sdk, headerWidth: width}, format(page.table.headers))
  const header = h(Box, {flexDirection: 'column', flexShrink: 0},
    title && h(Line, {bold: true}, title),
    columns === 2 ? h(Columns, {leftWidth, left: heading(leftFormat, leftWidth), right: heading(rightFormat, cols - rightStart)}) :
      table && heading(leftFormat, viewport.columns))
  const footer = showHint && h(Line, {tone: popup ? 'onSurfaceMuted' : 'muted'}, sdk.sanitizeLine(page.notice || fallbackNotice || ''))
  const content = h(PaneBody, {header, footer: popup && footer,
    scrollbar: needsBar ? {contentHeight: Math.ceil(menu.total / columns), viewportHeight: columnHeight, scrollOffset: Math.ceil(menu.top / columns)} : undefined},
    columns === 2 ? h(Columns, {leftWidth, left: body.slice(0, columnHeight), right: body.slice(columnHeight)}) : body)
  function pointAt(x, y) {
    const right = columns === 2 && x > rightStart
    const row = y - firstRow
    const index = row + (right ? columnHeight : 0)
    const inside = x > 0 && x <= cols && !(columns === 2 && x === rightStart) && row >= 0 && row < columnHeight
    return {item: inside && !list[index]?.separator ? list[index] : undefined, row: index + 1, col: x - (right ? rightStart : 0) - gutterWidth}
  }
  function moveAcross(key) {
    if (columns !== 2) return false
    const index = list.indexOf(menu.selected)
    if (index >= 0) {
      const next = key === 'right' ? index + columnHeight : index - columnHeight
      if (list[next]) menu.focus(list[next])
    } else if (menu.selected) menu.focus(menu.selected)
    return true
  }
  return {content, footer: !popup && footer, height, list, capacity, moveAcross, pointAt}
}
