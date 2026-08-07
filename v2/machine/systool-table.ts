import type { SystoolContract } from '../aci/contract.ts'
import type { Block, BlockId, HeadName, ProcessId, Provenance, ToolName } from '../core/block.ts'
import type { Bytes, JsonObject, JsonValue } from '../core/codec.ts'
import type { HeadChange, HeadState } from '../core/head.ts'
import type { ToolTargets } from '../core/message.ts'

export type AdmissionContext = Readonly<{
  input: JsonValue
  assistant?: BlockId
  resolve(value: unknown): Promise<BlockId>
  head(name: HeadName): Promise<HeadState | undefined>
  active(process: ProcessId): boolean
}>

export type SystoolContext = Readonly<{
  call: Block
  head: HeadState
  input: JsonValue
  targets: ToolTargets
  provenance: Provenance
  block(id: BlockId): Promise<Block>
  headState(name: HeadName): Promise<HeadState | undefined>
  materialize(id: BlockId): Promise<Bytes>
  program(id: BlockId): Promise<Bytes>
  exec(program: Bytes, args: readonly string[]): Promise<ProcessId>
  stdin(process: ProcessId, bytes: Bytes): Promise<number>
  stop(process: ProcessId): Promise<void>
}>

export type SystoolEffect = Readonly<{
  result: JsonObject
  blocks?: readonly Block[]
  attachments?: readonly BlockId[]
  headChanges?: readonly HeadChange[]
  applyRef?: boolean
  closeSource?: boolean
}>

export type SystoolEntry = Readonly<{
  requires?: 'computer'
  contract: SystoolContract
  admit(context: AdmissionContext): Promise<ToolTargets>
  handle(context: SystoolContext): Promise<SystoolEffect>
}>

export class SystoolTable {
  private readonly entries: ReadonlyMap<ToolName, SystoolEntry>

  constructor(entries: readonly SystoolEntry[]) {
    const table = new Map<ToolName, SystoolEntry>()
    for (const entry of entries) {
      if (table.has(entry.contract.name)) throw new Error(`duplicate systool: ${entry.contract.name}`)
      table.set(entry.contract.name, entry)
    }
    this.entries = table
  }

  get(name: ToolName): SystoolEntry | undefined {
    return this.entries.get(name)
  }

  contracts(granted?: ReadonlySet<ToolName>): readonly SystoolContract[] {
    return Object.freeze([...this.entries.values()]
      .filter((entry) => granted === undefined || granted.has(entry.contract.name))
      .map((entry) => entry.contract))
  }
}
