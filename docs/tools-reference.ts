import {isObject} from '../utils/object.ts'
import {nativeOperations} from '../runtime/native-operations.ts'
import {nameSchema} from '../runtime/history/name.ts'
import type {Operation, Schema} from '../runtime/linking/contract.ts'

// The reference groups tools by task. The runtime owns every name, argument and description.
const sections = [
  ['session', 'Sessions', 'If you pass `worker` as the binding to `session_start`, use `{"bindings":["worker"]}` with `session_list` to find its runs. The `since` filter selects sessions created at or after a Unix timestamp in milliseconds, including when `sort` is `"updated"`. To change the model for an authorized run, use `session_configure` with `sessionId` and at least one of `model` or `config`. Omit `slot` for the primary slot. [Model overrides](/models#three-level-model-resolution)'],
  ['thread', 'Threads', 'Start a child thread when work belongs to the same session. Interrupt its current call to stop one piece of work, or close the thread to end all of its work.'],
  ['call', 'Routine calls', 'Start a child in the current thread with [`ctx.call(name, input)`](/calls#start-two-calls-and-collect-their-results) in JavaScript. In Markdown, list the target itself under `tools`. Use `thread_spawn` for a separate thread. For both call and thread reads, `status` returns immediately, `output` receives the next message, and `wait` waits for completion.'],
  ['io', 'Input and output', 'Use the current routine’s ports to exchange messages while it is running.'],
  ['timer', 'Time', 'Use `timer_delay` to wait for an interval in milliseconds. In code use `await ctx.timer.delay(ms)` or `ctx.delay(ms)` in Python. [Resuming a wait](/recovery#choose-how-a-routine-waits)'],
  ['state', 'Session state', `A missing key reads as version 0 with value \`null\`. Pass the version you read to \`state_write\` to receive the new version. A stale version fails the write. To handle contention in one call, pass \`expectedVersion\` to \`state_cas\`. It returns \`committed\` and the current \`entry\`. If \`committed\` is false, recompute the change against that entry. Keys must be nonempty Unicode strings of at most ${nameSchema.maxLength} UTF-8 bytes without NUL.`],
  ['content', 'Retained values', 'Use `content_retain` to capture an immutable JSON value. Pass the returned reference in a child’s input to delegate access. The child supplies that reference as `operand` to `content_read`.'],
  ['history', 'History', 'Pass session IDs from `session_list` to `history_search_entries`. The search provider ranks matches. Berry checks each excerpt against the readable entry at its original position. To open one match, call `history_read_entries` with its `session` as `sessionId`, its `position` as `from` and `limit: 1`.'
    + '\n\nCheck `coverage` even when `matches` is empty. For each session, `revision` is the captured history revision. The provider guarantees coverage through `indexedThrough`. If it falls below `revision`, the search may miss later entries. A null value means the provider could establish no coverage for that session.'],
  ['context', 'Call context', 'Use `context_list` with `{"binding":"summarize"}` to find finished direct calls to `summarize`. An item with `partial: true` shows only the beginning of the call input in `arguments`. Pass the item’s `call` to `context_read` to read the call result. Reading a parent’s context requires explicit delegation.'
    + '\n\nA large tool result can reach the model with `partial: true` alongside `status`. Its `value.bytes` gives the full size in UTF-8 bytes. To recover it, start with `value.preview`. With `context_read` granted, pass `value.call` as `call` and `value.next` as `offset`. Append each page’s `text` and continue with its `next` offset until it is `null`. These pages include any text shown in the optional `tail`. For a structured result, parse the joined text as JSON.'],
  ['operation', 'Tool discovery', 'To inspect one granted tool, call `operation_list` with `{"bindings":["state_read"]}`. Each returned entry includes its input and output schemas.'],
] as const

function typeOf(schema: Readonly<Record<string, unknown>>): string {
  if (Object.hasOwn(schema, 'const')) return JSON.stringify(schema.const)
  if (Array.isArray(schema.enum)) return schema.enum.map(value => JSON.stringify(value)).join(' or ')
  const alternatives = schema.oneOf ?? schema.anyOf
  if (Array.isArray(alternatives)) return alternatives.map(typeOf).join(' or ')
  if (Array.isArray(schema.type)) return schema.type.join(' or ')
  if (schema.type === 'array' && schema.items) return 'array of ' + typeOf(schema.items as Schema)
  if (schema.type === 'integer' || schema.type === 'number') {
    const bounds = [schema.minimum !== undefined && '≥ ' + schema.minimum,
      schema.maximum !== undefined && schema.maximum !== Number.MAX_SAFE_INTEGER && '≤ ' + schema.maximum].filter(Boolean)
    return [schema.type, ...bounds].join(' ')
  }
  if (Array.isArray(schema.allOf) && schema.allOf.every(part => part.type === 'object')) return 'object'
  return String(schema.type ?? 'JSON')
}

