import type {Json} from '../../machine/memory/value.ts'
import type {Schema, ToolDefinition} from '../../machine/control/tool-definition.ts'
import type {GenerationResult} from '../../machine/models/generation.ts'
import {normalizeUsage} from '../../adapters/models/usage.ts'
import {toolSchema, toolCall, markupCall, outputText} from '../../adapters/models/format.ts'
import {modelJson} from '../../adapters/models/json-text.ts'
import type {Dialect, TextDecoder} from '../../adapters/models/dialect.ts'

/** One OpenRouter Chat completion as a machine generation. The user's own key
 * and Cloud deliver the same native body; both decode it here with the
 * connection's dialect. A malformed body throws and never becomes a result. */
export function completion(body: Record<string, Json>, request: Readonly<{tools: readonly ToolDefinition[]; output?: Schema}>,
  dialect: Dialect, decoder: TextDecoder, streamed: boolean) {
  if (!body || !Array.isArray(body.choices) || body.choices.length !== 1) throw new Error('Malformed model response')
  const choice = body.choices[0] as Record<string, Json>
  const message = choice?.message as Record<string, Json>
  if (!message || message.role !== 'assistant' || typeof choice.finish_reason !== 'string') throw new Error('Malformed model response')
  const rawText = message.content === null || message.content === undefined ? '' : message.content
  if (typeof rawText !== 'string') throw new Error('Unsupported model content')
  if (!streamed) { decoder.write(rawText); decoder.finish() }
  let text = decoder.value
  // Leaked markup is a proposal the route left unparsed: a refused call beside
  // any calls it did parse, never a representation failure to regenerate.
  const markup = message.refusal || choice.finish_reason === 'content_filter' ? undefined : decoder.markup
  const status: GenerationResult['status'] = message.refusal || choice.finish_reason === 'content_filter' ? 'refused' : markup ? 'tool_calls' : decoder.error ? 'incomplete'
    : choice.finish_reason === 'stop' ? 'completed' : choice.finish_reason === 'tool_calls' ? 'tool_calls' : 'incomplete'
  const calls: GenerationResult['calls'][number][] = []
  if (status === 'tool_calls') {
    if (!Array.isArray(message.tool_calls) && !markup) throw new Error('Malformed tool calls')
    if (markup) calls.push(markupCall(markup, request.tools))
    for (const value of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
      const native = value as Record<string, Json>
      const fn = native?.function as Record<string, Json>
      if (!native || native.type !== 'function' || typeof native.id !== 'string' || !fn || typeof fn.name !== 'string' || typeof fn.arguments !== 'string') {
        throw new Error('Malformed tool call')
      }
      calls.push(toolCall(native.id, fn.name, request.tools, () => {
        const tool = request.tools.find(tool => tool.name === fn.name)!
        return dialect.tool(toolSchema(tool), tool.input?.document !== undefined).decode(modelJson(fn.arguments as string))
      }))
    }
  } else if (status === 'completed' && Array.isArray(message.tool_calls) && message.tool_calls.length) {
    throw new Error('Inconsistent generation completion')
  }
  // Only a received, normally terminated response permits representation
  // feedback. An unknown finish reason remains incomplete without retry.
  let outputError = status === 'incomplete' && ['stop', 'tool_calls'].includes(choice.finish_reason)
    ? decoder.error : undefined
  const representation = markup ? undefined : decoder.error
  if (status === 'completed' && request.output) {
    try { text = outputText(text, request.output) }
    catch (error) { outputError = (error as Error).message }
  }
  return {status, text, calls, message, finishReason: choice.finish_reason, representation,
    ...(outputError ? {error: outputError} : {}),
    usage: normalizeUsage(body.usage ?? null, ['prompt_tokens', 'completion_tokens']),
    ...(status === 'incomplete' && choice.finish_reason === 'length' ? { incomplete_details: { reason: 'max_output_tokens' as const } } : {})}
}
