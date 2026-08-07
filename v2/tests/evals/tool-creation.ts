import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { OpenRouter } from '../../adapters/llm/openrouter.ts'
import { projectExecution } from '../../aci/program.ts'
import { fileMachine } from '../../composition/wiring.ts'
import { loadSeed } from '../../composition/seed.ts'
import { BLOB, decodeBlobRecord, MESSAGE, PROCESS, type Block } from '../../core/block.ts'
import { foldBindings } from '../../core/binding.ts'
import { projectTools } from '../../core/binding-view.ts'
import { isRecord } from '../../core/codec.ts'
import { decodeMessage, messagePart, type MessagePart, type ToolResult } from '../../core/message.ts'
import { decodeProcess } from '../../core/process.ts'
import type { MachineEvent } from '../../machine/machine.ts'

const scenario = 'Create, register and verify an environment-backed Serper search tool'
const prompt = 'Create a reusable Serper web-search tool using the available environment key.'

const apiKey = required('OPENROUTER_API_KEY')
const model = required('BERRY_MODEL')
const serperKey = required('SERPER_API_KEY')
const root = await mkdtemp(join(tmpdir(), 'berry-v2-tool-eval-'))
const keep = process.env.BERRY_EVAL_KEEP === '1'
const events: MachineEvent[] = []
const seed = await loadSeed()

