const BATCH_DOCS = 4
const CONCURRENCY = 6

async function unwrap(name, handlePromise) {
  const outcome = await (await handlePromise).wait()
  if (outcome.status !== 'completed') throw new Error(name + ' failed: ' + JSON.stringify(outcome))
  return outcome.value
}

async function listMarkdownDocs(ctx) {
  const paths = []
  let offset
  for (;;) {
    const page = await unwrap('files_list', ctx.call('files_list', {path: 'docs', limit: 100, ...(offset !== undefined && {offset})}))
    for (const entry of page.entries ?? []) {
      if (entry.type === 'file' && entry.name.endsWith('.md')) paths.push('docs/' + entry.name)
    }
    if (page.next === null || page.next === undefined) break
    offset = page.next
  }
  return paths.sort()
}

function parseHeader(text) {
  const head = text.slice(0, 400)
  const statusMatch = /^Status:\s*(ACTIVE|SUPERSEDED|DRAFT)/m.exec(head)
  const supMatch = /^Supersedes:\s*(\S+)/m.exec(head)
  return {
    status: statusMatch ? statusMatch[1].toLowerCase() : 'active',
    supersedes: supMatch ? supMatch[1] : null,
  }
}

export async function audit(input, ctx) {
  const paths = await listMarkdownDocs(ctx)

  // Read documents via workspace I/O and deterministically skip SUPERSEDED/DRAFT files
  // before spending model context tokens on them.
  const activeRaw = []
  for (let i = 0; i < paths.length; i += 8) {
    const slice = paths.slice(i, i + 8)
    const loaded = await Promise.all(slice.map(async path => {
      const res = await unwrap('files_read_text', ctx.call('files_read_text', {path, limit: 400}))
      const header = parseHeader(res.content ?? '')
      return {path, content: res.content ?? '', ...header}
    }))
    for (const doc of loaded) if (doc.status === 'active') activeRaw.push(doc)
  }

  // Phase 1: Parallel isolated batch extraction (~8-12K tokens per batch, 1-turn tool-free).
  const batches = []
  for (let i = 0; i < activeRaw.length; i += BATCH_DOCS) batches.push(activeRaw.slice(i, i + BATCH_DOCS))

  const extractedDocs = []
  for (let i = 0; i < batches.length; i += CONCURRENCY) {
    const wave = batches.slice(i, i + CONCURRENCY)
    const results = await Promise.all(wave.map(docs => unwrap('inspect', ctx.call('inspect', {
      documents: docs.map(d => ({path: d.path, supersedes: d.supersedes, content: d.content})),
      queries: input.queries,
    }))))
    for (const r of results) extractedDocs.push(...(r.documents ?? []))
  }

  // Phase 2: Focused synthesis over compact structured claims only (zero prose filler).
  const candidate = await unwrap('synthesize', ctx.call('synthesize', {
    prompt: input.prompt,
    queries: input.queries,
    documents: extractedDocs,
  }))

  // Phase 3: Independent claim-grounding verification in a fresh context against exact cited files.
  const verified = await unwrap('verify', ctx.call('verify', {
    prompt: input.prompt,
    queries: input.queries,
    candidate,
    activeFiles: activeRaw.map(doc => ({path: doc.path, supersedes: doc.supersedes})),
  }))

  return {
    contradictions: verified.contradictions,
    authoritative: verified.authoritative,
    _meta: {
      documentsInspected: paths.length,
      activeDocuments: activeRaw.length,
      batches: batches.length,
      verificationCaught: verified.revisionsCount,
    },
  }
}
