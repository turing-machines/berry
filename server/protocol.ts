import {jsonCodec, type Json} from '../machine/memory/json.ts'
import type {Call, Outcome, OutcomeReference, Target} from '../machine/control/call.ts'
import type {ExecutionDetails} from '../machine/control/execution.ts'
import type {Installation, InstallationSelection, InstallationReview, CompositionDescription, CompositionRequirements} from '../machine/installations.ts'
import type {PackageDefinition, AgentDeclarations} from '../machine/package.ts'
import {isAgentWelcome, type AgentWelcome} from '../machine/agent-welcome.ts'
import {isIcons, type Icon} from '../machine/icon.ts'
import type {PortRecord} from '../machine/ports/port.ts'
import type {SessionOpening} from '../machine/agents.ts'

// Published HTTP values. Internal method return types do not define this wire
// contract. The server projects these values; clients validate before observing.
export type {InstallationSelection, InstallationReview, Target}
export type ExecutionState = 'running' | 'idle' | Outcome['status']
export type Execution = ExecutionDetails & Readonly<{status: ExecutionState}>
export type ExecutionStatus = Readonly<{id: string; threadId: string; sessionId: string; status: ExecutionState; closed?: true;
  outcome: Outcome | null; waitingInput: boolean; portCursor: number;
  port?: Readonly<{input: boolean; output: boolean}>;
  calls: readonly Readonly<{id: string; target: Target | null}>[]; previousExecutionId?: string}>
export type Agent = Readonly<{id: string; target: string; name: string; title?: string; description: string;
  welcome?: AgentWelcome; icons?: readonly Icon[];
  conversation: boolean; acceptsEmptyInput?: boolean; available: boolean; preparing?: true; reason?: string;
  executionId?: string; sessionId?: string; selection?: InstallationSelection}>
// A thread of a session: its primary thread is the session itself, which adds
// how it was opened; a spawned thread names the thread that spawned it.
export type Thread = Readonly<{id: string; sessionId: string; parentThreadId?: string; target: string; name: string; title?: string; description: string;
  welcome?: AgentWelcome; icons?: readonly Icon[];
  agentId?: string; executionId: string; conversation: boolean; available: boolean; preparing?: true; reason?: string;
  startedAt: number; updatedAt: number; revision: number; preview: string; acceptsInput: boolean; opening?: SessionOpening;
  status: 'running' | 'idle' | 'terminated' | 'unknown'; outcome: Outcome | null; waitingInput: boolean; closed?: true;
  threads: readonly Omit<Thread, 'threads'>[]}>
export type Session = Thread & Readonly<{opening: SessionOpening}>
export type Home = Readonly<{agentId?: string; installation?: string; sessionId?: string}>
export type PendingInstallation = Readonly<{id: string; version: number; reason: string;
  agents: readonly Readonly<{id: string; name: string; title: string; description: string; icons?: readonly Icon[]}>[]}>
export type PendingAgent = PendingInstallation['agents'][number] & Readonly<{pending: true; available: false; installation: string; version: number; reason: string}>
export type MachineInfo = Readonly<{machineId: string; generation: number; resettable: boolean; initializing?: true;
  revision?: number; entry?: string; home?: Home; agents: readonly Agent[]; pending?: readonly PendingInstallation[]; executionId?: string; resources?: readonly string[]}>
// The work a live change must account for, and whether shutdown would find
// the machine idle now. Finished executions, whatever their outcome, are absent.
export type MachineWork = Readonly<{revision: number; idle: boolean; unresolvedCalls: number;
  executions: readonly Readonly<{id: string; status: ExecutionState; waitingInput: boolean; unresolved: number}>[];
  outstandingUsageReceipts: readonly Readonly<{key: string; version: number; connection: string;
    call: Readonly<{id: string; execution: string; name: string | null; dispatched: boolean; outcome: OutcomeReference | null}> | null}>[]}>
// The address of the commit ending `revision` identifies the generation's
// History through it; a later identity at that revision proves it retained.
export type HistoryIdentity = Readonly<{machineId: string; generation: number; revision: number; head: string}>
export type MessageRecord = Omit<PortRecord, 'content'> & Readonly<{at: number; content: Json}>
export type OutputSource = Readonly<{executionId: string; recordId: string}>
export type Page = Readonly<{records: readonly MessageRecord[]; cursor: number; more: boolean; outcome: Outcome | null}>
export type HistoryPage = Readonly<{records: readonly (MessageRecord & Readonly<{executionId: string; position: number}>)[];
  start: number; end: number; total: number; cursor: number; more: boolean; partial: boolean; execution: ExecutionStatus;
  receipt?: Readonly<{executionId: string; sequence: number; content: string}> | null}>
