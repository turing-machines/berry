const BATCH = 6
const CONCURRENCY = 6
const MIN_GAP_DAYS = 14

async function unwrap(name, handlePromise) {
  const outcome = await (await handlePromise).wait()
  if (outcome.status !== 'completed') throw new Error(name + ' failed: ' + JSON.stringify(outcome))
  return outcome.value
}

async function listIncidents(ctx) {
  const paths = []
  let offset
  for (;;) {
    const page = await unwrap('files_list', ctx.call('files_list', {path: 'incidents', limit: 100, ...(offset !== undefined && {offset})}))
    for (const entry of page.entries ?? []) {
      if (entry.type === 'file' && entry.name.endsWith('.md')) paths.push('incidents/' + entry.name)
    }
    if (page.next === null || page.next === undefined) break
    offset = page.next
  }
  return paths.sort()
}

function parseMeta(text) {
  const id = /^# Incident Report\s+(INC-\d+)/m.exec(text)?.[1] ?? ''
  const date = /^Date:\s*(\d{4}-\d{2}-\d{2})/m.exec(text)?.[1] ?? ''
  const region = /^Region:\s*(\S+)/m.exec(text)?.[1] ?? ''
  return {id, date, region}
}

function dayNumber(iso) {
  return Math.round(Date.parse(iso + 'T00:00:00Z') / 86400_000)
}

export async function solve(input, ctx) {
  const paths = await listIncidents(ctx)

  // Read all incident files via workspace I/O ($0 tokens).
  const loaded = []
  for (let i = 0; i < paths.length; i += 8) {
    const slice = paths.slice(i, i + 8)
    const batch = await Promise.all(slice.map(async path => {
      const res = await unwrap('files_read_text', ctx.call('files_read_text', {path, limit: 200}))
      const content = res.content ?? ''
      return {path, ...parseMeta(content), content}
    }))
    loaded.push(...batch)
  }

  // Phase 1: Isolated semantic classification in small 6-doc batches (~4K context per batch).
  const batches = []
  for (let i = 0; i < loaded.length; i += BATCH) batches.push(loaded.slice(i, i + BATCH))

  const classified = new Map()
  for (let i = 0; i < batches.length; i += CONCURRENCY) {
    const wave = batches.slice(i, i + CONCURRENCY)
    const results = await Promise.all(wave.map(docs => unwrap('classify', ctx.call('classify', {
      incidents: docs.map(d => ({id: d.id, content: d.content})),
    }))))
    for (const res of results) {
      for (const item of res.items ?? []) classified.set(item.id, item)
    }
  }

  // Phase 2: Independent verification of any low-confidence or retracted classifications.
  const auditTargets = loaded.filter(d => {
    const c = classified.get(d.id)
    return !c || c.retracted || c.confidence === 'low'
  })
  let caught = 0
  if (auditTargets.length) {
    const reviewed = await unwrap('verify', ctx.call('verify', {
      incidents: auditTargets.map(d => ({
        id: d.id,
        content: d.content,
        proposed: classified.get(d.id) ?? null,
      })),
    }))
    caught = reviewed.revisionsCount ?? 0
    for (const item of reviewed.items ?? []) classified.set(item.id, item)
  }

  // Phase 3: Deterministic O(N^2) counting and cross-incident pairing in JS (zero arithmetic/attention error).
  const active = []
  const counts = {memory_leak: 0, deadlock: 0, clock_skew: 0, auth_bypass: 0}
  for (const doc of loaded) {
    const c = classified.get(doc.id)
    if (!c || c.retracted) continue
    if (Object.hasOwn(counts, c.rootCause)) {
      counts[c.rootCause]++
      active.push({id: doc.id, region: doc.region, day: dayNumber(doc.date), rootCause: c.rootCause})
    }
  }

  const pairs = []
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const a = active[i], b = active[j]
      if (a.rootCause === b.rootCause && a.region === b.region && Math.abs(a.day - b.day) >= MIN_GAP_DAYS) {
        pairs.push(a.id < b.id ? [a.id, b.id] : [b.id, a.id])
      }
    }
  }
  pairs.sort((x, y) => x[0].localeCompare(y[0]) || x[1].localeCompare(y[1]))

  return {
    counts,
    pairs,
    _meta: {
      incidentsRead: loaded.length,
      activeCount: active.length,
      verificationCaught: caught,
    },
  }
}
