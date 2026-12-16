import {Content} from '../memory/content.ts'
import {isDigest} from '../memory/reference.ts'
import {name} from '../history/name.ts'
import {InvalidCallInput} from './invalid-call-input.ts'
import type {Value} from '../memory/value.ts'
import {documentValidator, schemaConstraints} from '../../utils/schema-document.ts'
import {hasKeys, isObject, sameValue} from '../../utils/object.ts'

// The host supplies the name and content root of a package routine at linkage.
// Keeping the root as an identifier grants no access to the rest of the package.
export type PackageOrigin = Readonly<{name: string; root: string}>

export function checkPackageOrigin(value: unknown): void {
  if (!isObject(value) || !hasKeys(value, ['name', 'root']) || !isDigest(value.root)) throw new Error('Invalid binding package origin')
  name(value.name)
}

export type Schema = Readonly<{[key: string]: Value}>
export type ContractDefinition = Readonly<{description?: string; input?: Schema | null; output?: Schema}>
export type Operation = Readonly<{id: string; description: string; input: Schema; output: Schema}>

// Berry-supplied tools use one portable ID from source import to model dispatch.
export function toolId(id: string): string {
  if (!/^[a-z][a-z0-9]*(?:_[a-z][a-z0-9]*)*$/.test(id) || id.length > 64)
    throw new Error('Invalid Berry tool ID: ' + id)
  return id
}

export function resultObject(properties: Readonly<Record<string, Schema>>, required = Object.keys(properties)): Schema {
  return {type: 'object', properties, required}
}

export const operationSchema = {type: 'object', additionalProperties: false, required: ['id', 'description', 'input', 'output'],
  properties: {id: {type: 'string', minLength: 1}, description: {type: 'string'}, input: {type: 'object'}, output: {type: 'object'}}} as const

function acceptInput(value: Value) {return value}
const unrestrictedInput = Object.assign(acceptInput, {read: acceptInput})

export class Contract {
  readonly content: Content
  readonly input: (value: Value) => Value
  readonly readInput: (value: Value) => Value
  readonly #output: ReturnType<typeof documentValidator>

  static restore(content: Content, byteLimit: number): Contract {
    const contract = new Contract(content.value as ContractDefinition, byteLimit)
    if (contract.content.ref !== content.ref) throw new Error('Invalid retained callable contract')
    return contract
  }

  constructor(definition: ContractDefinition, byteLimit: number) {
    if (definition.description !== undefined && typeof definition.description !== 'string') throw new Error('Invalid operation description')
    // Omitted constraints accept any JSON value. Capture before compiling so
    // mutation of an authored schema cannot change an accepted Call's contract.
    this.content = new Content({description: definition.description ?? '', input: definition.input === undefined ? {} : definition.input,
      output: definition.output === undefined ? {} : definition.output}, byteLimit)
    const schemas = this.content.value as {readonly input: Schema | null; readonly output: Schema}
    // An argumentless callable accepts the invocation and binds no operand.
    const input = schemas.input === null ? undefined : Contract.inputValidator(schemas.input)
    this.input = input ?? (() => null)
    this.readInput = input?.read ?? this.input
    this.#output = documentValidator(JSON.stringify(schemas.output), true)
    Object.freeze(this)
  }

  get definition(): Required<ContractDefinition> {return this.content.value as Required<ContractDefinition>}

  sameConstraints(other: Contract): boolean {
    const a = this.definition, b = other.definition
    return sameValue(schemaConstraints(a.input), schemaConstraints(b.input)) && sameValue(schemaConstraints(a.output), schemaConstraints(b.output))
  }

  // Producers can check a proposal against the advertised schema. Only the
  // accepting binding can grant a Call identity and authorize an effect.
  static inputValidator(schema: Schema) {
    const document = JSON.stringify(schema)
    if (document === '{}') return unrestrictedInput
    const validate = documentValidator(document, true)
    const refuse = (error: string): never => {throw new InvalidCallInput('Invalid call input: ' + error)}
    return Object.assign((value: Value) => {
      const error = validate(value)
      return error ? refuse(error) : value
    }, {
      read(value: Value) {
        const result = validate.read(value)
        return result.error ? refuse(result.error) : result.value
      },
    })
  }

  readOutput(value: Value) {return this.#output.read(value)}

  output(value: Value): void {
    const error = this.#output(value)
    if (error) throw new Error(`Invalid call result: ${error}`)
  }
}
