import {setImmediate} from 'node:timers/promises'
import {lexicalScores} from '../../utils/lexical.ts'
import {largeLifeCases, largeLifeHistory, largeLifeSources} from '../fixtures/life-history-large.ts'
import {scenario} from '../scenario.ts'

type Rankings = {questions: Record<string, string[]>; originals: Record<string, string[]>; records: number}
const limit = 16

export default scenario({
  id: 'life-history-retrieval', version: '1', boundary: 'contract', modelMode: 'none', timeoutMs: 180000, evidenceBytes: 200000,
  description: 'Measure lexical passage retrieval on 10,000 synthetic notes. Search each original conversation by an exact passage and report recall on held-out natural questions.',
  async run({signal, evidence}) {
    const records = largeLifeHistory(), texts = records.map(record => record.text)
    const rank = async (query: string) => {
      await setImmediate(undefined, {signal})
      return lexicalScores(query, texts).map((score, i) => ({id: records[i]!.id, score}))
        .filter(row => row.score > 0).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
        .slice(0, limit).map(row => row.id)
    }
    const originals: Record<string, string[]> = {}, questions: Record<string, string[]> = {}
    for (const source of largeLifeSources) {
      const original = records.find(record => record.source === source.id)!
      originals[original.id] = await rank(original.text)
    }
    for (const item of largeLifeCases) questions[item.id] = await rank(item.question)
    await evidence.json('rankings', {records: records.length, originals, questions})
  },
  graders: [{id: 'lexical-retrieval', version: '1', required: true, async assess(evidence) {
    const {originals, questions, records} = await evidence.json<Rankings>('rankings')
    const notes = largeLifeHistory()
    const exact = largeLifeSources.filter(source => {
      const id = notes.find(record => record.source === source.id)!.id
      return originals[id]?.includes(id)
    }).length
    const complete = largeLifeCases.every(item => Array.isArray(questions[item.id]))
    const recall = largeLifeCases.reduce((sum, item) =>
      sum + item.relevant.filter(id => questions[item.id]?.includes(id)).length / item.relevant.length, 0) / largeLifeCases.length
    return {status: records === 10000 && exact === 100 && largeLifeCases.length === 105 && complete ? 'pass' : 'fail',
      explanation: 'Each exact passage must retrieve its original among the top 16. Mean recall measures the fraction of labeled notes retrieved per natural question.',
      metrics: {records, questions: largeLifeCases.length, exact, meanRecall: recall}, evidence: ['rankings']}
  }}],
})
