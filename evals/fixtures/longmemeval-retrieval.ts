import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {open, readFile} from 'node:fs/promises'
import {performance} from 'node:perf_hooks'
import {setImmediate} from 'node:timers/promises'
import {projectHistory} from '../../machine/history-projection.ts'
import {address} from '../../machine/memory/value.ts'
import {reference} from '../../machine/memory/reference.ts'
import {lexicalScores} from '../../machine/retrieval.ts'
import {isObject} from '../../utils/object.ts'

export const longMemEvalSource = {
  dataset: 'xiaowu0162/longmemeval-cleaned', revision: '98d7416c24c778c2fee6e6f3006e7a073259d48f',
  file: 'longmemeval_s_cleaned.json', bytes: 277383467,
  sha256: 'd6f21ea9d60a0d56f34a05b609c79c88a451d2ae03597821ea3d5a9678c3a442', license: 'MIT',
} as const

type Turn = Readonly<{role: string; content: string; has_answer?: boolean}>
export type LongMemEvalCase = Readonly<{question_id: string; question_type: string; question: string; question_date: string;
  haystack_session_ids: readonly string[]; haystack_dates: readonly string[]; haystack_sessions: readonly (readonly Turn[])[];
  answer_session_ids: readonly string[]}>
export type RetrievalUnit = Readonly<{session: string; turns: readonly number[]; text: string; startByte: number; endByte: number}>
export const longMemEvalArms = ['original-spans', 'dated-spans', 'dated-rounds'] as const
type Arm = typeof longMemEvalArms[number]

// The original public release is hash-pinned. No oracle-only file or answer key
// is fetched separately. The complete file remains in this trial's directory.
export async function downloadLongMemEval(path: string, signal: AbortSignal) {
  const source = longMemEvalSource
  const url = `https://huggingface.co/datasets/${source.dataset}/resolve/${source.revision}/${source.file}`
  const response = await fetch(url, {signal})
  assert.equal(response.status, 200, 'Official pinned dataset download must succeed')
  assert.ok(response.body, 'Dataset response needs a body')
  const file = await open(path, 'wx'), hash = createHash('sha256')
  let bytes = 0
  try {
    for await (const chunk of response.body) {
      signal.throwIfAborted()
      bytes += chunk.byteLength
      assert.ok(bytes <= source.bytes, 'Dataset exceeds its pinned size')
      hash.update(chunk)
      let offset = 0
      while (offset < chunk.byteLength) {
        const written = await file.write(chunk, offset, chunk.byteLength - offset)
        assert.ok(written.bytesWritten > 0, 'Dataset write must advance')
        offset += written.bytesWritten
      }
    }
    await file.sync()
  } finally {await file.close()}
  assert.equal(bytes, source.bytes)
  assert.equal(hash.digest('hex'), source.sha256)
  return {...source, url}
}

export function readLongMemEval(value: unknown): readonly LongMemEvalCase[] {
  assert.ok(Array.isArray(value) && value.length > 0)
  const ids = new Set<string>()
  for (const item of value) {
    assert.ok(isObject(item))
    for (const key of ['question_id', 'question_type', 'question', 'question_date']) assert.equal(typeof item[key], 'string')
    assert.ok(!ids.has(item.question_id as string), 'Question IDs must be distinct')
    ids.add(item.question_id as string)
    for (const key of ['haystack_session_ids', 'haystack_dates', 'answer_session_ids'])
      assert.ok(Array.isArray(item[key]) && item[key].every(value => typeof value === 'string'))
    assert.ok(Array.isArray(item.haystack_session_ids) && Array.isArray(item.haystack_dates))
    assert.ok(Array.isArray(item.haystack_sessions) && item.haystack_sessions.length === item.haystack_session_ids.length
      && item.haystack_sessions.length === item.haystack_dates.length)
    for (const session of item.haystack_sessions) {
      assert.ok(Array.isArray(session))
      for (const turn of session) assert.ok(isObject(turn) && ['user', 'assistant'].includes(String(turn.role))
        && typeof turn.content === 'string' && (turn.has_answer === undefined || typeof turn.has_answer === 'boolean'))
    }
    assert.ok((item.answer_session_ids as string[]).every(id => (item.haystack_session_ids as string[]).includes(id)))
    // Return an allowlist, never reference answers or other benchmark metadata.
  }
  return value.map(item => ({question_id: item.question_id, question_type: item.question_type, question: item.question,
    question_date: item.question_date, haystack_session_ids: item.haystack_session_ids, haystack_dates: item.haystack_dates,
    answer_session_ids: item.answer_session_ids, haystack_sessions: item.haystack_sessions.map((session: Turn[]) =>
      session.map(turn => ({role: turn.role, content: turn.content, ...(turn.has_answer === undefined ? {} : {has_answer: turn.has_answer})})))}))
}