export type Observation = Readonly<{executionId: string; entry: string; input?: Json; output?: Json;
  position?: Readonly<{target: Target; input: string | null; offset: number}>;
  status: ExecutionState; outcome: Outcome | null; waitingInput: boolean; cursor: number; more: boolean;
  calls: readonly Readonly<{executionId: string; parentCallId: string | null; id: string; name: string | null; title?: string;
    kind: 'tool' | 'step' | null; childId: string | null; rejected?: true; async?: true; recoveries?: number; attempts?: readonly {id: string; operation: string; at: number; outcome: Outcome}[]; retry?: Call['retry'];
    status: 'running' | 'pending' | Outcome['status']; args?: Json; outcome?: Outcome;
    progress?: Readonly<{sequence: number; content: Json}>;
    usage?: Readonly<{input_tokens: number | null; output_tokens: number | null; reasoning_tokens: number | null}>}>[]}>
export type Preparation = Readonly<{root: string; installation: Installation; description: CompositionDescription;
  agents: AgentDeclarations; package?: PackageDefinition; available: boolean; preparing?: true; reason?: string}>
export type BundleInspection = Readonly<{root: string; package: PackageDefinition; permissions: CompositionRequirements['permissions']; problems: readonly string[];
  exports?: readonly string[]; requirements?: CompositionRequirements['requirements']}>
export type UnresolvedCall = Readonly<{executionId: string; call: Call; inFlight: boolean}>

export const {immutable, parse} = jsonCodec()
export type Reader<T> = (value: unknown) => T

