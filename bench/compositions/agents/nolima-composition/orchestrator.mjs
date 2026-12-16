const BATCH = 4
const CONCURRENCY = 6

async function unwrap(name, handlePromise) {
  const outcome = await (await handlePromise).wait()
  if (outcome.status !== 'completed') throw new Error(name + ' failed: ' + JSON.stringify(outcome))
  return outcome.value
}

async function listLogs(ctx) {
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

export async function solve(input, ctx) {
  const paths = await listLogs(ctx)
  const loaded = []
  for (let i = 0; i < paths.length; i += 8) {
    const slice = paths.slice(i, i + 8)
    const batch = await Promise.all(slice.map(async path => {
      const res = await unwrap('files_read_text', ctx.call('files_read_text', {path, limit: 400}))
      return {path, content: res.content ?? ''}
    }))
    loaded.push(...batch)
  }

  // Phase 1: Parallel isolated chunk scan (~7K tokens per batch) to surface every
  // non-routine event, anomaly, hardware/network/badge ID, and ownership mapping.
  const batches = []
  for (let i = 0; i < loaded.length; i += BATCH) batches.push(loaded.slice(i, i + BATCH))
  const findings = []
  for (let i = 0; i < batches.length; i += CONCURRENCY) {
    const wave = batches.slice(i, i + CONCURRENCY)
    const results = await Promise.all(wave.map(docs => unwrap('scan', ctx.call('scan', {documents: docs}))))
    for (const res of results) findings.push(...(res.findings ?? []))
  }

  // Phase 2: Focused multi-hop linking over ONLY the extracted non-routine notes.
  const candidate = await unwrap('resolve', ctx.call('resolve', {
    questions: input.questions,
    findings,
  }))

  // Phase 3: Fresh-context verbatim quote & cross-hop verification against cited files.
  const verified = await unwrap('verify', ctx.call('verify', {
    questions: input.questions,
    candidate,
  }))

  return {
    answers: verified.answers,
    _meta: {
      documentsScanned: loaded.length,
      extractedFindings: findings.length,
      verificationCaught: verified.revisionsCount,
    },
  }
}
