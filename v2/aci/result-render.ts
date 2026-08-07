import { MESSAGE, type Block, type BlockId } from '../core/block.ts'
import { isRecord, type JsonObject, type JsonValue } from '../core/codec.ts'
import { decodeMessage, type ToolResult } from '../core/message.ts'
import { projectExecution } from './program.ts'

export type ResultInput = Readonly<{
  read(id: BlockId): Block | undefined
}>

export function renderResult(result: ToolResult, input?: ResultInput): JsonValue {
  const call = input === undefined ? undefined : input.read(result.call)
  const message = call?.type === MESSAGE ? decodeMessage(call.payload) : undefined
  const tool = message?.role === 'tool_call' ? message.tool : undefined
  if (result.status !== 'ok') return {
    call: result.call,
    status: result.status,
    ...(tool === undefined ? {} : { tool }),
    fault: result.fault,
    ...(result.parts === undefined ? {} : { parts: result.parts }),
  }
  const { role: _role, call: _call, status: _status, ...postcondition } = result
  const target = message?.role === 'tool_call' && input !== undefined
    ? projectPostcondition(message, postcondition, input)
    : undefined
  const addresses = projectAddresses(postcondition)
  const projection = target === undefined && addresses === undefined
    ? undefined
    : {
        ...(target === undefined ? {} : target),
        ...(addresses === undefined ? {} : addresses),
      }
  return {
    call: result.call,
    status: 'ok',
    ...postcondition,
    ...(projection === undefined ? {} : { projection }),
  }
}

function projectAddresses(postcondition: Readonly<Record<string, JsonValue>>): JsonObject | undefined {
  if (!Array.isArray(postcondition.parts)) return undefined
  const addresses = postcondition.parts.flatMap((part) => isRecord(part) && part.kind === 'block'
    && typeof part.block === 'string'
    ? [{ block: part.block }]
    : [])
  if (addresses.length === 0) return undefined
  return {
    addresses,
    instruction: 'To pass one returned block to a BlockAddress field, copy one address object exactly, including its block value.',
  }
}

function projectPostcondition(
  call: Extract<ReturnType<typeof decodeMessage>, { role: 'tool_call' }>,
  postcondition: Readonly<Record<string, JsonValue>>,
  input: ResultInput,
): JsonObject | undefined {
  if (call.targets === null) return undefined
  if (call.tool === 'sys_ref' && isRecord(postcondition.ref) && postcondition.ref.block === null) {
    return {
      ref: 'cleared',
      instruction: 'This Ref now resolves to no block. Emit content and set it again before using the name as an address.',
    }
  }
  const target = call.targets.at
  if (target === undefined) return undefined
  const block = input.read(target)
  if (block === undefined) return undefined
  const execution = projectExecution(block)
  const observed = {
    block: target,
    type: block.type,
    execution: execution.kind,
  }
  if (call.tool === 'sys_ref') {
    return {
      ...observed,
      ...(execution.kind === 'computer'
        ? { meaning: 'The Ref points to a Computer program.' }
        : execution.kind === 'llm'
          ? { meaning: 'The Ref points to LLM prose, not a Computer program.' }
          : { warning: 'The Ref target is not directly executable.' }),
    }
  }
  if (call.tool !== 'sys_bind' || !isRecord(call.input) || typeof call.input.key !== 'string' || !call.input.key.startsWith('tools/')) {
    return observed
  }
  const name = call.input.key.slice('tools/'.length)
  return {
    ...observed,
    tool: name,
    available: 'next_step',
    ...(execution.kind === 'computer'
      ? { instruction: `The target observed at binding admission was a Computer program. Call ${name} directly to verify the effective binding; running source through bash or sys_exec does not verify it.` }
      : execution.kind === 'llm'
        ? { warning: 'The target observed at binding admission was LLM prose, not a shebang program. That target would not execute in Computer.' }
        : { warning: 'The target observed at binding admission was not executable by either LLM or Computer.' }),
  }
}
