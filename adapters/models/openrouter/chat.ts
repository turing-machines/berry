import {generationOutput, structuredOutput} from '../generation-output.ts'
import {GenerationResponseError} from '../generation-response-error.ts'
import {inputCapacity} from '../../../runtime/models/usage.ts'
import {epochEvidence} from '../../../runtime/models/epoch.ts'
import {validateTurns, type GenerationInput} from '../../../runtime/models/generation.ts'
import type {GenerationResult} from '../../../runtime/models/generation-result.ts'
import type {ToolCall} from '../../../runtime/models/tool-result.ts'
import {finalAnswerOnly, turnNotice, type TurnObservation} from '../../../runtime/models/turn-observation.ts'
import {toolResponse, type ToolResult} from '../../../runtime/models/tool-result.ts'
import type {TokenUsage} from '../../../runtime/models/usage.ts'
import {ModelFunctions} from '../model-functions.ts'
import {GenerationPrefix} from '../generation-prefix.ts'
import type {Value} from '../../../runtime/memory/value.ts'
import {Contract} from '../../../runtime/linking/contract.ts'
import {isObject, sameValue} from '../../../utils/object.ts'
import {readJsonText} from '../../../utils/json-text.ts'
import {envelopeSchema} from '../../../utils/json-schema.ts'

type ChatLimits = Readonly<{requestBytes: number; responseBytes: number; maxOutputTokens: number; contextTokens?: number; structuredOutput: boolean}>

// DeepSeek's chat template writes tool calls as DSML markup. A supplier that
// cannot parse a call returns the markup as assistant text and finishes with
// "stop", which would otherwise end the routine with the markup as its answer.
const textCallMarker = /<｜DSML｜\s*(?:function_calls|calls|invoke)\b/
const textCall = /<｜DSML｜\s*invoke name="([^"]*)">([\s\S]*?)<\/｜DSML｜\s*invoke>/g
const textCallParameter = /<｜DSML｜\s*parameter name="([^"]*)" string="(true|false)">([\s\S]*?)<\/｜DSML｜\s*parameter>/g

// Restore the native message shape. Arguments stay as the model wrote them,
// including repeated members, so the proposal reader reports them for correction.
export function restoreTextCalls(message: Value, turn: number): Value {
  if (!isObject(message) || typeof message.content !== 'string' || message.tool_calls !== undefined) return message
  const start = message.content.search(textCallMarker)
  if (start < 0) return message
  const tool_calls = Array.from(message.content.slice(start).matchAll(textCall), ([, name, body], index) => ({
    id: `call_t${turn}_${index}`, type: 'function', function: {name: name!, arguments: '{' + Array.from(body!.matchAll(textCallParameter),
      ([, member, text, value]) => JSON.stringify(member) + ':' + (text === 'true' ? JSON.stringify(value) : value!.trim())).join(',') + '}'},
  }))
  if (!tool_calls.length) throw new GenerationResponseError('incomplete_tool_call')
  return {...message, content: message.content.slice(0, start).trim(), tool_calls}
}

// One provider exchange. Its request and retained answer share the same tool
// names, output schema and prefix, whether the operator or Cloud funds it.
export class Chat {
  readonly request: Readonly<Record<string, Value>>
  readonly #functions: ModelFunctions
  readonly #binding: string
  readonly #limits: ChatLimits
  readonly #output: Contract
  readonly #structured: boolean
  readonly #initialPrefix: string
  readonly #turn: number

