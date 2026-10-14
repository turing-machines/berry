import { hasKeys, isObject } from '../../utils/object.ts'
import { encode, immutable, type Json } from '../memory/value.ts'
import type { Tool } from '../control/tool.ts'
import type { Retry } from './error.ts'

export type Question = Readonly<{ instructions: Json }> & (
  | Readonly<{ type: 'noul'; criteria?: Readonly<{ true?: Json; false?: Json }> }>
  | Readonly<{ type: 'choice'; criteria: Readonly<Record<string, Json>> }>
  | Readonly<{ type: 'score'; criteria: readonly Json[] }>
)
export type Questions = Readonly<Record<string, Question>>
export type Answer =
  | Readonly<{ type: 'noul'; noul: number }>
  | Readonly<{ type: 'choice'; choice: string; probabilities: Readonly<Record<string, number>>; confidence: number }>
  | Readonly<{ type: 'score'; score: number; probabilities: Readonly<Record<string, number>>; confidence: number; legend: Readonly<Record<string, Json>> }>
export type ClassificationInput = Readonly<{ state: Json; questions: Questions; retry?: Retry }>
export type ClassificationResult = Readonly<{ answers: Readonly<Record<string, Answer>>; usage: Json; metadata: Json }>

export interface Classification extends Tool {
  readonly admission?: Json | undefined
  prepare(input: ClassificationInput, settings: Readonly<Record<string, Json>>): Json
}

function entry(value: unknown): boolean {
  return typeof value === 'string' ? value.trim().length > 0 : isObject(value) || Array.isArray(value)
}

export function readQuestions(value: unknown): Questions {
  const questions = immutable(value)
  if (!isObject(questions) || !Object.keys(questions).length) throw new Error('Classification requires named questions')
  for (const [name, q] of Object.entries(questions)) {
    if (!name || !isObject(q) || !entry(q.instructions)
      || Object.keys(q).some(key => !['type', 'instructions', 'criteria'].includes(key))) throw new Error('Invalid classification question')
    if (q.type === 'noul') {
      if (q.criteria !== undefined && (!isObject(q.criteria)
        || Object.keys(q.criteria).some(key => !['true', 'false'].includes(key))
        || Object.values(q.criteria).some(value => !entry(value)))) throw new Error('Invalid noul criteria')
    } else if (q.type === 'choice') {
      if (!isObject(q.criteria) || Object.keys(q.criteria).length < 2
        || Object.entries(q.criteria).some(([label, value]) => !label || value !== null && !entry(value))) throw new Error('Invalid choice criteria')
    } else if (q.type === 'score') {
      if (!Array.isArray(q.criteria) || q.criteria.length < 2
        || q.criteria.some(value => value !== null && !entry(value))) throw new Error('Invalid score criteria')
    } else throw new Error(`questions[${JSON.stringify(name)}].type: unsupported classification question type ${JSON.stringify(q.type)}; expected "noul", "choice", or "score". For generation of text or JSON fields, use output schema instead of classification questions.`)
  }
  return questions as Questions
}

function unit(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
}

export function readClassification(value: unknown, questions: Questions): ClassificationResult {
  const result = immutable(value) as ClassificationResult
  if (!result || !hasKeys(result.answers, Object.keys(questions)) || result.usage === undefined || result.metadata === undefined) {
    throw new Error('Classification must answer every requested question exactly once')
  }
  for (const [name, q] of Object.entries(questions)) {
    const answer = result.answers[name]!
    if (!isObject(answer) || answer.type !== q.type) throw new Error('Classification answer type mismatch')
    if (answer.type === 'noul') {
      if (!unit(answer.noul)) throw new Error('Invalid noul probability')
      continue
    }
    const labels = q.type === 'choice' ? Object.keys(q.criteria) : (q.criteria as readonly Json[]).map((_, i) => String(i))
    if (!unit(answer.confidence) || !hasKeys(answer.probabilities, labels)
      || Object.values(answer.probabilities).some(p => !unit(p))
      || Math.abs(Object.values(answer.probabilities).reduce((a, b) => a + b, 0) - 1) > 0.010000001) {
      throw new Error('Invalid classification distribution')
    }
    if (answer.type === 'choice') {
      if (!labels.includes(answer.choice)
        || Object.values(answer.probabilities).some(p => p > answer.probabilities[answer.choice]!)) throw new Error('Invalid classification choice')
    } else {
      if (!Number.isFinite(answer.score) || answer.score < 0 || answer.score > labels.length - 1
        || !hasKeys(answer.legend, labels)
        || labels.some((label, i) => encode(answer.legend[label]) !== encode((q.criteria as readonly Json[])[i]))) {
        throw new Error('Invalid classification score or legend')
      }
    }
  }
  return result
}
