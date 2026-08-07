import { composeContext, boundedWindow } from '../aci/context.ts'
import { decode, type DecodedCall } from '../aci/decode.ts'
import { projectExecution, projectText } from '../aci/program.ts'
import { renderContract } from '../aci/contract.ts'
import {
  BLOB,
  bindingKey,
  blobId,
  blockId,
  createBlobBlock,
  createBlobId,
  decodeBlobRecord,
  headName,
  MESSAGE,
  PROCESS,
  provenance,
  refName,
  toolName,
  type Block,
  type BlockId,
  type BlobId,
  type BindingKey,
  type HeadName,
  type ProcessId,
  type Provenance,
  type ToolName,
} from '../core/block.ts'
import { foldBindings, validateBindingResult } from '../core/binding.ts'
import { llmConfig, prefixBindings, projectTools, validateToolBinding, windowAfter, type LlmConfig, type UserTool } from '../core/binding-view.ts'
import { canonicalBytes, compareUtf8, copyBytes, equalJson, isRecord, json, type Bytes, type JsonObject, type JsonValue } from '../core/codec.ts'
import { BerryError, IndeterminateError, invariant, type Fault } from '../core/fault.ts'
import { trajectory } from '../core/graph.ts'
import { headState, type HeadChange, type HeadState } from '../core/head.ts'
import { createMessageBlock, decodeMessage, messagePart, parseBindingRecord, parseRefRecord, type BindingRecord, type MessagePart, type ToolCall, type ToolTargets } from '../core/message.ts'
import { createProcessBlock, parseProcessId, processId, processIdValue } from '../core/process.ts'
import type { BlobStore } from '../ports/blob-store.ts'
import type { Computer, Process } from '../ports/computer.ts'
import type { Llm } from '../ports/llm.ts'
import type { LlmMedia } from '../aci/types.ts'
import type { LlmEvent } from '../aci/types.ts'
import type { ProcessBridge, ProcessFrame } from '../ports/process-bridge.ts'
import type { RecordStore } from '../ports/record-store.ts'
import { ProcessSession, type ProcessSink, type ProcessTerminal } from './process-session.ts'
import { SystoolTable, type SystoolEffect } from './systool-table.ts'
import { StepView } from './tool-call.ts'
import { bindTool } from './systools/bind.ts'
import { closeTool } from './systools/close.ts'
import { execTool } from './systools/exec.ts'
import { readTool } from './systools/read.ts'
import { refTool } from './systools/ref.ts'
import { runTool } from './systools/run.ts'
import { sendTool } from './systools/send.ts'
import { stdinTool } from './systools/stdin.ts'
import { stopTool } from './systools/stop.ts'

export type MachineOptions = Readonly<{
  records: RecordStore
  blobs: BlobStore
  llm: Llm
  computer?: Computer
  bridge?: (process: ProcessId) => ProcessBridge | undefined
  grants?: ReadonlySet<ToolName>
  source?: Provenance
  windowBlocks?: number
  processGraceMs?: number
  observe?: (event: MachineEvent) => void
}>

export type MachineEvent =
  | Readonly<{ kind: 'llm'; head: HeadName; event: LlmEvent }>
  | Readonly<{ kind: 'settled'; head: HeadName; tip: BlockId }>
  | Readonly<{ kind: 'status'; head: HeadName; status: 'thinking' | 'tool' | 'idle'; tool?: ToolName }>
  | Readonly<{ kind: 'fault'; head: HeadName; fault: Fault }>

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

export type StepResult = Readonly<{
  settled: boolean
  assistant?: BlockId
  calls: readonly BlockId[]
  continued: boolean
}>

type ActiveProcess = {
  session: ProcessSession
  process: Process
  persistent: boolean
  records: BlockId[]
  outputs: BlockId[]
  ready: boolean
}

function machineFault(error: unknown): Fault {
  return error instanceof BerryError ? error.fault : Object.freeze({ code: 'internal_fault' })
}

class ToolFailure extends BerryError {
  readonly parts: readonly BlockId[]
  readonly attachments: readonly BlockId[]

  constructor(code: string, parts: readonly BlockId[], attachments: readonly BlockId[] = parts) {
    super(code)
    this.parts = Object.freeze([...parts])
    this.attachments = Object.freeze([...attachments])
  }
}

type BindingFact = Readonly<{
  binding: BindingRecord
  call: Block
}>

function bindingFacts(path: readonly Block[]): ReadonlyMap<BindingKey, BindingFact> {
  const byId = new Map(path.map((block) => [block.id, block]))
  const facts = new Map<BindingKey, BindingFact>()
  for (const block of path) {
    try {
      const binding = validateBindingResult(block, (id) => byId.get(id))
      const result = decodeMessage(block.payload)
      invariant(result.role === 'tool_result', 'invalid_binding_result')
      const call = byId.get(result.call)
      invariant(call !== undefined, 'missing_binding_call')
      facts.set(binding.key, Object.freeze({ binding, call }))
    } catch {
      // Non-binding blocks and malformed imported candidates are inert.
    }
  }
  return facts
}

function needsContinuation(path: readonly Block[]): boolean {
  const tip = path.at(-1)
  if (tip?.type !== MESSAGE || !isRecord(tip.payload) || tip.payload.role !== 'tool_result' || typeof tip.payload.call !== 'string') return false
  const callId = tip.payload.call
  const call = path.find((block) => block.id === callId)
  return call?.provenance.kind === 'llm'
}

const DEFAULT_TOOLS = [readTool, refTool, bindTool, runTool, execTool, sendTool, stdinTool, closeTool, stopTool]

export class Machine implements ProcessSink {
  readonly records: RecordStore
  readonly blobs: BlobStore
  readonly llm: Llm
  readonly computer: Computer | undefined
  readonly table: SystoolTable
  readonly source: Provenance

  private readonly grants: ReadonlySet<ToolName>
  private readonly bridge: ((process: ProcessId) => ProcessBridge | undefined) | undefined
  private readonly windowBlocks: number
  private readonly processGraceMs: number
  private readonly observe: ((event: MachineEvent) => void) | undefined
  private readonly active = new Map<ProcessId, ActiveProcess>()
  private readonly aborts = new Map<HeadName, AbortController>()
  private readonly steps = new Map<HeadName, Promise<StepResult>>()
  private readonly schedules = new Map<HeadName, Promise<void>>()
  private readonly wakes = new Set<HeadName>()

