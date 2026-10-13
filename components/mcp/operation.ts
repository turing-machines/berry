import {randomUUID} from 'node:crypto'
import {address, encode, type Json} from '../../machine/memory/value.ts'
import type {Tool, ToolResult} from '../../machine/control/tool.ts'
import type {BindingContext} from '../contracts.ts'
import type {Task} from '@modelcontextprotocol/sdk/types.js'

type Original = {input: string; claim: string; phase: 'dispatched' | 'complete'; result?: string; task?: string}
export type MCPContinuation = Readonly<{task?: Task; accept(task: Task): Promise<void>}>

// This is the MCP effect boundary in existing scoped State, not a retry loop.
// Control owns attempts. Content retains potentially large original replies.
export async function mcpOperation(access: Pick<BindingContext, 'state' | 'content'>, version: string, input: Json, call: Parameters<Tool['execute']>[1],
  readOnly: boolean, run: (dispatch: () => Promise<void>, continuation: MCPContinuation) => Promise<ToolResult>): Promise<ToolResult | undefined> {
  const {state, content} = access
  if (!content.retain) throw new Error('Recoverable MCP requires scoped Content retention')
  // Recovery and bounded transport attempts refer to one logical operation.
  // A retained external task receipt must never become a fresh submission.
  const key = address({version, operation: call.id}), digest = address(input)
  let held = await state.get('mcp-operations', key)
  const original = held.value as Original | null
  if (original && original.input !== digest) throw new Error('MCP operation does not match its retained input')
  if (original?.phase === 'complete') return JSON.parse(await content.value(original.result!) as string) as ToolResult
  if (original?.phase === 'dispatched' && !original.task && !readOnly) return undefined
  const save = async (value: Original) => {
    try {held = await state.set('mcp-operations', key, held.version, value, call.signal)}
    catch (error) {
      const observed = await state.get('mcp-operations', key)
      // The nonce distinguishes our lost acknowledgement from another winner.
      if (address(observed.value) !== address(value)) throw error
      held = observed
    }
  }
  const claim = original?.task ? original.claim : randomUUID()
  let task = original?.task ? JSON.parse(original.task) as Task : undefined
  const result = await run(async () => {
    call.signal.throwIfAborted()
    await save({input: digest, claim, phase: 'dispatched'})
    call.signal.throwIfAborted()
  }, {...(task ? {task} : {}), accept: async receipt => {
    if (task && address(task) !== address(receipt)) throw new Error('MCP task receipt cannot be replaced')
    await save({input: digest, claim, phase: 'dispatched', task: encode(receipt)})
    task = receipt
  }})
  // A retry is an observation of this attempt, not the operation's result.
  // Control records and bounds it; the original task remains recoverable.
  if (result.retry) return result
  // Foreign protocol objects may contain literal $ref fields. They are not
  // authority to create edges in the machine's retained content graph.
  const retained = await content.retain(encode(result as unknown as Json))
  await save({input: digest, claim, phase: 'complete', result: retained, ...(task ? {task: encode(task)} : {})})
  return result
}
