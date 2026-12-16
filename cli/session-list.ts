import {documentScrollTop, sessionPageLimit, type Berry, type SessionQuery} from '../sdk/node/index.ts'
import {defaultTimeout} from './help.ts'
import {printResult, sessionTable} from './output.ts'
import {showDocument} from './terminal-document.ts'

// Two table headings and one line for the prompt or navigation.
const capacity = (rows: number) => Math.max(1, rows - 3)

export async function showSessionList(client: Berry, query: SessionQuery, options: ReadonlyMap<string, string>,
  signal: AbortSignal, interaction?: AbortSignal) {
  const {stdout, env} = process
  if (!interaction || options.has('--no-pager') || env.TERM === 'dumb' || env.PAGER === 'cat' || env.PAGER === '')
    return printResult('session list', await client.listSessions(query, signal), options)

  let height = capacity(stdout.rows || 24), top = 0
  const pageSize = () => Math.min(height, sessionPageLimit.maximum)
  const first = await client.listSessions({...query, limit: query.limit ?? pageSize()}, signal)
  // An explicit limit asks for just that page. Keep visited rows for Back so a
  // changed activity order cannot move the cursor under the reader.
  const items = [...first.items]
  let next = query.limit === undefined ? first.next : null
  const fill = async (count: number, stop: AbortSignal) => {
    while (next && items.length < count) {
      const page = await client.listSessions({...query, limit: pageSize(), after: next}, stop)
      if (page.next === next) throw new Error('The session list cursor did not advance.')
      items.push(...page.items)
      next = page.next
    }
  }
  await fill(height, signal)
  if (!next && items.length <= height) return printResult('session list', {items}, options)

  await showDocument({
    rows(width, rows) {
      height = capacity(rows)
      top = Math.min(top, Math.max(0, items.length - height))
      const end = Math.min(top + height, items.length)
      const table = sessionTable(items.slice(top, end), width).split('\n')
      const range = (top + 1) + '–' + end + (next ? '' : ' of ' + items.length)
      while (table.length < rows - 1) table.push('')
      table.push(range + (width < 54 ? '  ↑↓  q quit' : '  ·  ↑↓ scroll  Space next  b back  q quit'))
      return table
    },
    async input(event, lifetime) {
      const target = documentScrollTop(event, top, height, next ? Infinity : Math.max(0, items.length - height))
      if (target === top) return
      if (next && target + height > items.length)
        await fill(target + height, AbortSignal.any([lifetime, AbortSignal.timeout(defaultTimeout)]))
      top = target
    },
  }, interaction)
}