export function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid ${label}`)
  return value as Record<string, unknown>
}
const string = (value: unknown): value is string => typeof value === 'string'
const id = (value: unknown): value is string => string(value) && value.length > 0 && value.length <= 1024
const integer = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0
const optional = (value: unknown, check: (value: unknown) => boolean) => value === undefined || check(value)
const states: readonly string[] = ['running', 'idle', 'completed', 'failed', 'cancelled', 'deadline', 'unknown']
const outcome = (value: unknown) => value === null || !!value && typeof value === 'object' && !Array.isArray(value)
  && ['completed', 'failed', 'cancelled', 'deadline', 'unknown'].includes(String((value as Record<string, unknown>).status))
  && Object.hasOwn(value, 'content')

function selection(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const item = value as Record<string, unknown>
  return id(item.id) && integer(item.version) && (item.root === null || id(item.root)) && optional(item.preparation, id)
    && !(item.root === null && item.preparation !== undefined)
    && optional(item.permissions, value => Array.isArray(value) && value.length <= 4096 && value.every(id)
      && new Set(value).size === value.length && item.preparation === undefined && item.root !== null)
}
export function readInstallations(value: unknown): readonly InstallationSelection[] {
  const item = record(value, 'installation selections')
  if (!Array.isArray(item.selections) || item.selections.length > 16384 || !item.selections.every(selection)
    || new Set(item.selections.map(value => value.id)).size !== item.selections.length) throw new Error('Invalid installation selections')
  return immutable(item.selections) as readonly InstallationSelection[]
}
function agent(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const item = value as Record<string, unknown>
  return id(item.id) && id(item.target) && id(item.name) && string(item.description) && optional(item.title, string)
    && optional(item.welcome, isAgentWelcome) && optional(item.icons, isIcons)
    && typeof item.conversation === 'boolean' && typeof item.available === 'boolean'
    && optional(item.preparing, value => value === true) && !(item.preparing && item.available)
    && optional(item.acceptsEmptyInput, value => typeof value === 'boolean') && optional(item.reason, string)
    && optional(item.executionId, id) && optional(item.sessionId, id) && optional(item.selection, selection)
}

export function readMachineInfo(value: unknown): MachineInfo {
  const item = record(value, 'machine observation')
  if (!id(item.machineId) || !integer(item.generation) || typeof item.resettable !== 'boolean'
    || !optional(item.revision, integer) || !optional(item.entry, id) || !optional(item.executionId, id)
    || !optional(item.initializing, value => value === true)) throw new Error('Invalid machine lifecycle')
  if (!Array.isArray(item.agents) || item.agents.length > 16384 || !item.agents.every(agent)
    || new Set(item.agents.map(value => value.id)).size !== item.agents.length) throw new Error('Invalid agent listing')
  if (item.pending !== undefined) {
    if (!Array.isArray(item.pending) || item.pending.length > 16384) throw new Error('Invalid pending installations')
    const identities = new Set<string>(item.agents.map(agent => agent.id)), installations = new Set<string>()
    for (const value of item.pending) {
      const pending = record(value, 'pending installation')
      if (!id(pending.id) || installations.has(pending.id) || !integer(pending.version) || !string(pending.reason) || !Array.isArray(pending.agents)
        || pending.agents.length > 16384) throw new Error('Invalid pending installation')
      installations.add(pending.id)
      for (const value of pending.agents) {
        const entry = record(value, 'pending agent')
        if (![entry.id, entry.name, entry.title].every(id) || !string(entry.description) || !optional(entry.icons, isIcons)
          || identities.has(entry.id as string)) throw new Error('Invalid pending agent')
        identities.add(entry.id as string)
      }
    }
  }
  if (item.resources !== undefined && (!Array.isArray(item.resources) || item.resources.length > 16384
    || !item.resources.every(id) || new Set(item.resources).size !== item.resources.length)) throw new Error('Invalid machine resources')
  if (item.home !== undefined) {
    const home = record(item.home, 'Home observation')
    if (!optional(home.agentId, id) || !optional(home.installation, id) || !optional(home.sessionId, id)) throw new Error('Invalid Home identity')
  }
  return immutable(item) as MachineInfo
}

const openings = ['startup', 'conversation', 'session', 'delegation', 'schedule']
function validThread(value: unknown, nested = false): boolean {
  const item = record(value, 'thread')
  return agent(item) && id(item.executionId) && id(item.sessionId) && optional(item.parentThreadId, id) && optional(item.agentId, id) && string(item.preview)
    && integer(item.startedAt) && integer(item.updatedAt) && integer(item.revision)
    && typeof item.acceptsInput === 'boolean' && typeof item.waitingInput === 'boolean' && outcome(item.outcome)
    && ['running', 'idle', 'terminated', 'unknown'].includes(String(item.status)) && (item.closed === undefined || item.closed === true)
    && (item.opening === undefined || openings.includes(String(item.opening))) && (item.parentThreadId === undefined) === (item.id === item.sessionId)
    && (nested ? item.threads === undefined : Array.isArray(item.threads) && item.threads.length <= 4096 && item.threads.every(child => validThread(child, true)))
}

export function readThread(value: unknown): Thread {
  if (!validThread(value)) throw new Error('Invalid thread')
  return immutable(value) as Thread
}

export function readSessions(value: unknown): Readonly<{items: readonly Session[]; cursor: number; more: boolean}> {
  const page = record(value, 'session page')
  if (!Array.isArray(page.items) || page.items.length > 128 || !integer(page.cursor) || typeof page.more !== 'boolean') throw new Error('Invalid session listing')
  if (page.items.some(item => !validThread(item) || item.id !== item.sessionId || !openings.includes(String(item.opening)))) throw new Error('Invalid session listing')
  if (new Set(page.items.map(item => item.id)).size !== page.items.length) throw new Error('Duplicate session identity')
  return immutable(page) as Readonly<{items: readonly Session[]; cursor: number; more: boolean}>
}

export function readExecutionStatus(value: unknown): ExecutionStatus {
  const item = record(value, 'execution status')
  if (item.port !== undefined) {
    const port = record(item.port, 'execution port')
    if (typeof port.input !== 'boolean' || typeof port.output !== 'boolean') throw new Error('Invalid execution port')
  }
  if (!id(item.id) || !id(item.threadId) || !id(item.sessionId) || !states.includes(String(item.status)) || !outcome(item.outcome)
    || item.closed !== undefined && item.closed !== true
    || typeof item.waitingInput !== 'boolean' || !integer(item.portCursor) || !optional(item.previousExecutionId, id)
    || !Array.isArray(item.calls) || item.calls.length > 16 || item.calls.some(call => !call || !id(call.id)
      || call.target !== null && (!call.target || !id(call.target.id) || !id(call.target.version)
        || !['tool', 'step'].includes(call.target.kind) || !call.target.definition || !id(call.target.definition.name)))) throw new Error('Invalid execution status')
  return immutable(item) as ExecutionStatus
}

function readRecords(value: unknown): readonly MessageRecord[] {
  if (!Array.isArray(value) || value.length > 128 || value.some(item => !item || !id(item.id) || !integer(item.at)
    || !integer(item.sequence) || item.sequence < 1 || !['input', 'output'].includes(item.direction)
    || !['message', 'progress'].includes(item.kind) || !Object.hasOwn(item, 'content')
    || item.direction === 'input' && item.kind !== 'message')) throw new Error('Invalid port records')
  for (const item of value) {
    if (!optional(item.correlation, id)) throw new Error('Invalid message correlation')
    if (item.source !== undefined) {
      const source = record(item.source, 'message source')
      if ('schedule' in source
        ? Object.keys(source).length !== 2 || typeof source.schedule !== 'string' || !/^schedule:[a-f0-9]{64}$/.test(source.schedule) || !integer(source.at)
        : 'endpoint' in source ? Object.keys(source).length !== 1 || !id(source.endpoint)
        : Object.keys(source).some(key => !['execution', 'thread', 'call', 'surface', 'forwarded'].includes(key)) || !id(source.execution) || !id(source.thread) || !id(source.call)
          || 'surface' in source && !id(source.surface) || 'forwarded' in source && !id(source.forwarded)) throw new Error('Invalid message source')
    }
  }
  return value
}

export function readObservation(value: unknown): Observation {
  const item = record(value, 'execution observation')
  if (!id(item.executionId) || !id(item.entry) || !states.includes(String(item.status)) || !outcome(item.outcome)
    || typeof item.waitingInput !== 'boolean' || !integer(item.cursor) || typeof item.more !== 'boolean'
    || !Array.isArray(item.calls) || item.calls.length > 128) throw new Error('Invalid execution observation')
  for (const value of item.calls) {
    const call = record(value, 'observed call')
    if (!id(call.id) || !id(call.executionId) || call.parentCallId !== null && !id(call.parentCallId)
      || call.childId !== null && !id(call.childId) || call.name !== null && !string(call.name)
      || !optional(call.title, value => string(value) && value.trim().length > 0 && value.length <= 256)
      || call.kind !== null && !['tool', 'step'].includes(String(call.kind))
      || !['pending', ...states.filter(value => value !== 'idle')].includes(String(call.status))
      || !optional(call.recoveries, integer) || !optional(call.outcome, outcome)) throw new Error('Invalid observed call')
    if (call.attempts !== undefined && (!Array.isArray(call.attempts) || call.attempts.length > 5
      || call.attempts.some(item => !item || !id(item.id) || !id(item.operation) || !integer(item.at)
        || !outcome(item.outcome) || item.outcome?.status !== 'failed'))) throw new Error('Invalid resource attempts')
    if (call.retry !== undefined) {
      const retry = record(call.retry, 'resource retry')
      if (!integer(retry.at) || !integer(retry.delay_ms) || !id(retry.operation)
        || retry.mode !== undefined && retry.mode !== 'recover') throw new Error('Invalid resource retry')
    }
    if (call.progress !== undefined) {
      const progress = record(call.progress, 'call progress')
      if (!integer(progress.sequence) || !Object.hasOwn(progress, 'content')) throw new Error('Invalid call progress')
    }
    if (call.usage !== undefined) {
      const usage = record(call.usage, 'call usage')
      if (!['input_tokens', 'output_tokens', 'reasoning_tokens'].every(key => usage[key] === null || integer(usage[key]))) throw new Error('Invalid call usage')
    }
  }
  return immutable(item) as Observation
}

export function readPage(value: unknown): Page {
  const item = record(value, 'port page'), records = readRecords(item.records)
  if (!integer(item.cursor) || typeof item.more !== 'boolean' || !outcome(item.outcome)
    || records.some((record, index) => record.sequence !== Number(item.cursor) - records.length + index + 1)) throw new Error('Invalid port page')
  return immutable(item) as Page
}

export function readHistoryPage(value: unknown): HistoryPage {
  const item = record(value, 'conversation history page'), records = readRecords(item.records)
  readExecutionStatus(item.execution)
  const {start, end, cursor, total} = item
  if (!integer(start) || !integer(end) || !integer(cursor) || !integer(total) || start > cursor || cursor > end || end > total
    || item.more !== (cursor < end) || item.more && cursor <= start || typeof item.partial !== 'boolean'
    || records.length !== cursor - start || records.some((record, index) => {
      const located = record as MessageRecord & {position?: unknown; executionId?: unknown}
      return located.position !== start + index || !id(located.executionId)
    })) throw new Error('Invalid conversation history page')
  if (item.receipt != null) {
    const receipt = record(item.receipt, 'input receipt')
    if (!id(receipt.executionId) || !integer(receipt.sequence) || receipt.sequence < 1 || !id(receipt.content)) throw new Error('Invalid input receipt')
  }
  return immutable(item) as HistoryPage
}
