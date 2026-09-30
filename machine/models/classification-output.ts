import {validateSchema, validateValue, type Schema} from '../control/tool-definition.ts'
import {encode, immutable, type Json} from '../memory/value.ts'
import {readClassification, type Questions, type Question, type Answer} from './classification.ts'

// A schema is the single declaration for question preparation and result decoding.
// This is independent of native syntax and provider transport. Full distributions
// remain in the recorded model result; no confidence threshold or rounding policy
// is silently introduced into a caller's output contract.
export class ClassificationOutput {
  readonly questions: Questions
  readonly #read: (answers: Readonly<Record<string, Answer>>) => Json
  readonly #schema: Schema

  constructor(schema: Schema) {
    validateSchema(schema)
    this.#schema = immutable(schema)
    const questions: Record<string, Question> = Object.create(null)
    const compile = (schema: Schema, path: readonly string[]): ((answers: Readonly<Record<string, Answer>>) => Json) => {
      const key = path.length ? path.map(name => name === '' ? '~2' : name.replace(/~/g, '~0').replace(/\./g, '~1')).join('.') : '$'
      const fail = (reason: string): never => { throw new Error(`Classification output ${key}: ${reason}`) }
      if (Object.hasOwn(schema, 'const')) {
        validateValue(schema.const, schema)
        return () => schema.const!
      }
      const choices = schema.enum?.map(value => ({value, description: encode(value)})) ?? schema.oneOf?.map(branch => {
        if (!Object.hasOwn(branch, 'const')) return fail('oneOf alternatives must declare exact const values')
        return {value: branch.const!, description: branch.description ?? encode(branch.const)}
      }) ?? (schema.type === 'boolean' ? [{value: false, description: 'False'}, {value: true, description: 'True'}] : undefined)
      if (choices) {
        if (new Set(choices.map(item => encode(item.value))).size !== choices.length) fail('choice values must be distinct')
        for (const item of choices) validateValue(item.value, schema)
        if (choices.length === 1) return () => choices[0]!.value
        // Strings keep their exact labels; non-string values use positional labels.
        // Decoding always consults this captured map, never parses a provider string.
        const labels = choices.every(item => typeof item.value === 'string' && item.value.length > 0)
          ? choices.map(item => item.value as string) : choices.map((_, index) => String(index))
        questions[key] = {type: 'choice', instructions: schema.description ?? `Select the value of ${key} using the supplied state and its instructions.`,
          criteria: Object.fromEntries(choices.map((item, index) => [labels[index]!, item.description]))}
        const values = new Map(choices.map((item, index) => [labels[index]!, item.value]))
        return answers => {
          const answer = answers[key]
          if (answer?.type !== 'choice' || !values.has(answer.choice)) return fail('answer is outside the declared choices')
          return values.get(answer.choice)!
        }
      }
      if (schema.type === 'number' && schema.minimum === 0 && schema.maximum === 1) {
        if (!schema.description?.trim()) fail('probability output requires a description of the proposition')
        questions[key] = {type: 'noul', instructions: schema.description!}
        return answers => {
          const answer = answers[key]
          if (answer?.type !== 'noul') return fail('expected a probability answer')
          return answer.noul
        }
      }
      if (schema.type === 'object') {
        const fields = Object.entries(schema.properties ?? {})
        if (schema.additionalProperties !== false || fields.some(([name]) => !schema.required?.includes(name))
          || schema.required?.some(name => !Object.hasOwn(schema.properties ?? {}, name))) {
          return fail('declare a closed object with every property required; optional decisions need an explicit null choice')
        }
        const readers = fields.map(([name, child]) => [name, compile(child, [...path, name])] as const)
        return answers => Object.fromEntries(readers.map(([name, read]) => [name, read(answers)]))
      }
      return fail('use enum, const, oneOf of constants, boolean, a described probability from 0 to 1, or a closed object of those values')
    }
    this.#read = compile(this.#schema, [])
    this.questions = immutable(questions)
  }

  decode(answers: Readonly<Record<string, Answer>>): Json {
    readClassification({answers, usage: null, metadata: null}, this.questions)
    const value = this.#read(answers)
    validateValue(value, this.#schema)
    return immutable(value)
  }
}
