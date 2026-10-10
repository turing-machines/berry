import {randomUUID} from 'node:crypto'
import {address, type Json} from '../../machine/memory/value.ts'
import type {Tool, ToolResult} from '../../machine/control/tool.ts'
import type {BindingContext} from '../contracts.ts'

export type MCPRecovery = Readonly<{
  access: Pick<BindingContext, 'state' | 'content'>
  // Trusted supplying implementation, never remote annotations or agent input.
  readOnly?: Readonly<Record<string, readonly string[]>>
}>

type Original = {input: string; claim: string; phase: 'dispatched' | 'complete'; result?: string}

// This is the MCP effect boundary in existing scoped State, not a retry loop.
// Control owns attempts. Content retains potentially large original replies.
export async function mcpOperation(recovery: MCPRecovery, version: string, input: Json, call: Parameters<Tool['execute']>[1],
  readOnly: boolean, run: (dispatch: () => Promise<void>) => Promise<ToolResult>): Promise<ToolResult | undefined> {
  const {state, content} = recovery.access
  if (!content.retain) throw new Error('Recoverable MCP requires scoped Content retention')
  const key = address({version, operation: call.attempt?.id ?? call.id}), digest = address(input)
  let held = await state.get('mcp-operations', key)
  const original = held.value as Original | null
  if (original && original.input !== digest) throw new Error('MCP operation does not match its retained input')
  if (original?.phase === 'complete') return await content.value(original.result!) as unknown as ToolResult
  if (original?.phase === 'dispatched' && !readOnly) return undefined
  const save = async (value: Original) => {
    try {held = await state.set('mcp-operations', key, held.version, value, call.signal)}
    catch (error) {
      const observed = await state.get('mcp-operations', key)
      // The nonce distinguishes our lost acknowledgement from another winner.
      if (address(observed.value) !== address(value)) throw error
      held = observed
    }
  }
  const claim = randomUUID()
  const result = await run(async () => {
    call.signal.throwIfAborted()
    await save({input: digest, claim, phase: 'dispatched'})
    call.signal.throwIfAborted()
  })
  const retained = await content.retain(result as unknown as Json)
  await save({input: digest, claim, phase: 'complete', result: retained})
  return result
}