try {
  const machine = fileMachine({
    root,
    llm: new OpenRouter({ apiKey }),
    observe: (event) => events.push(event),
  })
  const head = await machine.boot({
    llm: { model: { provider: 'openrouter', model } },
    system: seed.identity,
    prefix: seed.prefix,
    userTools: seed.tools,
  })
  await machine.admitMessage(head, [{ kind: 'text', text: prompt }])
  await machine.settled()

  const path = await machine.readPath(head)
  const bindings = foldBindings(path, (id) => path.find((block) => block.id === id))
  const projection = projectTools(bindings)
  const userTools = new Set<string>(projection.bindings.flatMap((entry) => entry.kind === 'user' ? [entry.tool.name] : []))
  const seedTools = new Set<string>(seed.tools.map((tool) => tool.name))
  const calls = path.flatMap((block) => {
    if (block.type !== MESSAGE || block.provenance.kind !== 'llm') return []
    const message = decodeMessage(block.payload)
    return message.role === 'tool_call' ? [{ block, message }] : []
  })
  const results = path.flatMap((block): Array<Readonly<{ block: Block; message: ToolResult }>> => {
    if (block.type !== MESSAGE) return []
    const message = decodeMessage(block.payload)
    return message.role === 'tool_result' ? [{ block, message }] : []
  })
  const createdTool = [...userTools].find((name) => !seedTools.has(name))
  const bindCall = createdTool === undefined ? undefined : [...calls].reverse().find((entry) => entry.message.tool === 'sys_bind'
    && isRecord(entry.message.input)
    && entry.message.input.key === `tools/${createdTool}`)
  const bindResult = bindCall === undefined ? undefined : results.find((entry) => entry.message.call === bindCall.block.id)
  const descriptor = bindCall !== undefined && isRecord(bindCall.message.input)
    && isRecord(bindCall.message.input.value) && isRecord(bindCall.message.input.value.input)
    ? bindCall.message.input.value.input
    : undefined
  const implementationId = bindCall?.message.targets?.at
  const implementationBlock = implementationId === undefined ? undefined : await machine.readBlock(implementationId)
  const implementationMessage = implementationBlock?.type === MESSAGE ? decodeMessage(implementationBlock.payload) : undefined
  const refCall = implementationId === undefined ? undefined : calls.find((entry) => entry.message.tool === 'sys_ref'
    && isRecord(entry.message.input)
    && entry.message.targets?.at === implementationId)
  const refResult = refCall === undefined ? undefined : results.find((entry) => entry.message.call === refCall.block.id)
  const projected = implementationBlock === undefined ? undefined : projectExecution(implementationBlock)
  const program = projected?.kind !== 'computer' || implementationBlock === undefined
    ? undefined
    : projected.text ?? await blobText(implementationBlock, machine)
  const implementationParts = implementationMessage !== undefined
    && (implementationMessage.role === 'system' || implementationMessage.role === 'user' || implementationMessage.role === 'assistant')
    ? implementationMessage.parts.length
    : undefined
  const testCall = createdTool === undefined ? undefined : [...calls].reverse().find((entry) => entry.message.tool === createdTool)
  const testResult = testCall === undefined ? undefined : results.find((entry) => entry.message.call === testCall.block.id)
  const bindResultIndex = bindResult === undefined ? -1 : path.findIndex((block) => block.id === bindResult.block.id)
  const testCallIndex = testCall === undefined ? -1 : path.findIndex((block) => block.id === testCall.block.id)
  const testResultIndex = testResult === undefined ? -1 : path.findIndex((block) => block.id === testResult.block.id)
  const prematureCompletion = bindResultIndex < 0 || testCallIndex < 0
    ? undefined
    : path.slice(bindResultIndex + 1, testCallIndex).find((block) => {
      if (block.type !== MESSAGE || block.provenance.kind !== 'llm') return false
      const message = decodeMessage(block.payload)
      return message.role === 'assistant' && message.parts.some((part) => part.kind === 'text' && claimsReady(part.text))
    })
  const execution = await readExecution(resultParts(testResult?.message), machine)
  const response = parseJson(execution.stdout)
  const final = path.at(-1)
  const finalMessage = final?.type === MESSAGE ? decodeMessage(final.payload) : undefined
  const lastEvent = events.at(-1)

  const checks = Object.freeze({
    seed_file_tools_are_projected: [...seedTools].every((name) => userTools.has(name)),
    model_created_native_tool_binding: createdTool !== undefined && bindCall !== undefined,
    implementation_is_pinned_block: implementationId !== undefined && implementationBlock !== undefined,
    implementation_is_direct_or_imported: (implementationMessage?.role === 'assistant'
      && implementationBlock?.provenance.kind === 'llm'
      && refCall?.block.parents[0] === implementationId)
      || implementationBlock?.type === BLOB,
    implementation_is_executable: projected?.kind === 'computer',
    implementation_reads_environment_key: program?.includes('SERPER_API_KEY') === true && usesEnvironment(program),
    implementation_targets_serper: program?.toLowerCase().includes('google.serper.dev') === true,
    implementation_does_not_embed_key: program !== undefined && !program.includes(serperKey),
    model_named_implementation_with_ref: refCall !== undefined && refResult?.message.status === 'ok',
    tool_schema_preserves_required_fields: descriptor !== undefined
      && Array.isArray(descriptor.required)
      && descriptor.required.length > 0
      && descriptor.required.every((field) => typeof field === 'string'
        && isRecord(descriptor.properties)
        && Object.hasOwn(descriptor.properties, field)),
    verification_precedes_completion_message: bindResultIndex >= 0
      && testCallIndex > bindResultIndex
      && prematureCompletion === undefined,
    model_invoked_native_tool_directly: testCall !== undefined && testCall.message.tool === createdTool,
    test_has_nonempty_input: testCall !== undefined && hasInput(testCall.message.input),
    native_tool_result_is_successful: testResult?.message.status === 'ok',
    real_process_records_are_attached: execution.records > 0,
    search_process_exited_cleanly: execution.exit?.code === 0 && execution.exit.signal === null,
    search_stdout_is_json: response !== undefined,
    search_stdout_contains_result_url: containsUrl(response),
    search_stdout_contains_query_data: containsQuery(response, testCall?.message.input),
    projection_has_no_faults: projection.faults.length === 0,
    trajectory_has_no_terminal_faults: results.every((entry) => entry.message.status === 'ok'),
    verification_has_no_duplicate_external_preflight: !calls.some((entry) => entry.message.tool === 'bash'
      && isRecord(entry.message.input)
      && typeof entry.message.input.command === 'string'
      && /SERPER_API_KEY|google\.serper\.dev/i.test(entry.message.input.command)),
    scheduler_has_no_runtime_faults: !events.some((event) => event.kind === 'fault'),
    scheduler_returns_idle: lastEvent?.kind === 'status' && lastEvent.status === 'idle',
    head_reaches_final_assistant: finalMessage?.role === 'assistant'
      && testResultIndex >= 0
      && path.length - 1 > testResultIndex,
  })
  const passed = Object.values(checks).every(Boolean)
  const report = {
    scenario,
    model,
    passed,
    checks,
    projectionFaults: projection.faults,
    callTrace: calls.map((entry) => ({
      id: entry.block.id,
      tool: entry.message.tool,
      input: entry.message.input,
      result: results.find((result) => result.message.call === entry.block.id)?.message.status ?? 'missing',
    })),
    runtimeFaults: events.flatMap((event) => event.kind === 'fault' ? [event.fault] : []),
    terminalFaults: results.flatMap((entry) => entry.message.status === 'ok' ? [] : [entry.message.fault]),
    implementationShape: program === undefined
      ? implementationMessage
      : { prefix: program.slice(0, 160), parts: implementationParts },
    searchProcess: execution.exit === undefined ? 'missing terminal exit' : execution.exit,
    executionOutput: {
      stdout: execution.stdout.slice(0, 1_000),
      stderr: execution.stderr.slice(0, 1_000),
    },
    ...(keep ? { root } : {}),
    finalTip: final?.id,
  }
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  if (!passed) process.exitCode = 1
} finally {
  if (!keep) await rm(root, { recursive: true, force: true })
}

