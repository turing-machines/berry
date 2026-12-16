// An immutable workspace file is both the accepted revision and its history.
// Exclusive creation of N+1 arbitrates writers, including different sessions.
const root = '.berry-plans'
export const key = {type: 'string', pattern: '^[a-z0-9][a-z0-9_-]*$'}
const validKey = new RegExp(key.pattern)

function folder(plan) {
  if (!validKey.test(plan)) throw new Error('Use a lowercase plan key with letters, digits, underscores or hyphens')
  return root + '/p-' + plan
}

async function call(ctx, tool, input) {
  const result = await (await ctx.call(tool, input)).wait()
  if (result.status !== 'completed') throw new Error(tool + ' ' + result.status + ' ' + String(result.value ?? ''))
  return result.value
}

async function* entries(ctx, path) {
  let offset = 0
  do {
    const page = await call(ctx, 'files_list', {path, offset, limit: 1000})
    yield* page.entries
    offset = page.next
  } while (offset != null)
}

export async function* catalog(ctx) {
  for await (const entry of entries(ctx, '.')) {
    if (entry.name !== root) continue
    for await (const item of entries(ctx, root)) {
      if (item.type === 'directory' && item.name.startsWith('p-') && validKey.test(item.name.slice(2))) yield item.name.slice(2)
    }
    return
  }
}

export async function latest(ctx, plan) {
  const path = folder(plan)
  for await (const name of catalog(ctx)) {
    if (name !== plan) continue
    let revision = 0
    for await (const entry of entries(ctx, path)) {
      if (entry.type === 'file' && /^[1-9]\d*\.json$/.test(entry.name))
        revision = Math.max(revision, Number.parseInt(entry.name, 10))
    }
    return revision
  }
  return 0
}

export async function read(ctx, plan, revision) {
  if (revision === 0) return {plan, revision, items: []}
  const path = folder(plan) + '/' + revision + '.json'
  let offset = 0, version, text = ''
  do {
    const page = await call(ctx, 'files_read_text', {path, offset, limit: 1000})
    if (version && version !== page.version) throw new Error('Plan file changed during read')
    version = page.version
    text += page.content
    offset = page.next
  } while (offset != null)
  const snapshot = JSON.parse(text)
  if (snapshot.plan !== plan || snapshot.revision !== revision || !Array.isArray(snapshot.items))
    throw new Error('Inconsistent saved plan revision')
  return snapshot
}

export async function publish(ctx, snapshot) {
  const {plan, revision} = snapshot
  const path = folder(plan)
  if (revision === 1) await call(ctx, 'files_create_directory', {path})
  // Put each record on its own line for paged workspace reads.
  const {items, ...header} = snapshot
  const content = JSON.stringify(header).slice(0, -1) + ',"items":[\n'
    + items.map(item => JSON.stringify(item)).join(',\n') + '\n]}\n'
  const result = await (await ctx.call('files_write', {path: path + '/' + revision + '.json', content})).wait()
  if (result.status === 'completed') return {committed: true, plan, revision, total: items.length}
  if (result.status === 'failed') {
    const current = await latest(ctx, plan)
    if (current >= revision) return {committed: false, plan, revision: current}
  }
  throw new Error('files_write ' + result.status + ' ' + String(result.value ?? ''))
}
