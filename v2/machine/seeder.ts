import { projectText } from '../aci/program.ts'
import {
  bindingKey,
  headName,
  MESSAGE,
  toolName,
  type Block,
  type BindingKey,
  type HeadName,
  type Provenance,
  type ToolName,
} from '../core/block.ts'
import { compareUtf8, equalJson, json, type JsonObject, type JsonValue } from '../core/codec.ts'
import { BerryError, invariant } from '../core/fault.ts'
import { createMessageBlock, decodeMessage, parseBindingRecord } from '../core/message.ts'
import { validateToolBinding, type LlmConfig } from '../core/binding-view.ts'
import { trajectory } from '../core/graph.ts'
import type { RecordStore } from '../ports/record-store.ts'
import { bindingPair } from './binding-pair.ts'
import { bindingFacts } from './history.ts'
import type { SystoolTable } from './systool-table.ts'

export type BootOptions = Readonly<{
  name?: HeadName
  system: string
  prefix?: readonly BootPrefix[]
  llm: LlmConfig
  tools?: readonly ToolName[]
  userTools?: readonly BootTool[]
}>

export type BootPrefix = Readonly<{
  key: BindingKey
  text: string
}>

export type BootTool = Readonly<{
  name: ToolName
  description: string
  input: JsonObject
  body: string
}>

type SeederOptions = Readonly<{
  records: RecordStore
  source: Provenance
  table: SystoolTable
  grants: ReadonlySet<ToolName>
}>

export class Seeder {
  private readonly records: RecordStore
  private readonly source: Provenance
  private readonly table: SystoolTable
  private readonly grants: ReadonlySet<ToolName>

  constructor(options: SeederOptions) {
    this.records = options.records
    this.source = options.source
    this.table = options.table
    this.grants = options.grants
  }

  async boot(options: BootOptions): Promise<HeadName> {
    const snapshot = await this.records.snapshot()
    for await (const _head of this.records.listHeads(snapshot)) throw new BerryError('store_already_booted')
    const name = options.name ?? headName('root')
    invariant(options.system.length > 0, 'empty_boot_identity')
    const system = createMessageBlock({
      role: 'system',
      parts: [{ kind: 'text', text: options.system }],
    }, this.source)
    const blocks: Block[] = [system]
    let tip = system.id

    const appendBinding = (input: JsonObject): void => {
      const pair = bindingPair(input, this.source, tip)
      blocks.push(...pair.blocks)
      tip = pair.result.id
    }

    appendBinding({ key: 'prefix/berry', at: { block: system.id } })
    const prefixKeys = new Set<BindingKey>([bindingKey('prefix/berry')])
    for (const entry of options.prefix ?? []) {
      invariant(entry.key.startsWith('prefix/'), 'boot_prefix_key')
      invariant(!prefixKeys.has(entry.key), 'duplicate_boot_prefix')
      invariant(entry.text.length > 0, 'empty_boot_prefix')
      prefixKeys.add(entry.key)
      const block = createMessageBlock({
        role: 'system',
        parts: [{ kind: 'text', text: entry.text }],
      }, this.source)
      blocks.push(block)
      appendBinding({ key: entry.key, at: { block: block.id } })
    }
    appendBinding({ key: 'llm/config', value: options.llm as unknown as JsonValue })
    for (const tool of options.tools ?? this.table.contracts(this.grants).map((contract) => contract.name)) {
      invariant(this.grants.has(tool), 'systool_not_granted', tool)
      appendBinding({ key: `tools/${tool}`, value: true })
    }
    const userNames = new Set<ToolName>()
    for (const tool of options.userTools ?? []) {
      invariant(!tool.name.startsWith('sys_') && !userNames.has(tool.name), 'invalid_boot_tool', tool.name)
      invariant(tool.description.length > 0 && tool.body.length > 0, 'invalid_boot_tool', tool.name)
      invariant(projectText(tool.body).kind !== 'invalid', 'invalid_boot_tool', tool.name)
      userNames.add(tool.name)
      const implementation = createMessageBlock({
        role: 'system',
        parts: [{ kind: 'text', text: tool.body }],
      }, this.source)
      blocks.push(implementation)
      const binding = json({
        key: `tools/${tool.name}`,
        value: { description: tool.description, input: tool.input },
        at: { block: implementation.id },
      }) as JsonObject
      validateToolBinding(parseBindingRecord(binding))
      appendBinding(binding)
    }
    const setup = tip
    appendBinding({ key: 'window/after', at: { block: setup } })

    await this.records.commit({
      blocks,
      applyRefs: [],
      headChanges: [{ name, create: { name, tip, epoch: 0, status: 'open', inputQueue: [] } }],
    })
    return name
  }

