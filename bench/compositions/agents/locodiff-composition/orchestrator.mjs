const BATCH = 7
const CONCURRENCY = 6

async function unwrap(name, handlePromise) {
  const outcome = await (await handlePromise).wait()
  if (outcome.status !== 'completed') throw new Error(name + ' failed: ' + JSON.stringify(outcome))
  return outcome.value
}

async function listPatches(ctx) {
  const paths = []
  let offset
  for (;;) {
    const page = await unwrap('files_list', ctx.call('files_list', {path: 'patches', limit: 100, ...(offset !== undefined && {offset})}))
    for (const entry of page.entries ?? []) {
      if (entry.type === 'file' && entry.name.endsWith('.md')) paths.push('patches/' + entry.name)
    }
    if (page.next === null || page.next === undefined) break
    offset = page.next
  }
  return paths.sort()
}

export async function solve(input, ctx) {
  const paths = await listPatches(ctx)
  const loaded = []
  for (let i = 0; i < paths.length; i += 8) {
    const slice = paths.slice(i, i + 8)
    const batch = await Promise.all(slice.map(async path => {
      const res = await unwrap('files_read_text', ctx.call('files_read_text', {path, limit: 200}))
      const patchId = path.replace(/^patches\//, '').replace(/\.md$/, '')
      return {patchId, content: res.content ?? ''}
    }))
    loaded.push(...batch)
  }

  // Phase 1: Parallel isolated semantic extraction of typed patch operations (~2K tokens per batch).
  const batches = []
  for (let i = 0; i < loaded.length; i += BATCH) batches.push(loaded.slice(i, i + BATCH))
  const parsedById = new Map()
  for (let i = 0; i < batches.length; i += CONCURRENCY) {
    const wave = batches.slice(i, i + CONCURRENCY)
    const results = await Promise.all(wave.map(patches => unwrap('parse', ctx.call('parse', {patches}))))
    for (const res of results) {
      for (const item of res.patches ?? []) parsedById.set(item.patchId, item.ops ?? [])
    }
  }

  // Phase 2: Deterministic chronological state replay in JS (exact renames, arithmetic, reverts).
  const state = new Map()
  const lastPatch = new Map()
  const snapshots = new Map()

  for (const {patchId} of loaded) {
    const ops = parsedById.get(patchId) ?? []
    const before = new Map(state)
    const touched = []
    for (const op of ops) {
      if (op.kind === 'set') {
        state.set(op.key, String(op.value))
        lastPatch.set(op.key, patchId)
        touched.push(op.key)
      } else if (op.kind === 'rename') {
        const val = state.get(op.from)
        if (val !== undefined) {
          state.delete(op.from)
          lastPatch.delete(op.from)
          state.set(op.to, val)
          lastPatch.set(op.to, patchId)
          touched.push(op.from, op.to)
        }
      } else if (op.kind === 'add') {
        const cur = Number(state.get(op.key))
        state.set(op.key, String(cur + Number(op.delta)))
        lastPatch.set(op.key, patchId)
        touched.push(op.key)
      } else if (op.kind === 'mul') {
        const cur = Number(state.get(op.key))
        state.set(op.key, String(cur * Number(op.factor)))
        lastPatch.set(op.key, patchId)
        touched.push(op.key)
      } else if (op.kind === 'revert') {
        const snap = snapshots.get(op.target)
        if (snap) {
          for (const key of snap.touched) {
            const prevVal = snap.before.get(key)
            if (prevVal === undefined) {state.delete(key); lastPatch.delete(key)}
            else {state.set(key, prevVal); lastPatch.set(key, patchId)}
            touched.push(key)
          }
        }
      }
    }
    snapshots.set(patchId, {before, touched})
  }

  return {
    finalState: Object.fromEntries(state),
    lastPatch: Object.fromEntries(lastPatch),
    _meta: {patchesReplayed: loaded.length},
  }
}
