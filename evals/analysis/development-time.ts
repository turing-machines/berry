export type Segment = {id: string; sessionId: string; name: string; category: string;
  start: number; end: number; source: string; status: string; parentId?: string;
  args?: Record<string, string | number | boolean>}

export function union(intervals: readonly {start: number; end: number}[]) {
  const merged: {start: number; end: number}[] = []
  for (const interval of [...intervals].sort((a, b) => a.start - b.start || a.end - b.end)) {
    if (interval.end <= interval.start) continue
    const last = merged.at(-1)
    if (last && interval.start <= last.end) last.end = Math.max(last.end, interval.end)
    else merged.push({...interval})
  }
  return merged
}
const length = (intervals: readonly {start: number; end: number}[]) => union(intervals).reduce((total, item) => total + item.end - item.start, 0)

export function summarize(segments: readonly Segment[]) {
  const tasks = segments.filter(item => item.category === 'turn')
  const active = union(tasks.length ? tasks : segments)
  const measured = segments.filter(item => !['turn', 'native-scope'].includes(item.category) && item.end > item.start)
  const clip = (items: readonly Segment[]) => items.flatMap(item => active.flatMap(window => {
    const start = Math.max(window.start, item.start), end = Math.min(window.end, item.end)
    return end > start ? [{start, end}] : []
  }))
  const activeMs = length(active), measuredMs = length(clip(measured))
  const categories = [...new Set(measured.map(item => item.category))].sort().map(category => {
    const items = measured.filter(item => item.category === category), intervals = clip(items)
    return {category, count: items.length, wallMs: length(intervals),
      cumulativeMs: intervals.reduce((total, item) => total + item.end - item.start, 0)}
  })
  const perTurn = tasks.map(task => {
    const children = measured.flatMap(item => {
      const start = Math.max(item.start, task.start), end = Math.min(item.end, task.end)
      return end > start ? [{start, end}] : []
    })
    return {id: task.id, start: new Date(task.start).toISOString(), status: task.status, wallMs: task.end - task.start,
      measuredMs: length(children), unattributedMs: task.end - task.start - length(children)}
  })
  return {activeMs, measuredMs, unattributedMs: activeMs - measuredMs,
    uncertainTurns: tasks.filter(item => item.status === 'unknown').length,
    coverage: activeMs ? measuredMs / activeMs : 0,
    accounting: 'Wall time is the union of active turns. Category unions overlap and must not be added. Unattributed time is not model inference.',
    categories, turns: perTurn,
    longest: [...measured].sort((a, b) => b.end - b.start - (a.end - a.start)).slice(0, 30)
      .map(item => ({...item, wallMs: item.end - item.start,
        selfMs: item.end - item.start - length(measured.filter(child => child.parentId === item.id).map(child =>
          ({start: Math.max(item.start, child.start), end: Math.min(item.end, child.end)})))}))}
}

// Independent lanes prevent crossing X intervals, which Perfetto cannot treat
// as synchronous nesting. Recorded parent IDs remain evidence, never a guess.
export function traceEvents(segments: readonly Segment[]) {
  const events: object[] = [], processes = new Map<string, number>(), tracks = new Map<string, {ends: number[]; ids: number[]}>()
  let nextTrack = 1
  for (const item of [...segments].sort((a, b) => a.start - b.start || b.end - a.end)) {
    let pid = processes.get(item.sessionId)
    if (!pid) {
      pid = processes.size + 1; processes.set(item.sessionId, pid)
      events.push({ph: 'M', name: 'process_name', pid, tid: 0, args: {name: item.sessionId}})
    }
    const key = pid + ':' + item.category, track = tracks.get(key) ?? {ends: [], ids: []}, ends = track.ends
    let lane = ends.findIndex(end => end <= item.start)
    if (lane === -1) {
      lane = ends.length
      track.ids[lane] = nextTrack++
      events.push({ph: 'M', name: 'thread_name', pid, tid: track.ids[lane], args: {name: item.category + ' ' + (lane + 1)}})
    }
    ends[lane] = item.end; tracks.set(key, track)
    const event = {pid, tid: track.ids[lane], ts: item.start * 1000, cat: item.category, name: item.name,
      args: {id: item.id, source: item.source, status: item.status, parentId: item.parentId, ...item.args}}
    events.push(item.end === item.start ? {...event, ph: 'i', s: 't'} : {...event, ph: 'X', dur: (item.end - item.start) * 1000})
  }
  return {traceEvents: events, displayTimeUnit: 'ms'}
}
