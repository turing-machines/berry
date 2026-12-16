import {Contract, type Schema} from '../linking/contract.ts'
import {encode, capture, type Value} from '../memory/value.ts'
import {isObject} from '../../utils/object.ts'
import {readClassification, type Questions, type Question, type Answer} from '../models/classification.ts'

// The supported vocabulary is the finite subset of the validated JSON Schema.
type FiniteSchema = Schema & Readonly<{title?: string; description?: string; enum?: readonly Value[]; oneOf?: readonly FiniteSchema[];
  propertyNames?: FiniteSchema; properties?: Readonly<Record<string, FiniteSchema>>; required?: readonly string[]}>

// A schema is the single declaration for question preparation and result decoding.
// This is independent of native syntax and provider transport. Full distributions
// remain in the recorded model result; no confidence threshold or rounding policy
// is silently introduced into a caller's output contract. A caller that decides
// by probability declares a distribution and states its own threshold.
export class ClassificationOutput {
  readonly questions: Questions
  readonly #read: (answers: Readonly<Record<string, Answer>>) => Value
  readonly #contract: Contract

  constructor(schema: Schema) {
    this.#contract = new Contract({output: schema}, Number.MAX_SAFE_INTEGER)
    const questions: Record<string, Question> = Object.create(null)
    const compile = (schema: FiniteSchema, path: readonly string[]): ((answers: Readonly<Record<string, Answer>>) => Value) => {
      const key = path.length ? path.map(name => name === '' ? '~2' : name.replace(/~/g, '~0').replace(/\./g, '~1')).join('.') : '$'
      const instructions = schema.description ?? `Select the value of ${key} using the supplied state and its instructions.`
      const fail = (reason: string): never => { throw new Error(`Classification output ${key}: ${reason}`) }
      // readClassification validates each answer against the question registered at this key.
      const ask = <Q extends Question>(question: Q, read: (answer: Extract<Answer, {type: Q['type']}>) => Value) => {
        questions[key] = question
        return (answers: Readonly<Record<string, Answer>>) => read(answers[key] as Extract<Answer, {type: Q['type']}>)
      }
      if (Object.hasOwn(schema, 'const')) {
        new Contract({output: schema}, Number.MAX_SAFE_INTEGER).output(schema.const!)
        return () => schema.const!
      }
      const choices = schema.enum?.map(value => ({value, description: encode(value)})) ?? schema.oneOf?.map(branch => {
        if (!Object.hasOwn(branch, 'const')) return fail('oneOf alternatives must declare exact const values')
        return {value: branch.const!, description: branch.description ?? encode(branch.const!)}
      }) ?? (schema.type === 'boolean' ? [{value: false, description: 'False'}, {value: true, description: 'True'}] : undefined)
      if (choices) {
        if (new Set(choices.map(item => encode(item.value))).size !== choices.length) fail('choice values must be distinct')
        const contract = new Contract({output: schema}, Number.MAX_SAFE_INTEGER)
        for (const item of choices) contract.output(item.value)
        // A titled alternative exposes its compact label. Its exact const
        // stays in the decoder, including when the value is an entire guide.
        const defaults = choices.every(item => typeof item.value === 'string' && item.value.length > 0)
          ? choices.map(item => item.value as string) : choices.map((_, index) => String(index))
        const labels = defaults.map((label, index) => schema.enum === undefined ? schema.oneOf?.[index]?.title ?? label : label)
        if (labels.some(label => !label.trim()) || new Set(labels).size !== labels.length) fail('choice labels must be nonempty and distinct')
        if (choices.length === 1) return () => choices[0]!.value
        const values = new Map(choices.map((item, index) => [labels[index]!, item.value]))
        return ask({type: 'choice', instructions,
          criteria: Object.fromEntries(choices.map((item, index) => [labels[index]!, item.description]))}, answer => values.get(answer.choice)!)
      }
      // A distribution over choices is one question: an object whose property
      // names are the choices and whose values are their probabilities.
      if (schema.type === 'object' && schema.propertyNames) {
        const names = schema.propertyNames, probability = schema.additionalProperties
        const labels = (names.enum ?? names.oneOf?.map(branch => branch.const)) as readonly Value[] | undefined
        if (schema.properties || schema.required || !isObject(probability) || probability.type !== 'number' || probability.minimum !== 0 || probability.maximum !== 1
          || Object.keys(probability).some(name => !['type', 'minimum', 'maximum', 'description'].includes(name)))
          return fail('a distribution declares its choices as propertyNames and each of their values as a probability from 0 to 1')
        if (!labels || labels.length < 2 || labels.some(label => typeof label !== 'string' || !label) || new Set(labels).size !== labels.length)
          return fail('a distribution chooses among at least two distinct nonempty string constants')
        const criteria = names.enum ? labels.map(label => encode(label)) : names.oneOf!.map(branch => branch.description ?? encode(branch.const!))
        return ask({type: 'choice', instructions,
          criteria: Object.fromEntries(labels.map((label, index) => [label as string, criteria[index]!]))}, answer => answer.probabilities)
      }
      if (schema.type === 'number' && schema.minimum === 0 && schema.maximum === 1) {
        if (!schema.description?.trim()) fail('probability output requires a description of the proposition')
        return ask({type: 'noul', instructions: schema.description!}, answer => answer.noul)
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
      return fail('use enum, const, oneOf of constants, boolean, a described probability from 0 to 1, a distribution over choices, or a closed object of those values')
    }
    this.#read = compile(schema as FiniteSchema, [])
    this.questions = capture(questions, Number.MAX_SAFE_INTEGER) as Questions
  }

  decode(result: unknown): Value {
    const {answers} = readClassification(result, this.questions)
    const value = this.#read(answers)
    this.#contract.output(value)
    return capture(value, Number.MAX_SAFE_INTEGER)
  }
}