  async tools(name: HeadName, tools: readonly BootTool[]): Promise<readonly ToolName[]> {
    const snapshot = await this.records.snapshot()
    const head = await this.records.getHead(snapshot, name)
    invariant(head !== undefined && head.status === 'open', 'head_unavailable')
    const path = await trajectory((id) => this.records.getBlock(snapshot, id), head.tip)
    const facts = bindingFacts(path)

    const blocks: Block[] = []
    const installed: ToolName[] = []
    const names = new Set<ToolName>()
    let tip = head.tip
    for (const tool of tools) {
      invariant(!tool.name.startsWith('sys_') && !names.has(tool.name), 'invalid_boot_tool', tool.name)
      invariant(tool.description.length > 0 && tool.body.length > 0, 'invalid_boot_tool', tool.name)
      invariant(projectText(tool.body).kind !== 'invalid', 'invalid_boot_tool', tool.name)
      names.add(tool.name)
      const key = bindingKey(`tools/${tool.name}`)
      const value = json({ description: tool.description, input: tool.input })
      const prior = facts.get(key)
      if (prior !== undefined) {
        if (prior.call.provenance.kind !== 'machine') continue
        const address = prior.binding.at
        const existing = address !== undefined && 'block' in address
          ? await this.records.getBlock(snapshot, address.block)
          : undefined
        const message = existing?.type === MESSAGE ? decodeMessage(existing.payload) : undefined
        const sameImplementation = message !== undefined
          && (message.role === 'system' || message.role === 'user' || message.role === 'assistant')
          && message.parts.length === 1
          && message.parts[0]?.kind === 'text'
          && message.parts[0].text === tool.body
        if (sameImplementation && prior.binding.value !== undefined && equalJson(json(prior.binding.value), value)) continue
      }
      const implementation = createMessageBlock({
        role: 'system',
        parts: [{ kind: 'text', text: tool.body }],
      }, this.source)
      const binding = json({ key, value, at: { block: implementation.id } }) as JsonObject
      validateToolBinding(parseBindingRecord(binding))
      const pair = bindingPair(binding, this.source, tip)
      blocks.push(implementation, ...pair.blocks)
      tip = pair.result.id
      installed.push(tool.name)
    }
    for (const [key, prior] of [...facts.entries()].sort(([left], [right]) => compareUtf8(left, right))) {
      if (!key.startsWith('tools/') || key.startsWith('tools/sys_')) continue
      const priorName = toolName(key.slice('tools/'.length))
      if (names.has(priorName) || prior.call.provenance.kind !== 'machine' || prior.binding.value === null) continue
      const binding = json({ key, value: null }) as JsonObject
      const pair = bindingPair(binding, this.source, tip)
      blocks.push(...pair.blocks)
      tip = pair.result.id
    }
    if (blocks.length === 0) return Object.freeze([])
    await this.records.commit({
      blocks,
      applyRefs: [],
      headChanges: [{
        name,
        advance: {
          expectedTip: head.tip,
          expectedEpoch: head.epoch,
          nextTip: tip,
          dequeueCount: 0,
        },
      }],
    })
    return Object.freeze(installed)
  }

  async prefix(name: HeadName, entries: readonly BootPrefix[]): Promise<readonly BindingKey[]> {
    const snapshot = await this.records.snapshot()
    const head = await this.records.getHead(snapshot, name)
    invariant(head !== undefined && head.status === 'open', 'head_unavailable')
    const path = await trajectory((id) => this.records.getBlock(snapshot, id), head.tip)
    const facts = bindingFacts(path)
    const blocks: Block[] = []
    const seeded: BindingKey[] = []
    const keys = new Set<BindingKey>()
    let tip = head.tip

    for (const entry of entries) {
      invariant(entry.key.startsWith('prefix/') && entry.text.length > 0 && !keys.has(entry.key), 'invalid_seed_prefix')
      keys.add(entry.key)
      const prior = facts.get(entry.key)
      if (prior !== undefined) {
        if (prior.call.provenance.kind !== 'machine') continue
        const address = prior.binding.at
        const existing = address !== undefined && 'block' in address
          ? await this.records.getBlock(snapshot, address.block)
          : undefined
        const message = existing?.type === MESSAGE ? decodeMessage(existing.payload) : undefined
        const sameText = message !== undefined
          && (message.role === 'system' || message.role === 'user' || message.role === 'assistant')
          && message.parts.length === 1
          && message.parts[0]?.kind === 'text'
          && message.parts[0].text === entry.text
        if (sameText) continue
      }
      const content = createMessageBlock({
        role: 'system',
        parts: [{ kind: 'text', text: entry.text }],
      }, this.source)
      const binding = json({ key: entry.key, at: { block: content.id } }) as JsonObject
      const pair = bindingPair(binding, this.source, tip)
      blocks.push(content, ...pair.blocks)
      tip = pair.result.id
      seeded.push(entry.key)
    }

    if (blocks.length === 0) return Object.freeze([])
    await this.records.commit({
      blocks,
      applyRefs: [],
      headChanges: [{
        name,
        advance: {
          expectedTip: head.tip,
          expectedEpoch: head.epoch,
          nextTip: tip,
          dequeueCount: 0,
        },
      }],
    })
    return Object.freeze(seeded)
  }
}