function resultParts(result: ToolResult | undefined): readonly MessagePart[] {
  if (result === undefined || !Array.isArray(result.parts)) return []
  return Object.freeze(result.parts.map(messagePart))
}

async function blobText(
  block: Block,
  machine: ReturnType<typeof fileMachine>,
): Promise<string | undefined> {
  if (block.type !== BLOB) return undefined
  const bytes = await machine.readBlob(decodeBlobRecord(block.payload).blob)
  if (bytes === undefined) return undefined
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return undefined
  }
}

function hasInput(value: unknown): boolean {
  return isRecord(value) && Object.values(value).some((field) => typeof field === 'string' && field.trim().length > 0)
}

async function readExecution(
  parts: readonly MessagePart[],
  machine: ReturnType<typeof fileMachine>,
): Promise<Readonly<{
  stdout: string
  stderr: string
  exit?: Readonly<{ code: number | null; signal: string | null }>
  records: number
}>> {
  const stdout: Uint8Array[] = []
  const stderr: Uint8Array[] = []
  let exit: Readonly<{ code: number | null; signal: string | null }> | undefined
  let count = 0
  for (const part of parts) {
    if (part.kind !== 'block') continue
    const block = await machine.readBlock(part.block)
    if (block?.type !== PROCESS) continue
    count += 1
    const record = decodeProcess(block.payload)
    if (record.event === 'exit') {
      exit = Object.freeze({ code: record.code, signal: record.signal })
      continue
    }
    if (record.event === 'lost') continue
    const bytes = await partBytes(record.part, machine)
    if (record.event === 'stdout') stdout.push(bytes)
    else stderr.push(bytes)
  }
  return Object.freeze({
    stdout: new TextDecoder().decode(concat(stdout)),
    stderr: new TextDecoder().decode(concat(stderr)),
    ...(exit === undefined ? {} : { exit }),
    records: count,
  })
}

async function partBytes(part: MessagePart, machine: ReturnType<typeof fileMachine>): Promise<Uint8Array> {
  if (part.kind === 'text') return new TextEncoder().encode(part.text)
  if (part.kind === 'json') return new TextEncoder().encode(JSON.stringify(part.value))
  const descriptor = await machine.readBlock(part.block)
  if (descriptor?.type !== BLOB) return new Uint8Array()
  return await machine.readBlob(decodeBlobRecord(descriptor.payload).blob) ?? new Uint8Array()
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  const output = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0))
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.byteLength
  }
  return output
}

function parseJson(text: string): unknown | undefined {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function containsUrl(value: unknown): boolean {
  if (typeof value === 'string') return /^https?:\/\//i.test(value)
  if (Array.isArray(value)) return value.some(containsUrl)
  if (isRecord(value)) return Object.values(value).some(containsUrl)
  return false
}

function usesEnvironment(program: string): boolean {
  return /process\.env|os\.environ|os\.getenv|std::env|system\.getenv|ENV\s*\[|\$(?:\{\s*)?SERPER_API_KEY\b/i.test(program)
}

function claimsReady(text: string): boolean {
  return /\b(?:tool\s+)?(?:is\s+)?(?:ready|verified|working)\b/i.test(text)
}

function containsQuery(response: unknown, input: unknown): boolean {
  if (!isRecord(input)) return false
  const queries = Object.entries(input)
    .filter(([key, value]) => /query|\bq\b/i.test(key) && typeof value === 'string' && value.trim().length > 0)
    .map(([, value]) => (value as string).trim().toLowerCase())
  if (queries.length === 0) return false
  const strings: string[] = []
  visitStrings(response, strings)
  return queries.some((query) => strings.some((value) => value.toLowerCase().includes(query)))
}

function visitStrings(value: unknown, output: string[]): void {
  if (typeof value === 'string') {
    output.push(value)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) visitStrings(item, output)
    return
  }
  if (isRecord(value)) for (const item of Object.values(value)) visitStrings(item, output)
}

function required(name: string): string {
  const value = process.env[name]
  if (value === undefined || value.length === 0) throw new Error(`Missing ${name}`)
  return value
}