  constructor(options: MachineOptions) {
    this.records = options.records
    this.blobs = options.blobs
    this.llm = options.llm
    this.computer = options.computer
    this.table = new SystoolTable(DEFAULT_TOOLS)
    this.source = options.source ?? provenance('machine', {})
    this.grants = options.grants ?? new Set(DEFAULT_TOOLS
      .filter((entry) => entry.requires !== 'computer' || options.computer !== undefined)
      .map((entry) => entry.contract.name))
    this.bridge = options.bridge
    this.windowBlocks = options.windowBlocks ?? 128
    this.processGraceMs = options.processGraceMs ?? 1_000
    this.observe = options.observe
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
      const target = isRecord(input.at) && typeof input.at.block === 'string' ? blockId(input.at.block) : undefined
      const call = createMessageBlock({
        role: 'tool_call',
        tool: toolName('sys_bind'),
        input,
        targets: target === undefined ? {} : { at: target },
      }, this.source, tip)
      const result = createMessageBlock(decodeMessage({
        role: 'tool_result',
        call: call.id,
        status: 'ok',
        binding: input,
      }), this.source, call.id)
      blocks.push(call, result)
      tip = result.id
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

  async seedTools(name: HeadName, tools: readonly BootTool[]): Promise<readonly ToolName[]> {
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
      const binding = json({
        key,
        value,
        at: { block: implementation.id },
      }) as JsonObject
      validateToolBinding(parseBindingRecord(binding))
      const call = createMessageBlock({
        role: 'tool_call',
        tool: toolName('sys_bind'),
        input: binding,
        targets: { at: implementation.id },
      }, this.source, tip)
      const result = createMessageBlock(decodeMessage({
        role: 'tool_result',
        call: call.id,
        status: 'ok',
        binding,
      }), this.source, call.id)
      blocks.push(implementation, call, result)
      tip = result.id
      installed.push(tool.name)
    }
    for (const [key, prior] of [...facts.entries()].sort(([left], [right]) => compareUtf8(left, right))) {
      if (!key.startsWith('tools/') || key.startsWith('tools/sys_')) continue
      const priorName = toolName(key.slice('tools/'.length))
      if (names.has(priorName) || prior.call.provenance.kind !== 'machine' || prior.binding.value === null) continue
      const binding = json({ key, value: null }) as JsonObject
      const call = createMessageBlock({
        role: 'tool_call',
        tool: toolName('sys_bind'),
        input: binding,
        targets: {},
      }, this.source, tip)
      const result = createMessageBlock(decodeMessage({
        role: 'tool_result',
        call: call.id,
        status: 'ok',
        binding,
      }), this.source, call.id)
      blocks.push(call, result)
      tip = result.id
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

  async seedPrefix(name: HeadName, entries: readonly BootPrefix[]): Promise<readonly BindingKey[]> {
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
      const call = createMessageBlock({
        role: 'tool_call',
        tool: toolName('sys_bind'),
        input: binding,
        targets: { at: content.id },
      }, this.source, tip)
      const result = createMessageBlock(decodeMessage({
        role: 'tool_result',
        call: call.id,
        status: 'ok',
        binding,
      }), this.source, call.id)
      blocks.push(content, call, result)
      tip = result.id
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

  async enqueue(name: HeadName, block: BlockId): Promise<void> {
    const snapshot = await this.records.snapshot()
    invariant(await this.records.getBlock(snapshot, block) !== undefined, 'missing_block', block)
    const head = await this.records.getHead(snapshot, name)
    invariant(head !== undefined && head.status === 'open', 'head_unavailable')
    await this.records.commit({ blocks: [], applyRefs: [], headChanges: [{ name, enqueue: [block] }] })
    this.schedule(name)
  }

  async admitMessage(
    name: HeadName,
    parts: readonly MessagePart[],
    source: Provenance = provenance('adapter', {}),
    interrupt = true,
  ): Promise<BlockId> {
    const block = createMessageBlock({ role: 'user', parts }, source)
    await this.admitInput(name, block, interrupt)
    return block.id
  }

  async admitBlob(
    name: HeadName,
    bytes: Bytes,
    mediaType: string,
    source: Provenance = provenance('adapter', {}),
    interrupt = true,
  ): Promise<BlockId> {
    const blob = await this.blobs.put(bytes)
    invariant(createBlobId(bytes) === blob, 'blob_id_mismatch')
    const block = createBlobBlock(blob, mediaType, bytes.byteLength, source)
    await this.admitInput(name, block, interrupt)
    return block.id
  }

  async readHead(name: HeadName): Promise<HeadState | undefined> {
    const snapshot = await this.records.snapshot()
    return this.records.getHead(snapshot, name)
  }

  async readHeads(): Promise<readonly HeadState[]> {
    const snapshot = await this.records.snapshot()
    const heads: HeadState[] = []
    for await (const head of this.records.listHeads(snapshot)) heads.push(head)
    return Object.freeze(heads)
  }

  async readConfig(name: HeadName): Promise<LlmConfig> {
    const snapshot = await this.records.snapshot()
    const head = await this.records.getHead(snapshot, name)
    invariant(head !== undefined, 'head_unavailable')
    const path = await trajectory((id) => this.records.getBlock(snapshot, id), head.tip)
    return llmConfig(foldBindings(path, (id) => path.find((block) => block.id === id)))
  }

  async readPath(name: HeadName, after?: BlockId): Promise<readonly Block[]> {
    const snapshot = await this.records.snapshot()
    const head = await this.records.getHead(snapshot, name)
    invariant(head !== undefined, 'head_unavailable')
    const path = await trajectory((id) => this.records.getBlock(snapshot, id), head.tip)
    if (after === undefined) return path
    const index = path.findIndex((block) => block.id === after)
    invariant(index >= 0, 'block_off_head_path', after)
    return Object.freeze(path.slice(index + 1))
  }

  async readBlock(id: BlockId): Promise<Block | undefined> {
    const snapshot = await this.records.snapshot()
    return this.records.getBlock(snapshot, id)
  }

  async readBlob(id: BlobId): Promise<Bytes | undefined> {
    return this.blobs.get(id)
  }

  async interrupt(name: HeadName, cause?: BlockId): Promise<void> {
    await this.fence(name, cause)
    await this.terminalize(name)
    if (cause !== undefined) this.reschedule(name)
  }

  private async fence(name: HeadName, cause?: BlockId): Promise<void> {
    const snapshot = await this.records.snapshot()
    const head = await this.records.getHead(snapshot, name)
    invariant(head !== undefined && head.status === 'open', 'head_unavailable')
    if (cause !== undefined) invariant(await this.records.getBlock(snapshot, cause) !== undefined, 'missing_block', cause)
    await this.records.commit({
      blocks: [],
      applyRefs: [],
      headChanges: [{ name, interrupt: true, ...(cause === undefined ? {} : { enqueue: [cause] }) }],
    })
    this.aborts.get(name)?.abort()
  }

  async step(name: HeadName): Promise<StepResult> {
    const prior = this.steps.get(name) ?? Promise.resolve({ settled: false, calls: [], continued: false })
    const next = prior.then(() => this.performStep(name))
    this.steps.set(name, next)
    try {
      return await next
    } finally {
      if (this.steps.get(name) === next) this.steps.delete(name)
    }
  }

  async run(name: HeadName, maximum = 64): Promise<void> {
    for (let pass = 0; pass < maximum; pass += 1) {
      const result = await this.step(name)
      if (!result.continued) return
    }
    throw new BerryError('step_limit')
  }

  schedule(name: HeadName): void {
    if (this.schedules.has(name)) return
    this.emit(Object.freeze({ kind: 'status', head: name, status: 'thinking' }))
    const scheduled = Promise.resolve()
      .then(() => this.run(name))
      .catch((error) => {
        this.emit(Object.freeze({ kind: 'fault', head: name, fault: machineFault(error) }))
      })
      .finally(() => {
        if (this.schedules.get(name) === scheduled) {
          this.schedules.delete(name)
          if (this.wakes.delete(name)) this.schedule(name)
          else this.emit(Object.freeze({ kind: 'status', head: name, status: 'idle' }))
        }
      })
    this.schedules.set(name, scheduled)
  }

  private reschedule(name: HeadName): void {
    if (this.schedules.has(name)) {
      this.wakes.add(name)
      return
    }
    this.schedule(name)
  }

  async settled(): Promise<void> {
    while (this.schedules.size > 0 || this.steps.size > 0) {
      await Promise.all([...this.schedules.values(), ...this.steps.values()].map((promise) => promise.then(() => undefined)))
    }
  }

  async recover(): Promise<void> {
    const snapshot = await this.records.snapshot()
    const heads: HeadState[] = []
    for await (const head of this.records.listHeads(snapshot)) {
      if (head.status === 'open') heads.push(head)
    }
    for (const head of heads) {
      const path = await trajectory((id) => this.records.getBlock(snapshot, id), head.tip)
      const terminal = new Set<ProcessId>()
      const launched = new Set<ProcessId>()
      const inspectProcess = (block: Block): void => {
        if (block.type !== PROCESS || !isRecord(block.payload) || typeof block.payload.process !== 'string') return
        const id = processIdValue(block.payload.process)
        if (block.payload.event === 'exit' || block.payload.event === 'lost') terminal.add(id)
      }
      for (const block of path) {
        inspectProcess(block)
        if (block.type === MESSAGE && isRecord(block.payload) && block.payload.role === 'tool_result' && block.payload.status === 'ok' && typeof block.payload.process === 'string') {
          launched.add(processIdValue(block.payload.process))
        }
        if (block.type === MESSAGE) {
          const message = decodeMessage(block.payload)
          if (message.role === 'system' || message.role === 'user' || message.role === 'assistant') {
            for (const part of message.parts) {
              if (part.kind !== 'block') continue
              const target = await this.records.getBlock(snapshot, part.block)
              if (target !== undefined) inspectProcess(target)
            }
          }
        }
      }
      for (const queued of head.inputQueue) {
        const block = await this.records.getBlock(snapshot, queued)
        if (block !== undefined) inspectProcess(block)
      }
      const lost: Block[] = []
      for (const id of launched) {
        if (terminal.has(id) || this.active.has(id)) continue
        lost.push(createProcessBlock({ process: id, event: 'lost' }, this.source))
      }
      if (lost.length > 0) {
        await this.records.commit({
          blocks: lost,
          applyRefs: [],
          headChanges: [{ name: head.name, enqueue: lost.map((block) => block.id) }],
        })
      }
      const terminalized = await this.terminalize(head.name)
      const current = await this.records.snapshot()
      const recovered = await this.records.getHead(current, head.name)
      if (recovered !== undefined && recovered.status === 'open' && (terminalized || lost.length > 0 || recovered.inputQueue.length > 0 || needsContinuation(path))) {
        this.schedule(head.name)
      }
    }
  }

  async frame(id: ProcessId, frame: ProcessFrame): Promise<void> {
    const active = this.active.get(id)
    invariant(active !== undefined, 'process_unavailable')
    const prepared = await this.framePart(frame)
    const record = createProcessBlock({ process: id, event: frame.stream, part: prepared.part }, this.source)
    await this.commitProcess(active, record, prepared.blocks)
  }

  async terminal(id: ProcessId, event: ProcessTerminal): Promise<void> {
    const active = this.active.get(id)
    invariant(active !== undefined, 'process_unavailable')
    const record = createProcessBlock(event.kind === 'lost'
      ? { process: id, event: 'lost' }
      : { process: id, event: 'exit', code: event.code, signal: event.signal }, this.source)
    await this.commitProcess(active, record)
    this.active.delete(id)
  }

  private async performStep(name: HeadName): Promise<StepResult> {
    this.emit(Object.freeze({ kind: 'status', head: name, status: 'thinking' }))
    const snapshot = await this.records.snapshot()
    const captured = await this.records.getHead(snapshot, name)
    invariant(captured !== undefined && captured.status === 'open', 'head_unavailable')
    const view = new StepView(this.records, snapshot)
    const basePath = await trajectory((id) => this.records.getBlock(snapshot, id), captured.tip)
    view.addBlocks(basePath)
    let tip = captured.tip
    const prepared: Block[] = []
    const selected: Block[] = []
    for (const input of captured.inputQueue) {
      const source = await view.requireBlock(input)
      selected.push(source)
      const wrapper = createMessageBlock({ role: 'user', parts: [{ kind: 'block', block: source.id }] }, this.source, tip)
      prepared.push(wrapper)
      view.addBlocks([wrapper])
      tip = wrapper.id
    }

    const bindings = foldBindings(basePath, (id) => basePath.find((block) => block.id === id))
    const prefix: Block[] = []
    for (const binding of prefixBindings(bindings)) {
      invariant(binding.at !== undefined && binding.value === undefined, 'invalid_prefix_binding')
      prefix.push(await view.requireBlock(await view.resolve(binding.at)))
    }
    const afterAddress = windowAfter(bindings)
    const after = afterAddress === undefined ? undefined : await view.resolve(afterAddress)
    const window = boundedWindow([...basePath, ...prepared], this.windowBlocks, after)
    const toolsProjection = projectTools(bindings)
    const projected = toolsProjection.bindings
    const visibleSys = new Set(projected.filter((entry) => entry.kind === 'sys').map((entry) => entry.name))
    const users = new Map<ToolName, UserTool>()
    const executionFaults: Array<Readonly<{ key: string; code: string; detail?: JsonValue }>> = []
    for (const entry of projected) {
      if (entry.kind !== 'user') continue
      try {
        const route = await this.userToolRoute(view, entry.tool)
        if (this.computer === undefined && route === 'computer') continue
        users.set(entry.tool.name, entry.tool)
      } catch (error) {
        executionFaults.push(Object.freeze({
          key: `tools/${entry.tool.name}`,
          code: error instanceof BerryError ? error.fault.code : 'invalid_tool_implementation',
          ...(error instanceof BerryError && error.fault.detail !== undefined ? { detail: error.fault.detail } : {}),
        }))
      }
    }
    const contracts = this.table.contracts(this.grants).filter((contract) => visibleSys.has(contract.name))
    const tools: JsonValue[] = [
      ...contracts.map(renderContract),
      ...[...users.values()].map((tool) => ({ ...tool.descriptor, name: tool.name })),
    ]
    const known = new Map([...basePath, ...prepared, ...prefix, ...selected].map((block) => [block.id, block]))
    await this.loadContextTargets(view, prefix, selected, window, known)
    const media = await this.selectMedia(view, selected, prefix, basePath)
    const context = composeContext({
      prefix,
      notices: [...toolsProjection.faults, ...executionFaults].map((fault) => ({
        kind: 'binding_fault',
        key: fault.key,
        fault: { code: fault.code, ...(fault.detail === undefined ? {} : { detail: fault.detail }) },
        instruction: 'This binding was ignored. Clear it or replace it with a valid sys_bind call.',
      })),
      window,
      tools,
      read: (id) => known.get(id),
      media,
      expand: new Set(selected.map((block) => block.id)),
    })
    const controller = new AbortController()
    this.aborts.set(name, controller)
    try {
      const output = await decode(this.observeLlm(name, this.llm.generate(llmConfig(bindings), context, controller.signal)))
      if (output.parts.length === 0 && output.calls.length === 0) {
        return Object.freeze({ settled: false, calls: [], continued: false })
      }

      const admitted: Block[] = [...prepared]
      let assistant: Block | undefined
      if (output.parts.length > 0) {
        const parts: MessagePart[] = []
        for (const part of output.parts) {
          if (part.kind !== 'media') {
            parts.push(part)
            continue
          }
          const blob = await this.blobs.put(part.bytes)
          invariant(createBlobId(part.bytes) === blob, 'blob_id_mismatch')
          const descriptor = createBlobBlock(blob, part.mediaType, part.bytes.byteLength, provenance('llm', {}))
          admitted.push(descriptor)
          view.addBlocks([descriptor])
          known.set(descriptor.id, descriptor)
          parts.push(Object.freeze({ kind: 'block', block: descriptor.id }))
        }
        assistant = createMessageBlock({ role: 'assistant', parts }, provenance('llm', {}), tip)
        admitted.push(assistant)
        view.addBlocks([assistant])
        known.set(assistant.id, assistant)
        tip = assistant.id
      }

      const callBlocks: Block[] = []
      for (const candidate of output.calls) {
        const call = await this.admitCall(candidate, visibleSys, users, view, assistant?.id, tip)
        admitted.push(call)
        callBlocks.push(call)
        view.addBlocks([call])
        known.set(call.id, call)
        tip = call.id
        this.predictRef(call, view)
        await this.predictHead(call, view)
      }

      try {
        await this.records.commit({
          blocks: admitted,
          applyRefs: [],
          headChanges: [{
            name,
            advance: {
              expectedTip: captured.tip,
              expectedEpoch: captured.epoch,
              nextTip: tip,
              dequeueCount: captured.inputQueue.length,
            },
          }],
        })
      } catch (error) {
        if (controller.signal.aborted && error instanceof BerryError && error.fault.code === 'head_conflict') {
          return Object.freeze({ settled: false, calls: [], continued: false })
        }
        throw error
      }
      await view.applyHeads([{ name, advance: { expectedTip: captured.tip, expectedEpoch: captured.epoch, nextTip: tip, dequeueCount: captured.inputQueue.length } }])
      this.emit(Object.freeze({ kind: 'settled', head: name, tip }))

      if (callBlocks.length > 0) {
        await this.executeCalls(
          view,
          name,
          callBlocks,
          users,
          prefixBindings(bindings).map((binding) => binding.key),
          controller.signal,
        )
      }
      const latestSnapshot = await this.records.snapshot()
      const latest = await this.records.getHead(latestSnapshot, name)
      const continued = !controller.signal.aborted
        && latest !== undefined
        && latest.status === 'open'
        && (callBlocks.length > 0 || latest.inputQueue.length > 0)
      return Object.freeze({
        settled: true,
        ...(assistant === undefined ? {} : { assistant: assistant.id }),
        calls: Object.freeze(callBlocks.map((call) => call.id)),
        continued,
      })
    } finally {
      if (this.aborts.get(name) === controller) this.aborts.delete(name)
    }
  }

  private async *observeLlm(name: HeadName, events: AsyncIterable<LlmEvent>): AsyncIterable<LlmEvent> {
    for await (const event of events) {
      this.emit(Object.freeze({ kind: 'llm', head: name, event }))
      yield event
    }
  }

  private emit(event: MachineEvent): void {
    try {
      this.observe?.(event)
    } catch {
      // Observation cannot affect machine settlement.
    }
  }

  private async admitInput(name: HeadName, block: Block, interrupt: boolean): Promise<void> {
    const snapshot = await this.records.snapshot()
    const head = await this.records.getHead(snapshot, name)
    invariant(head !== undefined && head.status === 'open', 'head_unavailable')
    await this.records.commit({
      blocks: [block],
      applyRefs: [],
      headChanges: [{ name, enqueue: [block.id], ...(interrupt ? { interrupt: true } : {}) }],
    })
    if (interrupt) {
      this.aborts.get(name)?.abort()
      await this.terminalize(name)
    }
    if (interrupt) this.reschedule(name)
    else this.schedule(name)
  }

  private async admitCall(
    candidate: DecodedCall,
    visibleSys: ReadonlySet<ToolName>,
    users: ReadonlyMap<ToolName, UserTool>,
    view: StepView,
    assistant: BlockId | undefined,
    primary: BlockId,
  ): Promise<Block> {
    const name = toolName(candidate.name)
    let targets: ToolTargets | null = null
    let fault: BerryError['fault'] | undefined
    try {
      const entry = this.table.get(name)
      if (entry !== undefined) {
        invariant(visibleSys.has(name) && this.grants.has(name), 'systool_unavailable')
        targets = await entry.admit({
          input: candidate.input,
          ...(assistant === undefined ? {} : { assistant }),
          resolve: (value) => view.resolve(value),
          head: (head) => view.head(head),
          active: (process) => this.active.has(process),
        })
        const allowed = new Set(entry.contract.targets.map((target) => target.field))
        invariant(Object.keys(targets).every((field) => allowed.has(field)), 'unexpected_call_target')
        for (const target of entry.contract.targets) {
          if (target.optional !== true) invariant(Object.hasOwn(targets, target.field), 'missing_call_target')
        }
      } else {
        const user = users.get(name)
        invariant(user !== undefined, 'tool_unavailable')
        targets = Object.freeze({ implementation: await view.resolve(user.at) })
      }
    } catch (error) {
      targets = null
      fault = error instanceof BerryError ? error.fault : new BerryError('call_admission_fault').fault
    }
    return createMessageBlock(targets === null
      ? { role: 'tool_call', tool: name, input: candidate.input, targets, fault: fault! }
      : { role: 'tool_call', tool: name, input: candidate.input, targets }, provenance('llm', {}), primary)
  }

  private predictRef(call: Block, view: StepView): void {
    const decoded = decodeMessage(call.payload)
    if (decoded.role !== 'tool_call' || decoded.tool !== 'sys_ref' || decoded.targets === null || !isRecord(decoded.input)) return
    if (typeof decoded.input.name !== 'string') return
    const name = refName(decoded.input.name)
    view.applyRef(name, decoded.input.at === null ? null : decoded.targets.at ?? null)
  }

  private async predictHead(callBlock: Block, view: StepView): Promise<void> {
    const call = decodeMessage(callBlock.payload)
    if (call.role !== 'tool_call' || call.tool !== 'sys_run' || call.targets === null || !isRecord(call.input)) return
    const name = call.input.name === undefined
      ? headName(`head/${callBlock.id}`)
      : headName(typeof call.input.name === 'string' ? call.input.name : '')
    await view.predictHead(headState({
      name,
      tip: callBlock.id,
      epoch: 0,
      status: 'open',
      inputQueue: call.targets.input === undefined ? [] : [call.targets.input],
    }))
  }

  private async executeCalls(
    view: StepView,
    source: HeadName,
    calls: readonly Block[],
    users: ReadonlyMap<ToolName, UserTool>,
    prefixes: readonly BindingKey[],
    signal: AbortSignal,
  ): Promise<void> {
    for (let index = 0; index < calls.length; index += 1) {
      const callBlock = calls[index]!
      const call = decodeMessage(callBlock.payload)
      invariant(call.role === 'tool_call', 'invalid_tool_call')
      if (this.table.get(call.tool) === undefined) {
        let end = index + 1
        while (end < calls.length) {
          const candidate = decodeMessage(calls[end]!.payload)
          if (candidate.role !== 'tool_call' || this.table.get(candidate.tool) !== undefined) break
          end += 1
        }
        this.emit(Object.freeze({ kind: 'status', head: source, status: 'tool', tool: call.tool }))
        const outcomes = await Promise.all(calls.slice(index, end).map(async (userCall) => {
          const decoded = decodeMessage(userCall.payload)
          invariant(decoded.role === 'tool_call', 'invalid_tool_call')
          try {
            if (decoded.targets === null) throw new BerryError(decoded.fault.code, decoded.fault.detail)
            return Object.freeze({
              call: userCall,
              effect: await this.executeUserTool(view, source, userCall, decoded, users.get(decoded.tool), prefixes, signal),
            })
          } catch (error) {
            return Object.freeze({
              call: userCall,
              failure: error instanceof BerryError ? error : new BerryError('tool_fault'),
            })
          }
        }))
        if (signal.aborted) return
        for (const outcome of outcomes) {
          const current = await view.head(source)
          invariant(current !== undefined && current.status === 'open', 'source_head_closed')
          if ('failure' in outcome) {
            await this.commitFailure(view, current, outcome.call, outcome.failure)
            continue
          }
          await this.commitUserResult(view, source, current, outcome.call, outcome.effect)
        }
        index = end - 1
        continue
      }
      const state = await view.head(source)
      invariant(state !== undefined && state.status === 'open', 'source_head_closed')
      let effect: SystoolEffect | undefined
      let failure: BerryError | undefined
      let success = 'parts'
      try {
        this.emit(Object.freeze({ kind: 'status', head: source, status: 'tool', tool: call.tool }))
        if (call.targets === null) throw new BerryError(call.fault.code, call.fault.detail)
        const entry = this.table.get(call.tool)
        if (entry !== undefined) {
          invariant(this.grants.has(call.tool), 'systool_not_granted')
          if (call.tool === 'sys_close') {
            invariant(isRecord(call.input) && typeof call.input.head === 'string', 'invalid_close_input')
            if (this.hasActiveForHead(headName(call.input.head))) throw new BerryError('head_has_active_process')
          }
          success = entry.contract.success
          effect = await entry.handle(this.systoolContext(view, state, callBlock, call, signal))
          if (call.tool === 'sys_close' && isRecord(call.input) && typeof call.input.head === 'string' && headName(call.input.head) !== source) {
            effect = await this.decorateClose(view, effect, headName(call.input.head))
          }
        } else invariant(false, 'missing_systool')
      } catch (error) {
        failure = error instanceof BerryError ? error : new BerryError('tool_fault')
      }

      if (failure !== undefined) {
        await this.commitFailure(view, state, callBlock, failure)
        await this.cancelCalls(view, source, calls.slice(index + 1), 'prior_barrier_failed')
        return
      }
      invariant(effect !== undefined, 'missing_tool_effect')
      const resultFields = Object.keys(effect.result)
      invariant(resultFields.length === 1 && resultFields[0] === success, 'invalid_success_postcondition')
      const ownResult = createMessageBlock(decodeMessage({
        role: 'tool_result',
        call: callBlock.id,
        status: 'ok',
        ...effect.result,
      }), this.source, state.tip, effect.attachments)
      const blocks = [...effect.blocks ?? [], ownResult]
      let finalTip = ownResult.id

      if (effect.closeSource === true) {
        for (const pending of calls.slice(index + 1)) {
          const cancelled = createMessageBlock(decodeMessage({
            role: 'tool_result',
            call: pending.id,
            status: 'cancelled',
            fault: { code: 'head_closed' },
          }), this.source, finalTip)
          blocks.push(cancelled)
          finalTip = cancelled.id
        }
      }

      const sourceChange: HeadChange = {
        name: source,
        advance: { expectedTip: state.tip, expectedEpoch: state.epoch, nextTip: finalTip, dequeueCount: 0 },
        ...(effect.closeSource === true ? { close: true } : {}),
      }
      const changes = await this.composeChanges(sourceChange, effect.headChanges ?? [])
      await this.records.commit({
        blocks,
        applyRefs: effect.applyRef === true ? [ownResult.id] : [],
        headChanges: changes,
      })
      view.addBlocks(blocks)
      await view.applyHeads(changes)
      if (effect.applyRef === true && isRecord(effect.result.ref)) {
        const ref = parseRefRecord(effect.result.ref)
        view.applyRef(ref.name, ref.block)
      }
      for (const change of effect.headChanges ?? []) {
        if (change.close === true) this.aborts.get(change.name)?.abort()
        if (change.create !== undefined || (change.enqueue?.length ?? 0) > 0) this.schedule(change.name)
      }
      if (typeof effect.result.process === 'string') {
        const id = processIdValue(effect.result.process)
        const process = this.active.get(id)
        if (process !== undefined) process.ready = true
        this.schedule(parseProcessId(id).head)
      }
      if (effect.closeSource === true) return
    }
  }

  private systoolContext(view: StepView, head: HeadState, callBlock: Block, call: ToolCall, signal: AbortSignal) {
    if (call.targets === null) throw new BerryError(call.fault.code, call.fault.detail)
    return {
      call: callBlock,
      head,
      input: call.input,
      targets: call.targets,
      provenance: this.source,
      block: (id: BlockId) => view.requireBlock(id),
      headState: (name: HeadName) => view.committedHead(name),
      materialize: (id: BlockId) => this.materialize(view, id),
      program: async (id: BlockId) => this.programBytes(view, await view.requireBlock(id)),
      exec: (program: Bytes, args: readonly string[]) => this.startProcess(head.name, callBlock.id, program, args, true),
      stdin: (process: ProcessId, bytes: Bytes) => this.writeProcess(process, bytes, signal),
      stop: (process: ProcessId) => this.stopProcess(process),
    }
  }

  private async commitFailure(view: StepView, head: HeadState, call: Block, error: BerryError): Promise<void> {
    const parts = error instanceof ToolFailure
      ? error.parts.map((block) => ({ kind: 'block' as const, block }))
      : undefined
    const result = createMessageBlock(decodeMessage({
      role: 'tool_result',
      call: call.id,
      status: error instanceof IndeterminateError ? 'indeterminate' : 'fault',
      fault: error.fault,
      ...(parts === undefined ? {} : { parts }),
    }), this.source, head.tip, error instanceof ToolFailure ? error.attachments : [])
    const change: HeadChange = {
      name: head.name,
      advance: { expectedTip: head.tip, expectedEpoch: head.epoch, nextTip: result.id, dequeueCount: 0 },
    }
    await this.records.commit({ blocks: [result], applyRefs: [], headChanges: [change] })
    view.addBlocks([result])
    await view.applyHeads([change])
  }

  private async cancelCalls(
    view: StepView,
    source: HeadName,
    calls: readonly Block[],
    code: string,
  ): Promise<void> {
    if (calls.length === 0) return
    const head = await view.head(source)
    invariant(head !== undefined && head.status === 'open', 'source_head_closed')
    const results: Block[] = []
    let tip = head.tip
    for (const call of calls) {
      const result = createMessageBlock(decodeMessage({
        role: 'tool_result', call: call.id, status: 'cancelled', fault: { code },
      }), this.source, tip)
      results.push(result)
      tip = result.id
    }
    const change: HeadChange = {
      name: source,
      advance: { expectedTip: head.tip, expectedEpoch: head.epoch, nextTip: tip, dequeueCount: 0 },
    }
    await this.records.commit({ blocks: results, applyRefs: [], headChanges: [change] })
    view.addBlocks(results)
    await view.applyHeads([change])
  }

  private async executeUserTool(
    view: StepView,
    source: HeadName,
    callBlock: Block,
    call: ToolCall,
    user: UserTool | undefined,
    prefixes: readonly BindingKey[],
    signal: AbortSignal,
  ): Promise<SystoolEffect> {
    invariant(user !== undefined && call.targets !== null, 'user_tool_unavailable')
    const implementation = await view.requireBlock(call.targets.implementation!)
    const execution = projectExecution(implementation)
    if (execution.kind === 'invalid') throw new BerryError(execution.fault.code, execution.fault.detail)
    if (execution.kind === 'llm') return this.executeLlmTool(view, callBlock, implementation, call.input, prefixes, signal)
    const program = await this.programBytes(view, implementation)
    const id = await this.startProcess(source, callBlock.id, program, [], false)
    const active = this.active.get(id)
    invariant(active !== undefined, 'process_unavailable')
    try {
      const input = canonicalBytes(call.input)
      const written = await active.session.write(input, signal)
      if (written !== input.byteLength) throw new IndeterminateError('partial_user_tool_input', { written })
      await active.session.closeInput()
      const terminal = await this.awaitProcess(active.session, signal)
      if (terminal.kind !== 'exit' || terminal.code !== 0 || terminal.signal !== null) {
        throw new ToolFailure('user_process_failed', active.outputs, active.records)
      }
      return Object.freeze({
        result: { parts: active.outputs.map((block) => ({ kind: 'block', block })) },
        attachments: Object.freeze([...active.records]),
      })
    } catch (error) {
      if (signal.aborted) {
        await active.session.stop().catch(() => undefined)
        throw new IndeterminateError('user_process_interrupted')
      }
      throw error
    } finally {
      this.active.delete(id)
    }
  }

  private async userToolRoute(view: StepView, tool: UserTool): Promise<'llm' | 'computer'> {
    const implementation = await view.requireBlock(await view.resolve(tool.at))
    const execution = projectExecution(implementation)
    if (execution.kind === 'invalid') throw new BerryError(execution.fault.code, execution.fault.detail)
    return execution.kind
  }

  private async commitUserResult(
    view: StepView,
    source: HeadName,
    state: HeadState,
    call: Block,
    effect: SystoolEffect,
  ): Promise<void> {
    invariant(Object.keys(effect.result).length === 1 && Object.hasOwn(effect.result, 'parts'), 'invalid_success_postcondition')
    const result = createMessageBlock(decodeMessage({
      role: 'tool_result', call: call.id, status: 'ok', ...effect.result,
    }), this.source, state.tip, effect.attachments)
    const changes = await this.composeChanges({
      name: source,
      advance: { expectedTip: state.tip, expectedEpoch: state.epoch, nextTip: result.id, dequeueCount: 0 },
    }, effect.headChanges ?? [])
    const blocks = [...effect.blocks ?? [], result]
    await this.records.commit({ blocks, applyRefs: [], headChanges: changes })
    view.addBlocks(blocks)
    await view.applyHeads(changes)
  }

  private async executeLlmTool(
    view: StepView,
    call: Block,
    implementation: Block,
    input: JsonValue,
    prefixes: readonly BindingKey[],
    signal: AbortSignal,
  ): Promise<SystoolEffect> {
    const name = headName(`tool/${call.id}`)
    const blocks: Block[] = []
    let tip = call.id
    const bind = (binding: JsonObject): void => {
      const record = parseBindingRecord(binding)
      const target = record.at === undefined
        ? undefined
        : 'block' in record.at
          ? record.at.block
          : undefined
      invariant(record.at === undefined || target !== undefined, 'internal_binding_must_pin')
      const request = createMessageBlock({
        role: 'tool_call', tool: toolName('sys_bind'), input: binding, targets: target === undefined ? {} : { at: target },
      }, this.source, tip, target === undefined ? [] : [target])
      const result = createMessageBlock(decodeMessage({
        role: 'tool_result', call: request.id, status: 'ok', binding: record,
      }), this.source, request.id)
      blocks.push(request, result)
      tip = result.id
    }
    const invoked = decodeMessage(call.payload)
    invariant(invoked.role === 'tool_call', 'invalid_user_call')
    for (const key of prefixes) bind({ key, value: null })
    bind({ key: 'prefix/task/entry', at: { block: implementation.id } })
    bind({ key: `tools/${invoked.tool}`, value: null })
    const setup = tip
    bind({ key: 'window/after', at: { block: setup } })
    const inputBlock = createMessageBlock({ role: 'user', parts: [{ kind: 'json', value: input }] }, this.source, tip)
    blocks.push(inputBlock)
    tip = inputBlock.id
    const create: HeadChange = {
      name,
      create: { name, tip, epoch: 0, status: 'open', inputQueue: [] },
    }
    await this.records.commit({
      blocks,
      applyRefs: [],
      headChanges: [create],
    })
    view.addBlocks(blocks)
    await view.applyHeads([create])

    let rejectAbort: ((reason: BerryError) => void) | undefined
    const aborted = new Promise<never>((_resolve, reject) => {
      rejectAbort = reject
    })
    const onAbort = (): void => rejectAbort?.(new BerryError('tool_interrupted'))
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) onAbort()
    let answer: BlockId | undefined
    try {
      for (let pass = 0; pass < 64; pass += 1) {
        const result = await Promise.race([this.step(name), aborted])
        if (result.assistant !== undefined && result.calls.length === 0) {
          answer = result.assistant
          break
        }
        invariant(result.continued, 'quiescent_tool_without_answer')
      }
      invariant(answer !== undefined, 'tool_step_limit')
    } catch (error) {
      if (signal.aborted) await this.cancelToolHead(name)
      throw error
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
    const snapshot = await this.records.snapshot()
    const callee = await this.records.getHead(snapshot, name)
    invariant(callee !== undefined && callee.status === 'open', 'missing_tool_head')
    return Object.freeze({
      result: { parts: [{ kind: 'block', block: answer }] },
      attachments: [callee.tip],
      headChanges: [{ name, close: true }],
    })
  }

  private async awaitProcess(session: ProcessSession, signal: AbortSignal): Promise<ProcessTerminal> {
    if (signal.aborted) throw new BerryError('tool_interrupted')
    let rejectAbort: ((reason: BerryError) => void) | undefined
    const aborted = new Promise<never>((_resolve, reject) => { rejectAbort = reject })
    const onAbort = (): void => rejectAbort?.(new BerryError('tool_interrupted'))
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      return await Promise.race([session.settled(), aborted])
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }

  private async cancelToolHead(name: HeadName): Promise<void> {
    await this.fence(name).catch(() => undefined)
    const processes = [...this.active.entries()].filter(([id]) => parseProcessId(id).head === name)
    await Promise.all(processes.map(([, active]) => active.session.stop().catch(() => undefined)))
    await this.terminalize(name).catch(() => undefined)
    const snapshot = await this.records.snapshot()
    const head = await this.records.getHead(snapshot, name)
    if (head !== undefined && head.status === 'open') {
      await this.records.commit({ blocks: [], applyRefs: [], headChanges: [{ name, close: true }] }).catch(() => undefined)
    }
    this.aborts.get(name)?.abort()
  }

  private async composeChanges(source: HeadChange, effects: readonly HeadChange[]): Promise<readonly HeadChange[]> {
    const result = new Map<HeadName, HeadChange>([[source.name, source]])
    for (const effect of effects) {
      const prior = result.get(effect.name)
      if (prior === undefined) {
        result.set(effect.name, effect)
        continue
      }
      invariant(prior.create === undefined && effect.create === undefined, 'head_change_conflict')
      invariant(prior.advance === undefined || effect.advance === undefined, 'head_change_conflict')
      result.set(effect.name, Object.freeze({
        name: effect.name,
        ...(prior.advance === undefined ? {} : { advance: prior.advance }),
        ...(effect.advance === undefined ? {} : { advance: effect.advance }),
        ...((prior.enqueue?.length ?? 0) + (effect.enqueue?.length ?? 0) === 0
          ? {}
          : { enqueue: [...prior.enqueue ?? [], ...effect.enqueue ?? []] }),
        ...((prior.interrupt === true || effect.interrupt === true) ? { interrupt: true } : {}),
        ...((prior.close === true || effect.close === true) ? { close: true } : {}),
      }))
    }
    return Object.freeze([...result.values()])
  }

  private async terminalize(name: HeadName): Promise<boolean> {
    const snapshot = await this.records.snapshot()
    const head = await this.records.getHead(snapshot, name)
    if (head === undefined || head.status !== 'open') return false
    const path = await trajectory((id) => this.records.getBlock(snapshot, id), head.tip)
    const finished = new Set<BlockId>()
    for (const block of path) {
      if (block.type !== MESSAGE) continue
      const message = decodeMessage(block.payload)
      if (message.role === 'tool_result') finished.add(message.call)
    }
    const pending = path.filter((block) => {
      if (block.type !== MESSAGE) return false
      const message = decodeMessage(block.payload)
      return message.role === 'tool_call' && !finished.has(block.id)
    })
    if (pending.length === 0) return false

    const results: Block[] = []
    let tip = head.tip
    for (const callBlock of pending) {
      const call = decodeMessage(callBlock.payload)
      invariant(call.role === 'tool_call', 'invalid_tool_call')
      const uncertain = call.tool === 'sys_exec' || call.tool === 'sys_stdin' || call.tool === 'sys_stop' || this.table.get(call.tool) === undefined
      const result = createMessageBlock(decodeMessage({
        role: 'tool_result',
        call: callBlock.id,
        status: uncertain ? 'indeterminate' : 'cancelled',
        fault: { code: 'interrupted' },
      }), this.source, tip)
      results.push(result)
      tip = result.id
    }
    await this.records.commit({
      blocks: results,
      applyRefs: [],
      headChanges: [{
        name,
        advance: { expectedTip: head.tip, expectedEpoch: head.epoch, nextTip: tip, dequeueCount: 0 },
      }],
    })
    return true
  }

  private async decorateClose(view: StepView, effect: SystoolEffect, name: HeadName): Promise<SystoolEffect> {
    const head = await view.head(name)
    invariant(head !== undefined && head.status === 'open', 'head_unavailable')
    const path: Block[] = []
    let next: BlockId | undefined = head.tip
    const seen = new Set<BlockId>()
    while (next !== undefined) {
      invariant(!seen.has(next), 'first_parent_cycle')
      seen.add(next)
      const block = await view.requireBlock(next)
      path.push(block)
      next = block.parents[0]
    }
    path.reverse()
    const finished = new Set<BlockId>()
    for (const block of path) {
      if (block.type !== MESSAGE) continue
      const message = decodeMessage(block.payload)
      if (message.role === 'tool_result') finished.add(message.call)
    }
    const pending = path.filter((block) => {
      if (block.type !== MESSAGE) return false
      const message = decodeMessage(block.payload)
      return message.role === 'tool_call' && !finished.has(block.id)
    })
    if (pending.length === 0) return effect

    const blocks = [...effect.blocks ?? []]
    let tip = head.tip
    for (const callBlock of pending) {
      const call = decodeMessage(callBlock.payload)
      invariant(call.role === 'tool_call', 'invalid_tool_call')
      const uncertain = call.tool === 'sys_exec' || call.tool === 'sys_stdin' || call.tool === 'sys_stop' || this.table.get(call.tool) === undefined
      const result = createMessageBlock(decodeMessage({
        role: 'tool_result',
        call: callBlock.id,
        status: uncertain ? 'indeterminate' : 'cancelled',
        fault: { code: 'head_closed' },
      }), this.source, tip)
      blocks.push(result)
      tip = result.id
    }
    const changes = (effect.headChanges ?? []).filter((change) => change.name !== name)
    changes.push({
      name,
      advance: { expectedTip: head.tip, expectedEpoch: head.epoch, nextTip: tip, dequeueCount: 0 },
      close: true,
    })
    return Object.freeze({ ...effect, blocks: Object.freeze(blocks), headChanges: Object.freeze(changes) })
  }

  private async materialize(view: StepView, id: BlockId): Promise<Bytes> {
    const block = await view.requireBlock(id)
    if (block.type === BLOB) {
      invariant(isRecord(block.payload) && typeof block.payload.blob === 'string', 'invalid_blob_record')
      const bytes = await this.blobs.get(blobId(block.payload.blob))
      invariant(bytes !== undefined && bytes.byteLength === block.payload.size, 'missing_blob')
      return bytes
    }
    invariant(block.type === MESSAGE, 'block_not_materializable')
    const message = decodeMessage(block.payload)
    invariant(message.role === 'system' || message.role === 'user' || message.role === 'assistant', 'block_not_materializable')
    invariant(message.parts.length === 1, 'multipart_not_materializable')
    const part = message.parts[0]!
    if (part.kind === 'text') return new TextEncoder().encode(part.text)
    if (part.kind === 'json') return canonicalBytes(part.value)
    const target = await view.requireBlock(part.block)
    invariant(target.type === BLOB, 'nested_message_not_materializable')
    return this.materialize(view, target.id)
  }

  private async loadContextTargets(
    view: StepView,
    prefix: readonly Block[],
    selected: readonly Block[],
    window: readonly Block[],
    known: Map<BlockId, Block>,
  ): Promise<void> {
    const selectedIds = new Set(selected.map((block) => block.id))
    const queue: Array<Readonly<{ block: Block; expandTargets: boolean }>> = [
      ...prefix.map((block) => ({ block, expandTargets: true })),
      ...selected.map((block) => ({ block, expandTargets: false })),
      ...window.map((block) => ({ block, expandTargets: false })),
    ]
    const inspected = new Set<string>()
    for (let index = 0; index < queue.length; index += 1) {
      const item = queue[index]!
      const inspection = `${item.block.id}:${item.expandTargets}`
      if (inspected.has(inspection) || item.block.type !== MESSAGE) continue
      inspected.add(inspection)
      const payload = item.block.payload
      if (!isRecord(payload) || !Array.isArray(payload.parts)) continue
      const parts = payload.parts.map(messagePart)
      for (const part of parts) {
        if (part.kind !== 'block') continue
        let target = known.get(part.block)
        if (target === undefined) {
          target = await view.requireBlock(part.block)
          known.set(target.id, target)
        }
        if (target.type === MESSAGE && (item.expandTargets || selectedIds.has(target.id))) {
          queue.push({ block: target, expandTargets: false })
        }
      }
    }
  }

  private async selectMedia(
    view: StepView,
    selected: readonly Block[],
    prefix: readonly Block[],
    path: readonly Block[],
  ): Promise<ReadonlyMap<BlockId, LlmMedia>> {
    const media = new Map<BlockId, LlmMedia>()
    const hydrate = async (block: Block, inspectMessage: boolean): Promise<void> => {
      if (block.type === BLOB) {
        if (media.has(block.id)) return
        const record = decodeBlobRecord(block.payload)
        const bytes = await this.blobs.get(record.blob)
        invariant(bytes !== undefined, 'missing_blob', record.blob)
        invariant(bytes.byteLength === record.size && createBlobId(bytes) === record.blob, 'blob_mismatch')
        media.set(block.id, Object.freeze({
          kind: 'media',
          block: block.id,
          blob: record.blob,
          mediaType: record.mediaType,
          size: record.size,
          bytes: copyBytes(bytes),
        }))
        return
      }
      if (!inspectMessage || block.type !== MESSAGE) return
      const message = decodeMessage(block.payload)
      if (message.role !== 'system' && message.role !== 'user' && message.role !== 'assistant') return
      for (const part of message.parts) {
        if (part.kind !== 'block') continue
        const target = await view.requireBlock(part.block)
        if (target.type === BLOB) await hydrate(target, false)
      }
    }

    for (const block of selected) await hydrate(block, true)
    for (const block of prefix) await hydrate(block, true)

    let lastAssistant = -1
    for (let index = 0; index < path.length; index += 1) {
      const block = path[index]!
      if (block.type === MESSAGE && isRecord(block.payload) && block.payload.role === 'assistant') lastAssistant = index
    }
    for (const block of path.slice(lastAssistant + 1)) {
      if (block.type !== MESSAGE || !isRecord(block.payload) || block.payload.role !== 'tool_result' || block.payload.status !== 'ok') continue
      invariant(typeof block.payload.call === 'string', 'invalid_tool_result')
      const callBlock = await view.requireBlock(blockId(block.payload.call))
      const call = decodeMessage(callBlock.payload)
      if (call.role !== 'tool_call' || call.tool !== 'sys_read' || !Array.isArray(block.payload.parts) || block.payload.parts.length !== 1) continue
      const part = block.payload.parts[0]
      if (!isRecord(part) || part.kind !== 'block' || typeof part.block !== 'string') continue
      const target = await view.requireBlock(blockId(part.block))
      if (target.type === BLOB) await hydrate(target, false)
    }
    return media
  }

  private async programBytes(view: StepView, block: Block): Promise<Bytes> {
    const execution = projectExecution(block)
    if (execution.kind === 'invalid') throw new BerryError(execution.fault.code, execution.fault.detail)
    invariant(execution.kind === 'computer', 'block_not_executable', {
      block: block.id,
      expected: 'blob or one text part beginning #!, directly or in one Markdown fence',
      actual: execution.kind,
    })
    return execution.text === undefined
      ? this.materialize(view, block.id)
      : new TextEncoder().encode(execution.text)
  }

  private async startProcess(
    head: HeadName,
    call: BlockId,
    program: Bytes,
    args: readonly string[],
    persistent: boolean,
  ): Promise<ProcessId> {
    invariant(this.computer !== undefined, 'computer_unavailable')
    const id = processId(head, call)
    invariant(!this.active.has(id), 'process_already_active')
    const lifetime = new AbortController()
    const process = await this.computer.exec(id, program, args, lifetime.signal)
    const records: BlockId[] = []
    const outputs: BlockId[] = []
    const sink: ProcessSink = persistent ? this : {
      frame: async (processId, frame) => {
        const prepared = await this.framePart(frame)
        const record = createProcessBlock({ process: processId, event: frame.stream, part: prepared.part }, this.source)
        await this.records.commit({ blocks: [...prepared.blocks, record], applyRefs: [], headChanges: [] })
        records.push(record.id)
        outputs.push(prepared.blocks[0]?.id ?? record.id)
      },
      terminal: async (processId, event) => {
        const record = createProcessBlock(event.kind === 'lost'
          ? { process: processId, event: 'lost' }
          : { process: processId, event: 'exit', code: event.code, signal: event.signal }, this.source)
        await this.records.commit({ blocks: [record], applyRefs: [], headChanges: [] })
        records.push(record.id)
        outputs.push(record.id)
        if (persistent) this.active.delete(processId)
      },
    }
    const session = new ProcessSession(id, process, sink, this.bridge?.(id), this.processGraceMs)
    this.active.set(id, { session, process, persistent, records, outputs, ready: false })
    return id
  }

  private async writeProcess(id: ProcessId, bytes: Bytes, signal: AbortSignal): Promise<number> {
    const active = this.active.get(id)
    invariant(active !== undefined, 'process_unavailable')
    return active.session.write(bytes, signal)
  }

  private async stopProcess(id: ProcessId): Promise<void> {
    const active = this.active.get(id)
    invariant(active !== undefined, 'process_unavailable')
    await active.session.stop()
  }

  private hasActiveForHead(head: HeadName): boolean {
    return [...this.active.keys()].some((id) => parseProcessId(id).head === head)
  }

  private async framePart(frame: ProcessFrame): Promise<Readonly<{ part: MessagePart; blocks: readonly Block[] }>> {
    if (frame.part.kind === 'text') return Object.freeze({ part: Object.freeze({ kind: 'text', text: frame.part.text }), blocks: [] })
    if (frame.part.kind === 'json') return Object.freeze({ part: Object.freeze({ kind: 'json', value: json(frame.part.value) }), blocks: [] })
    const id = await this.blobs.put(frame.part.bytes)
    const descriptor = createBlobBlock(id, 'application/octet-stream', frame.part.bytes.byteLength, this.source)
    return Object.freeze({ part: Object.freeze({ kind: 'block', block: descriptor.id }), blocks: [descriptor] })
  }

  private async commitProcess(active: ActiveProcess, record: Block, descriptors: readonly Block[] = []): Promise<void> {
    const source = parseProcessId((record.payload as { process: ProcessId }).process)
    await this.records.commit({
      blocks: [...descriptors, record],
      applyRefs: [],
      headChanges: active.persistent ? [{ name: source.head, enqueue: [record.id] }] : [],
    })
    active.records.push(record.id)
    if (active.persistent && active.ready) this.schedule(source.head)
  }
}
