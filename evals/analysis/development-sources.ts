import {createReadStream} from 'node:fs'
import {readFile, readdir} from 'node:fs/promises'
import {createInterface} from 'node:readline'
import {join} from 'node:path'
import type {Segment} from './development-time.ts'

export async function timingJournals(directory: string, sessionId: string, since: number, until: number) {
  const segments: Segment[] = [], starts = new Map<string, Segment>(), jobs = new Set<string>()
  let malformed = 0
  const files = await readdir(directory).catch(error => {if (error.code === 'ENOENT') return []; throw error})
  for (const name of files.filter(name => /^\d{4}-\d{2}-\d{2}-.+\.jsonl$/.test(name))) {
    if (name.slice(0, 10) > new Date(until).toISOString().slice(0, 10)) continue
    const source = join(directory, name)
    for await (const line of createInterface({input: createReadStream(source), crlfDelay: Infinity})) {
      let row
      try {row = JSON.parse(line)} catch {malformed++; continue}
      if (row.args?.sessionId !== sessionId || !Number.isFinite(row.ts) || typeof row.id !== 'string') continue
      const time = row.ts / 1000
      if (time > until) continue
      if (row.args.workloadId && row.args.workloadSession) jobs.add(row.args.workloadSession + ':' + row.args.workloadId)
      if (row.ph === 'b') starts.set(row.id, {id: row.id, sessionId, start: time, end: time, status: 'open',
        name: row.name, category: row.cat, source, ...(row.args.parentId ? {parentId: row.args.parentId} : {})})
      else if (row.ph === 'e') {
        const item = starts.get(row.id)
        if (!item) continue
        item.end = Math.max(item.start, time); item.status = row.args.status
        item.args = {durationMs: row.args.durationMs, ...(typeof row.args.cached === 'boolean' ? {cached: row.args.cached} : {})}
      }
    }
  }
  for (const item of starts.values()) {
    if (item.status === 'open') item.end = Math.max(item.start, until)
    if (item.end >= since) segments.push({...item, start: Math.max(since, item.start)})
  }
  return {segments, jobs, malformed}
}

// Explicit receipt inputs are useful for older work. They are never selected by
// similar names or timestamps from another agent's qualification.
export async function qualificationTiming(directory: string, sessionId: string, since: number, until: number) {
  const source = join(directory, 'qualification.json'), report = JSON.parse(await readFile(source, 'utf8'))
  if (report.timing?.sessionId && report.timing.sessionId !== sessionId) throw new Error('Qualification belongs to a different session')
  const segments: Segment[] = []
  for (const [index, step] of report.steps.entries()) {
    const start = Date.parse(step.started)
    if (!Number.isFinite(start) || start > until) continue
    const end = typeof step.elapsedMs === 'number' ? start + step.elapsedMs : Math.min(Date.parse(report.finished) || until, until)
    if (end < since || end < start) continue
    segments.push({id: step.timingId ?? source + ':' + index, sessionId, name: step.name, category: 'qualification',
      start: Math.max(start, since), end: Math.min(end, until), source, status: step.status,
      args: {association: report.timing?.sessionId ? 'recorded-session' : 'explicit-input', ...(step.reusedFrom ? {cached: true} : {})}})
  }
  return segments
}

export async function workloadTiming(directory: string, jobs: ReadonlySet<string>, sessionId: string, since: number, until: number) {
  const segments: Segment[] = []
  for (const host of new Set([...jobs].map(job => job.split(':')[0]!))) {
    if (!/^[a-f0-9]{32}$/.test(host)) continue
    const source = join(directory, 'events-' + host + '.jsonl'), states = new Map<string, {queued?: number; started?: number; finished?: number}>()
    let lines
    try {lines = (await readFile(source, 'utf8')).split('\n')}
    catch (error) {if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error}
    for (const line of lines) {
      let row
      try {row = JSON.parse(line)} catch {continue}
      if (!jobs.has(host + ':' + row.job)) continue
      const time = Date.parse(row.time)
      if (!Number.isFinite(time) || time > until || !['queued', 'started', 'finished'].includes(row.type)) continue
      const state = states.get(row.job) ?? {}
      state[row.type as 'queued' | 'started' | 'finished'] = time; states.set(row.job, state)
    }
    for (const [job, state] of states) for (const [category, start, end] of [
      ['queue', state.queued, state.started ?? state.finished], ['workload', state.started, state.finished],
    ] as const) {
      if (start === undefined || start > until || (end ?? until) < since) continue
      segments.push({id: host + ':' + job + ':' + category, sessionId, name: 'Workload ' + category, category,
        start: Math.max(start, since), end: Math.max(start, Math.min(end ?? until, until)), source, status: end === undefined ? 'open' : 'complete'})
    }
  }
  return segments
}
