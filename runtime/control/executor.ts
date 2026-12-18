import type {Logger} from '../../utils/log.ts'
import type {Content} from '../memory/content.ts'
import type {CompactionConfig} from '../config.ts'
import type {ByteSource, FileMetadata, FilePart, FileReader} from '../memory/file.ts'
import type {Reference} from '../memory/reference.ts'
import type {Value} from '../memory/value.ts'
import type {Message} from '../io/message.ts'
import type {Outcome} from './outcome.ts'
import type {Continuation, Suspension, Suspended, Resumption} from './call/suspension.ts'
import type {ChildAccess} from './call/child-access.ts'
import type {StateDecision, StateOperation} from '../history/state.ts'
import type {Operation, ContractDefinition, PackageOrigin} from '../linking/contract.ts'
import type {ProgressPhase, RetryMode} from './call/notices.ts'

export interface SessionResource<T = void> {
  open(session: string, signal: AbortSignal): Promise<T>
  close(session: string, value: T | undefined, signal: AbortSignal): Promise<void>
}

// A facility may inspect the original call's imports, identity and context.
export type CallerGrant = Readonly<{
  identity: string
  linkage: Readonly<{root: string; imports: Readonly<Record<string, string>>}>
  observe?(query: Value, parent?: true): Promise<Value>
  resolve(name: string): Readonly<{id: string; validate(input: Value): void}>
}>

// The executor receives capabilities, not an engine entity or an arbitrary-ID
// lookup. Detailed state observation remains at the owning Session boundary.
export type CallHandle = Readonly<{
  id: string
  wait(): Promise<Outcome>
  // Reader cancellation stops observation only. The invoking body's lifetime
  // still bounds every read, and EOF does not establish a successful outcome.
  read(signal: AbortSignal): Promise<Message>
}>

// Reading an original file lends no retention or dispatch authority. Outcome
// inspection receives the original attribution and may read the binding's
// scoped Session State to authenticate a receipt accepted before dispatch.
export type FileAccess = Readonly<{open(ref: string, signal: AbortSignal): Promise<FileReader>}>
type CallIdentity = Readonly<{attempt: number; sessionId: string; threadId: string; packageOrigin?: PackageOrigin}>
export type OriginalCall = CallIdentity & Readonly<{content: FileAccess;
  readState?(key: string): Promise<Value>}>

// Control journals retry timing so a fresh attempt can wait out backpressure cleanly.
export type Refusal = Readonly<{retryAt: number; failure: Value; reason?: string; retryMode?: RetryMode}>

export type ForkState = Readonly<{snapshot: Value; exact: boolean}>

// Capabilities and operands of one admitted execution, scoped to its lifetime.
export type InvocationContext = CallIdentity & Readonly<{scope?: string; id: string; parentId?: string; remainingCalls: number; now: number; deadline: number; remainingTimeMs: number;
  log?: Pick<Logger, 'emit'>;
  sessionConfig?: Readonly<Record<string, Value>>;
  config?: Readonly<Record<string, Value>>;
  fork?: ForkState;
  body: Content; input: Value; signal: AbortSignal; valueBytes: number; continuation: Continuation | null; resumption: Resumption | null; compaction: CompactionConfig;
  // The accepted contract is immutable evidence for the body, not another
  // declaration. Control still validates the final outcome at acceptance.
  contract: Required<ContractDefinition>;
  ownedState?: (key: string, decide: StateDecision) => Promise<Value>;
  callerGrant?: CallerGrant;
  // A native supplier selected at dispatch shares the session's acquisition
  // and cleanup boundary with resources known at linkage time.
  use?<T>(resource: SessionResource<T>): Promise<T>;
  // Read only this body's captured content closure while its activation is
  // open. Another binding, package export or known hash grants no access.
  content: FileAccess & Readonly<{
    read(ref: string): Content
    // These address explicit execution operands. Open never lends creation
    // authority or treats executable bundle bytes as a user attachment.
    resolve(ref: string): Promise<Value>
    retain(value: Value): Promise<Reference>
    retain(source: ByteSource, metadata: FileMetadata, signal: AbortSignal): Promise<FilePart>
  }>;
  // Admission returns a capability for this child in the same Thread. Output
  // consumption and completion are separate; neither starts another Call.
  // Calls, spawned roots, descriptions and explicit delegated permissions use
  // this body's captured import names. Host admission uses exact identities.
  call(target: string, input: Value, access?: ChildAccess): Promise<CallHandle>;
  // A settled child can still have unread output. The caller decides whether
  // observing its outcome must wait for that output to drain.
  completed(id: string, mode: 'drained' | 'settled'): Outcome | null;
  // Inspect selected bindings within this invocation's authority. Description
  // does not reserve access; admission still checks the actual child call.
  operation: Readonly<{linkage: string; list(bindings?: readonly string[]): readonly Operation[]}>;
  // One outstanding delay per Call; its deadline uses the supplied Clock.
  // Awaiting this capability keeps a native stack, not a recovery checkpoint.
  timer: Readonly<{delay(ms: number): Promise<void>}>;
  // Admission selects these endpoints. Returning a value does not write to the output port.
  // A write waits for capacity and acceptance. Only one write may be pending;
  // both directions follow Call cancellation. Stream end is not an outcome.
  readonly pendingInput: boolean;
  progress?(update: Readonly<{phase: ProgressPhase; bytes?: number; detail?: string}>): void;
  // Ephemeral text deltas for live observers; never writes to History.
  stream?(delta: string): void;
  io: Readonly<{read(): Promise<Message>; write(value: Value): Promise<void>
    // Only messages consumed by this Call with a replaying read are addressable.
    previous?: Readonly<{length: number; read(index: number): Promise<Value>}>
  }>}>