function parameters(schema: Readonly<Record<string, unknown>>): string {
  if (Array.isArray(schema.oneOf)) {
    const {oneOf, ...shared} = schema
    return oneOf.map(branch => {
      if (!isObject(branch)) return typeOf(schema)
      return parameters({...shared, ...branch, properties: {...isObject(shared.properties) && shared.properties,
        ...isObject(branch.properties) && branch.properties}, required: [...Array.isArray(shared.required) ? shared.required : [],
        ...Array.isArray(branch.required) ? branch.required : []]})
    }).join(' **or** ')
  }
  if (!isObject(schema.properties) && schema.type !== undefined && schema.type !== 'object')
    return '`' + typeOf(schema).replaceAll('|', '\\|') + '`'
  const required = Array.isArray(schema.required) ? schema.required : []
  const fields = Object.entries((schema.properties ?? {}) as Record<string, Schema>)
  fields.sort(([a], [b]) => Number(required.includes(b)) - Number(required.includes(a)))
  const operands = fields.map(([name, field]) => `\`${name}${required.includes(name) ? '' : '?'}: ${typeOf(field).replaceAll('|', '\\|')}\``).join(', ') || '`{}`'
  if (Array.isArray(schema.anyOf) && schema.anyOf.every(branch => Array.isArray(branch?.required) && branch.required.length)) {
    const choices = schema.anyOf.map(branch => branch.required.map((name: string) => '`' + name + '`').join(' + '))
    return operands + '. Supply at least one of ' + choices.join(' or ') + '.'
  }
  return operands
}

function resultFields(schema: Readonly<Record<string, unknown>>): string {
  const variants = schema.oneOf ?? schema.anyOf
  if (Array.isArray(variants)) return [...new Set(variants.map(part => isObject(part) ? resultFields(part) : 'JSON'))].join(' or ')
  if (isObject(schema.properties)) {
    const required = Array.isArray(schema.required) ? schema.required : []
    return Object.keys(schema.properties).map(key => '`' + key + (required.includes(key) ? '' : '?') + '`').join(', ') || 'object'
  }
  return typeOf(schema)
}

export function toolsTable(tools: readonly (Pick<Operation, 'id' | 'input' | 'description'> & {output?: Schema})[]) {
  return ['| Tool | Arguments | Result | What it does |', '| --- | --- | --- | --- |', ...tools.map(({id, input, output, description}) => {
    const text = description.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
      .replaceAll('{', '&#123;').replaceAll('}', '&#125;').replaceAll('|', '\\|').replaceAll(/\s+/g, ' ')
    return `| \`${id}\` | ${parameters(input)} | ${output ? resultFields(output) : 'MCP content'} | ${text} |`
  })].join('\n')
}

export function toolsReference(): string {
  const tools = Map.groupBy(nativeOperations.values(), tool => tool.id.split('_')[0]!)
  const body = [
    'This reference lists the native operations in this build. A session’s grants and a routine’s imports determine which ones it can call. [Runtime primitives](/overview#runtime-primitives)\n\nDeclare native operations in the routine’s Markdown frontmatter.',
    '```yaml\ntools:\n  - state_read\n  - state_write\n```',
    'Use the same ID in frontmatter, in `ctx.call()` and in `operation_list`. The model receives that ID and the runtime checks the caller’s permissions on each call. For workspace files, processes and network access, see [External Tools](/external-tools). [Connecting tools to a routine](/routines#let-the-routine-choose-when-to-call) · [Frozen runtime contract](/sessions#frozen-runtime-contract).',
    'A question mark marks an optional field. The Result column describes the value of a completed call. For example, call `state_read` with `{"key":"draft"}` and pass the returned version when writing that key. [Using a call outcome in code](/routines#let-the-routine-choose-when-to-call).',
  ]
  for (const [namespace, title, introduction] of sections) {
    const group = tools.get(namespace)
    if (!group) throw new Error('Empty Runtime Tools section: ' + namespace)
    body.push('## ' + title, introduction, toolsTable(group))
    tools.delete(namespace)
  }
  if (tools.size) throw new Error('Missing Runtime Tools section for ' + [...tools.keys()].join(', '))
  return body.join('\n\n')
}
