import { composeContext, boundedWindow } from '../aci/context.ts'
import { decode, type DecodedCall } from '../aci/decode.ts'
import { projectExecution } from '../aci/program.ts'
import { renderContract } from '../aci/contract.ts'
import {
  createBlobBlock,
  createBlobId,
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
import { foldBindings } from '../core/binding.ts'
import { llmConfig, prefixBindings, projectTools, windowAfter, type LlmConfig, type UserTool } from '../core/binding-view.ts'
import { canonicalBytes, isRecord, type Bytes, type JsonObject, type JsonValue } from '../core/codec.ts'
import { BerryError, IndeterminateError, invariant, type Fault } from '../core/fault.ts'
import { trajectory } from '../core/graph.ts'
import { headState, type HeadChange, type HeadState } from '../core/head.ts'
import { createMessageBlock, decodeMessage, parseRefRecord, type MessagePart, type ToolCall, type ToolTargets } from '../core/message.ts'
import { createProcessBlock, processIdValue } from '../core/process.ts'
import type { BlobStore } from '../ports/blob-store.ts'
import type { Computer } from '../ports/computer.ts'
import type { Llm } from '../ports/llm.ts'
import type { LlmEvent } from '../aci/types.ts'
import type { ProcessBridge } from '../ports/process-bridge.ts'
import type { RecordStore } from '../ports/record-store.ts'
import { bindingPair } from './binding-pair.ts'
import { BlockReader } from './block-reader.ts'
import { composeChanges } from './changes.ts'
import { failureStreak, needsContinuation, terminalResults, unfinishedCalls } from './history.ts'
import { ProcessManager } from './process-manager.ts'
import { Seeder, type BootOptions, type BootPrefix, type BootTool } from './seeder.ts'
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

export type { BootOptions, BootPrefix, BootTool } from './seeder.ts'

export type StepResult = Readonly<{
  settled: boolean
  assistant?: BlockId
  calls: readonly BlockId[]
  continued: boolean
}>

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

const DEFAULT_TOOLS = [readTool, refTool, bindTool, runTool, execTool, sendTool, stdinTool, closeTool, stopTool]

export class Machine {
  readonly records: RecordStore
  readonly blobs: BlobStore
  readonly llm: Llm
  readonly computer: Computer | undefined
  readonly table: SystoolTable
  readonly source: Provenance

  private readonly grants: ReadonlySet<ToolName>
  private readonly windowBlocks: number
  private readonly observe: ((event: MachineEvent) => void) | undefined
  private readonly processes: ProcessManager
  private readonly reader: BlockReader
  private readonly seeder: Seeder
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
    this.windowBlocks = options.windowBlocks ?? 128
    this.observe = options.observe
    this.reader = new BlockReader(this.blobs)
    this.processes = new ProcessManager({
      records: this.records,
      blobs: this.blobs,
      ...(this.computer === undefined ? {} : { computer: this.computer }),
      ...(options.bridge === undefined ? {} : { bridge: options.bridge }),
      source: this.source,
      graceMs: options.processGraceMs ?? 1_000,
      wake: (head) => this.reschedule(head),
    })
    this.seeder = new Seeder({
      records: this.records,
      source: this.source,
      table: this.table,
      grants: this.grants,
    })
  }

  async boot(options: BootOptions): Promise<HeadName> {
    return this.seeder.boot(options)
  }

  async seedTools(name: HeadName, tools: readonly BootTool[]): Promise<readonly ToolName[]> {
    return this.seeder.tools(name, tools)
  }

  async seedPrefix(name: HeadName, entries: readonly BootPrefix[]): Promise<readonly BindingKey[]> {
    return this.seeder.prefix(name, entries)
  }

  async enqueue(name: HeadName, block: BlockId): Promise<void> {
    const snapshot = await this.records.snapshot()
    invariant(await this.records.getBlock(snapshot, block) !== undefined, 'missing_block', block)
    const head = await this.records.getHead(snapshot, name)
    invariant(head !== undefined && head.status === 'open', 'head_unavailable')
    await this.records.commit({ blocks: [], applyRefs: [], headChanges: [{ name, enqueue: [block] }] })
    this.reschedule(name)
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
      this.wakes.delete(name)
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
      const exits = new Map<ProcessId, BlockId>()
      const launched = new Set<ProcessId>()
      const inspectProcess = (block: Block): void => {
        if (block.type !== PROCESS || !isRecord(block.payload) || typeof block.payload.process !== 'string') return
        const id = processIdValue(block.payload.process)
        if (block.payload.event === 'exit' || block.payload.event === 'lost') terminal.add(id)
        if (block.payload.event === 'exit') exits.set(id, block.id)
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
        if (terminal.has(id) || this.processes.has(id)) continue
        lost.push(createProcessBlock({ process: id, event: 'lost' }, this.source))
      }
      if (lost.length > 0) {
        await this.records.commit({
          blocks: lost,
          applyRefs: [],
          headChanges: [{ name: head.name, enqueue: lost.map((block) => block.id) }],
        })
      }
      const reconciled = await this.reconcileStop(head.name, exits)
      const terminalized = await this.terminalize(head.name)
      const current = await this.records.snapshot()
      const recovered = await this.records.getHead(current, head.name)
      if (recovered !== undefined && recovered.status === 'open' && (reconciled || terminalized || lost.length > 0 || recovered.inputQueue.length > 0 || needsContinuation(path))) {
        this.schedule(head.name)
      }
    }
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
    await this.reader.loadTargets(view, prefix, selected, window, known)
    const media = await this.reader.media(view, selected, prefix, basePath)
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
      for (const candidate of output.calls) {
        const attempts = failureStreak(basePath, candidate)
        invariant(attempts < 2, 'repeated_tool_fault', {
          tool: candidate.name,
          attempts,
          instruction: 'The same unchanged call already failed twice. Change its input or choose another operation before retrying.',
        })
      }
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
    this.reschedule(name)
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
          active: (process) => this.processes.has(process),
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
            if (this.processes.hasPersistent(headName(call.input.head))) throw new BerryError('head_has_active_process')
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
      const changes = composeChanges(sourceChange, effect.headChanges ?? [])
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
        if (change.create !== undefined || (change.enqueue?.length ?? 0) > 0) this.reschedule(change.name)
      }
      if (typeof effect.result.process === 'string') {
        const id = processIdValue(effect.result.process)
        this.processes.ready(id)
        this.schedule(source)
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
      materialize: (id: BlockId) => this.reader.materialize(view, id),
      program: async (id: BlockId) => this.reader.program(view, await view.requireBlock(id)),
      exec: (program: Bytes, args: readonly string[]) => this.processes.start(head.name, callBlock.id, program, args, true),
      stdin: (process: ProcessId, bytes: Bytes) => this.processes.write(process, bytes, signal),
      stop: (process: ProcessId) => this.processes.stop(process),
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
    const program = await this.reader.program(view, implementation)
    const id = await this.processes.start(source, callBlock.id, program, [], false)
    try {
      const input = canonicalBytes(call.input)
      let written: number
      try {
        written = await this.processes.write(id, input, signal)
      } catch {
        throw new IndeterminateError('user_tool_input_uncertain')
      }
      if (written !== input.byteLength) throw new IndeterminateError('partial_user_tool_input', { written })
      try {
        await this.processes.closeInput(id)
      } catch {
        throw new IndeterminateError('user_tool_input_close_uncertain')
      }
      const terminal = await this.processes.wait(id, signal)
      if (terminal.kind === 'lost') throw new IndeterminateError('user_process_lost')
      const audit = this.processes.audit(id)
      if (terminal.code !== 0 || terminal.signal !== null) throw new ToolFailure('user_process_failed', audit.outputs, audit.records)
      return Object.freeze({
        result: { parts: audit.outputs.map((block) => ({ kind: 'block', block })) },
        attachments: audit.records,
      })
    } catch (error) {
      await this.processes.stop(id).catch(() => undefined)
      if (signal.aborted) throw new IndeterminateError('user_process_interrupted')
      throw error
    } finally {
      this.processes.release(id)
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
    const changes = composeChanges({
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
      const pair = bindingPair(binding, this.source, tip)
      blocks.push(...pair.blocks)
      tip = pair.result.id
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

  private async cancelToolHead(name: HeadName): Promise<void> {
    await this.fence(name).catch(() => undefined)
    await this.processes.stopHead(name)
    await this.terminalize(name).catch(() => undefined)
    const snapshot = await this.records.snapshot()
    const head = await this.records.getHead(snapshot, name)
    if (head !== undefined && head.status === 'open') {
      await this.records.commit({ blocks: [], applyRefs: [], headChanges: [{ name, close: true }] }).catch(() => undefined)
    }
    this.aborts.get(name)?.abort()
  }

  private async terminalize(name: HeadName): Promise<boolean> {
    const snapshot = await this.records.snapshot()
    const head = await this.records.getHead(snapshot, name)
    if (head === undefined || head.status !== 'open') return false
    const path = await trajectory((id) => this.records.getBlock(snapshot, id), head.tip)
    const pending = unfinishedCalls(path)
    if (pending.length === 0) return false
    const results = terminalResults(pending, head.tip, this.source, 'interrupted', (tool) => this.uncertain(tool))
    await this.records.commit({
      blocks: results,
      applyRefs: [],
      headChanges: [{
        name,
        advance: { expectedTip: head.tip, expectedEpoch: head.epoch, nextTip: results.at(-1)!.id, dequeueCount: 0 },
      }],
    })
    return true
  }

  private async reconcileStop(name: HeadName, exits: ReadonlyMap<ProcessId, BlockId>): Promise<boolean> {
    const snapshot = await this.records.snapshot()
    const head = await this.records.getHead(snapshot, name)
    if (head === undefined || head.status !== 'open') return false
    const path = await trajectory((id) => this.records.getBlock(snapshot, id), head.tip)
    const callBlock = unfinishedCalls(path)[0]
    if (callBlock === undefined) return false
    const call = decodeMessage(callBlock.payload)
    if (call.role !== 'tool_call' || call.tool !== 'sys_stop' || call.targets === null || !isRecord(call.input)) return false
    if (typeof call.input.process !== 'string') return false
    const process = processIdValue(call.input.process)
    const exit = exits.get(process)
    if (exit === undefined) return false
    const result = createMessageBlock(decodeMessage({
      role: 'tool_result',
      call: callBlock.id,
      status: 'ok',
      stopped: process,
    }), this.source, head.tip, [exit])
    await this.records.commit({
      blocks: [result],
      applyRefs: [],
      headChanges: [{
        name,
        advance: {
          expectedTip: head.tip,
          expectedEpoch: head.epoch,
          nextTip: result.id,
          dequeueCount: 0,
        },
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
    const pending = unfinishedCalls(path)
    if (pending.length === 0) return effect

    const terminal = terminalResults(pending, head.tip, this.source, 'head_closed', (tool) => this.uncertain(tool))
    const blocks = [...effect.blocks ?? [], ...terminal]
    const changes = (effect.headChanges ?? []).filter((change) => change.name !== name)
    changes.push({
      name,
      advance: { expectedTip: head.tip, expectedEpoch: head.epoch, nextTip: terminal.at(-1)!.id, dequeueCount: 0 },
      close: true,
    })
    return Object.freeze({ ...effect, blocks: Object.freeze(blocks), headChanges: Object.freeze(changes) })
  }

  private uncertain(tool: ToolName): boolean {
    return tool === 'sys_exec' || tool === 'sys_stdin' || tool === 'sys_stop' || this.table.get(tool) === undefined
  }
}