export type ToolOutcomePage = Readonly<{items: readonly {call: string; input: Value; status: Outcome['status']}[]; next: string | null}>

// A kernel wait's immutable operation already defines its proposal. Extension
// executors declare the same guarantee explicitly in their captured binding.
export const intrinsicWait = Symbol('intrinsic wait')

export interface Executor {
  // This executor can only return a proposal. No external effect can occur
  // before its returned wait is admitted, including while restoring a body.
  readonly proposalsOnly?: true | typeof intrinsicWait
  // Pure read-only observation: performs no external mutation, state write,
  // content retention, or child admission. Control omits the pre-dispatch
  // running barrier and treats crashes or failures as definite, never unknown.
  readonly observation?: true
  // The host pins a selected worker independently of the authored language.
  readonly implementation?: string
  // Only the trusted host supplies this owner. Authored code and invocation
  // arguments cannot choose another binding's private Session State.
  readonly stateScope?: string
  // Passive validation of captured body semantics and local imports. Linking
  // checks the complete selected closure before any admission or activation.
  // This must not acquire resources, import native modules or perform I/O.
  // Executors with no body requirements may omit it; invocation arguments and
  // dynamic authority still pass their own acceptance checks.
  validate?(body: Content, imports: readonly string[]): void
  // Public callable imports may be a subset of the dependencies needed by an interpreter.
  tools?(body: Content): readonly string[]
  // Only a host-selected reader receives its caller's admission snapshot.
  readonly readsCaller?: true
  // Select the replayable prefix before Control delegates its content and journals admission.
  fork?(source: ForkState, turns?: number): ForkState
  // Only an exact fork may read a receipt retained in its selected prefix.
  forkResult?(snapshot: Value, id: string): boolean
  // Extract an immutable context snapshot at a clean turn boundary for ChildAccess.fork.
  snapshot?(body: Content, input: Value, continuation: Continuation | null, pendingInput?: readonly Value[]): Value | null
  // The caller's executor projects public facts from that snapshot.
  observe?(body: Content, input: Value, position: Continuation | null, query: Value,
    outcome: (id: string, tools?: readonly string[], privateImports?: readonly string[]) => Outcome | null,
    list: (binding: string, before: string | undefined, privateImports: readonly string[]) => ToolOutcomePage): Value
  // A body may project evidence from its last accepted suspension into an
  // interrupted outcome. This synchronous read cannot execute or resume work.
  interruption?(body: Content, suspended: Suspended, outcome: (id: string, tools: readonly string[], privateImports: readonly string[]) => Outcome | null): Value
  // Optional authoritative observation of this original invocation after loss.
  // This must never invoke/retry the effect. Null means no confirmed outcome,
  // not proof of nonexecution. The implementation owns its query resources and
  // honors cancellation; recovery bounds it by the Call's cleanup allowance.
  // Supply the accepted argument so a retained external reply can be decoded
  // against its original schema and tools without granting execution capabilities.
  lookup?(callId: string, input: Value, signal: AbortSignal, original: OriginalCall): Promise<Outcome | null>
  // Only this implementation interprets the body and owns its external effects.
  // Throwing after dispatch cannot establish whether those effects occurred.
  execute(ctx: InvocationContext):
      Promise<Outcome | Refusal | Suspension | Readonly<{state: StateOperation}>>
  // Returning a continuation relinquishes the current body. The next execute
  // receives the captured position/data and the accepted input, timer firing or
  // original child outcome on the same Call. It does not restart the entry point.
  // Native waits and children admitted through live handles must settle before
  // this boundary. Explicit call.start children retain their own Calls and can
  // progress while the body waits, then be joined by call.wait.
  // A returned suspension confirms release of this body's native uses; only
  // its captured values remain necessary. A live use that cannot be released
  // pins the native invocation instead of claiming a recoverable suspension.
  // Call always joins execute. Supply release only for native uses that require
  // independent cleanup. The lifetime is the exact signal passed to execute.
  // Durable call IDs can coincide in different Histories sharing this binding.
  // The separate cleanup signal bounds the join after the lifetime is aborted.
  // The captured input selects the same resource as the original execution.
  release?(lifetime: AbortSignal, signal: AbortSignal, input: Value): Promise<void>
  // A supplier may leave a bounded external resource in this Session's custody.
  // Final release uses the original admission, even after checkpoint recovery.
  // A custodian with its own durable identities may verify a historical binding for cleanup.
  restoreRelease?(bodyRef: string): Executor['releaseRetained']
  releaseRetained?(call: Readonly<{id: string; sessionId: string; threadId: string; input: Value; outcome: Outcome | null; sessionEnded: boolean; threadEnded?: boolean}>, signal: AbortSignal): Promise<void> | undefined
}