// Only role, original text and (in the declared treatment) timestamp reach the
// shared projector/ranker. Gold session/turn labels stay outside these inputs.
export async function longMemEvalUnits(item: LongMemEvalCase, arm: Arm, signal: AbortSignal): Promise<RetrievalUnit[]> {
  const units: RetrievalUnit[] = []
  for (const [sessionIndex, turns] of item.haystack_sessions.entries()) {
    const session = item.haystack_session_ids[sessionIndex]!, date = item.haystack_dates[sessionIndex]!
    for (let turnIndex = 0; turnIndex < turns.length; turnIndex++) {
      const indexes = [turnIndex], turn = turns[turnIndex]!
      let text = arm === 'original-spans' ? turn.content : `${date}\n${turn.role}: ${turn.content}`
      if (arm === 'dated-rounds' && turn.role === 'user' && turns[turnIndex + 1]?.role === 'assistant') {
        indexes.push(++turnIndex)
        text += `\nassistant: ${turns[turnIndex]!.content}`
      }
      const root = reference(address(text))
      for await (const batch of projectHistory({get: async () => text}, root, {}, turn.role, signal))
        for (const span of batch) units.push({session, turns: indexes, text: span.text,
          startByte: Number(span.source.startByte), endByte: Number(span.source.endByte)})
    }
  }
  return units
}

export function assessLongMemEvalRetrieval(item: LongMemEvalCase, units: readonly Omit<RetrievalUnit, 'text'>[], scores: readonly number[], limit = 16, byteBudget = 32768) {
  assert.equal(units.length, scores.length)
  assert.ok(scores.every(Number.isFinite))
  assert.ok(Number.isSafeInteger(byteBudget) && byteBudget > 0)
  const ranked = units.map((unit, ordinal) => ({...unit, ordinal, score: scores[ordinal]!}))
    .filter(hit => hit.score > 0).sort((a, b) => b.score - a.score || a.ordinal - b.ordinal).slice(0, limit)
  const hits: typeof ranked = []
  let returnedBytes = 0
  for (const hit of ranked) {
    const bytes = hit.endByte - hit.startByte
    assert.ok(Number.isSafeInteger(bytes) && bytes > 0 && bytes <= 2048)
    if (returnedBytes + bytes > byteBudget) break
    returnedBytes += bytes
    hits.push(hit)
  }
  const selectedSessions = [...new Set(hits.map(hit => hit.session))]
  const selectedTurns = [...new Set(hits.flatMap(hit => hit.turns.map(turn => hit.session + '/' + turn)))]
  const goldSessions = [...new Set(item.answer_session_ids)]
  const goldTurns = [...new Set(item.haystack_sessions.flatMap((turns, index) => turns.flatMap((turn, turnIndex) =>
    turn.has_answer ? [item.haystack_session_ids[index] + '/' + turnIndex] : [])))]
  const abstention = item.question_id.endsWith('_abs')
  const recall = (gold: readonly string[], selected: readonly string[]) =>
    gold.length ? gold.filter(id => selected.includes(id)).length / gold.length : null
  const ndcg = (gold: readonly string[], selected: readonly string[]) => {
    if (!gold.length) return null
    const dcg = selected.slice(0, limit).reduce((sum, id, rank) => sum + (gold.includes(id) ? 1 / Math.log2(rank + 2) : 0), 0)
    const ideal = gold.slice(0, limit).reduce((sum, _, rank) => sum + 1 / Math.log2(rank + 2), 0)
    return dcg / ideal
  }
  const sessionRecall = recall(goldSessions, selectedSessions), turnRecall = recall(goldTurns, selectedTurns)
  return {id: item.question_id, group: item.question_type, abstention, sessions: item.haystack_sessions.length,
    repeatedSessionIds: item.haystack_session_ids.length - new Set(item.haystack_session_ids).size,
    turns: item.haystack_sessions.reduce((n, turns) => n + turns.length, 0), units: units.length,
    evidenceSessions: goldSessions.length, evidenceTurns: goldTurns.length,
    sessionRecall, turnRecall, sessionNdcg: ndcg(goldSessions, selectedSessions), turnNdcg: ndcg(goldTurns, selectedTurns),
    completeSessions: sessionRecall === null ? null : sessionRecall === 1, completeTurns: turnRecall === null ? null : turnRecall === 1,
    returnedBytes,
    hits: hits.map(({session, turns, startByte, endByte, score}) => ({session, turns, startByte, endByte, score}))}
}

export async function longMemEvalRetrieval(path: string, signal: AbortSignal, progress: (completed: number) => void = () => {}) {
  const dataset = readLongMemEval(JSON.parse(await readFile(path, 'utf8')))
  assert.equal(dataset.length, 500, 'The official Small baseline uses every question, including abstention')
  const results = []
  for (const [index, item] of dataset.entries()) {
    signal.throwIfAborted()
    for (const arm of longMemEvalArms) {
      const started = performance.now(), units = await longMemEvalUnits(item, arm, signal), indexed = performance.now()
      const scores = lexicalScores(item.question, units.map(unit => unit.text)), searched = performance.now()
      results.push({arm, ...assessLongMemEvalRetrieval(item, units, scores), projectionMs: indexed - started, queryMs: searched - indexed})
    }
    progress(index + 1)
    await setImmediate(undefined, {signal})
  }
  return {scope: 'retrieval-algorithm-only', source: longMemEvalSource, limit: 16, passageBytes: 2048,
    answerModel: null, embeddingModel: null, queries: dataset.length, results}
}