  constructor(input: GenerationInput, binding: string, limits: ChatLimits, content: Value, media: ReadonlyMap<ToolResult, Value> = new Map()) {
    this.#functions = new ModelFunctions(input.tools)
    this.#binding = binding
    this.#turn = input.turns.length
    this.#limits = limits
    this.#output = new Contract({output: input.output}, limits.responseBytes)
    this.#structured = structuredOutput(input.output)
    const schema = this.#structured ? envelopeSchema(input.output, 'result') : undefined
    // Tools and a strict response format can exclude each other's routes.
    // Keep the final schema in the same instructions throughout a tool exchange.
    const nativeSchema = limits.structuredOutput && input.tools.length === 0
    const instructions = schema && !nativeSchema
      ? input.instructions + '\n\nReturn the final answer as JSON matching this schema:\n' + JSON.stringify(schema)
      : input.instructions
    const {messages, prefix} = this.#messages(input, instructions, content, media)
    this.#initialPrefix = prefix
    this.request = {
      messages,
      max_tokens: input.config.max_output_tokens ?? limits.maxOutputTokens,
      ...(input.config.temperature === undefined ? {} : {temperature: input.config.temperature}),
      ...(input.config.top_p === undefined ? {} : {top_p: input.config.top_p}),
      ...(input.config.effort === undefined ? {} : {reasoning: {effort: input.config.effort}}),
      ...(schema && nativeSchema ? {response_format: {type: 'json_schema', json_schema: {name: 'result', schema, strict: true}}} : {}),
      ...(input.tools.length && finalAnswerOnly(input) ? {tool_choice: 'none'} : {}),
      ...(input.tools.length ? {tools: Array.from(this.#functions.declarations, ([name, tool]) => ({type: 'function', function: {
        name, description: tool.description, strict: false, parameters: tool.parameters,
      }}))} : {}),
    }
  }

  result(message: Value, usage: TokenUsage | null): GenerationResult {
    if (this.request.tools) message = restoreTextCalls(message, this.#turn)
    return {...this.#project(message), ...inputCapacity(this.#limits.contextTokens, Number(this.request.max_tokens)), usage, state: {binding: this.#binding, prefix: this.#initialPrefix, message}}
  }

  #messages(input: GenerationInput, instructions: string, content: Value, media: ReadonlyMap<ToolResult, Value>) {
    const portable = validateTurns(input)
    const messages = new GenerationPrefix(input, this.#functions, this.#limits.requestBytes)
    messages.push({role: 'system', content: instructions}, {role: 'user', content})
    const evidence = epochEvidence(input.epoch)
    if (evidence) messages.push({role: 'user', content: JSON.stringify(evidence)})
    const attach = (results: readonly ToolResult[]) => {
      for (const result of results) if (media.has(result)) messages.push({role: 'user', content: media.get(result)!})
    }
    const notify = (observation: TurnObservation) => {
      const notice = turnNotice(observation)
      if (notice) messages.push({role: 'user', content: notice})
      attach(observation.notifications)
    }
    for (const [turnIndex, turn] of input.turns.entries()) {
      notify(turn)
      if (turnIndex < portable) {
        const {text, wireCalls} = this.#functions.portable(turn.response, turnIndex)
        if (wireCalls) {
          messages.push({
            role: 'assistant',
            content: text || (wireCalls.length ? null : ''),
            ...(wireCalls.length && {tool_calls: wireCalls.map(call => ({
              id: call.id, type: 'function',
              function: {name: call.name, arguments: JSON.stringify(call.arguments)},
            }))}),
          })
          for (const [index, result] of turn.results.entries()) {
            messages.push({role: 'tool', tool_call_id: wireCalls[index]!.id,
              content: JSON.stringify(toolResponse(result))})
          }
          attach(turn.results)
        } else {
          messages.push({role: 'assistant', content: text})
          if (turn.results.length) {
            messages.push({role: 'user', content: JSON.stringify({toolResults: turn.results.map(toolResponse)})})
            attach(turn.results)
          }
        }
        continue
      }
      const stateMessage = messages.verify(turn.response.state, this.#binding, 'message')
      const projected = this.#project(stateMessage)
      if (!sameValue(projected, {content: turn.response.content, calls: turn.response.calls})) throw new Error('Incoherent tool exchange')
      messages.push(stateMessage)
      for (const [index, result] of turn.results.entries()) {
        messages.push({role: 'tool', tool_call_id: projected.calls[index]!.id,
          content: JSON.stringify(toolResponse(result))})
      }
      attach(turn.results)
    }
    notify(input)
    return messages.finish()
  }

  #project(message: Value): Pick<GenerationResult, 'content' | 'calls'> {
    if (!isObject(message) || message.role !== 'assistant' || message.refusal
      || typeof message.content !== 'string' && !(message.content === null && Array.isArray(message.tool_calls) && message.tool_calls.length)
      || message.tool_calls !== undefined && !Array.isArray(message.tool_calls)) throw new GenerationResponseError('invalid_assistant_message')
    const calls: ToolCall[] = (message.tool_calls ?? []).map((item: unknown) => {
      if (!isObject(item) || item.type !== 'function' || typeof item.id !== 'string' || !item.id || !isObject(item.function)
        || typeof item.function.arguments !== 'string') throw new GenerationResponseError('incomplete_tool_call')
      const args = item.function.arguments
      return this.#functions.proposal(item.id, item.function.name, () => readJsonText(args), this.#limits.responseBytes)
    })
    if (new Set(calls.map(call => call.id)).size !== calls.length) throw new GenerationResponseError('duplicate_tool_id')
    // A tool-only buffered reply can carry null text. Preserve the original
    // message in provider state and expose the same empty text as a stream.
    const text = message.content ?? ''
    const content = calls.length ? text : generationOutput(text, this.#structured ? 'envelope' : 'text', this.#output, this.#limits.responseBytes)
    return {content, calls}
  }
}
