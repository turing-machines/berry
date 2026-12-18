import {Compaction, cursorSchema, type Cursor} from '../context/compaction.ts'
import {Context} from '../context/context.ts'
import {contextOperation} from '../context/read.ts'
import {observeContext, projectResult} from '../context/page.ts'
import type {Executor, InvocationContext} from '../control/executor.ts'
import {failure} from '../control/outcome.ts'
import {messageSchema} from '../io/message.ts'
import {Contract} from '../linking/contract.ts'
import {InvalidCallInput} from '../linking/invalid-call-input.ts'
import type {Content} from '../memory/content.ts'
import type {Value} from '../memory/value.ts'
import {modelBindingSlot} from '../models/config.ts'
import {epochStateSchema, type EpochState} from '../models/epoch.ts'
import {inputOverflow, invalidOutputSchema, unofferedTool, type Pressure} from '../models/generation-result.ts'
import type {GenerationInput} from '../models/generation.ts'
import {finalAnswerOnly, responseCorrection, turnObservationProperties, type TurnObservation} from '../models/turn-observation.ts'
import {canReopenFiles, unavailableTool, type CompletedToolResult} from '../models/tool-result.ts'
import {detectLoop, portableTurn, publicTurn, toolProgress, turnSchema, type Turn} from '../models/turn.ts'
import {isObject, sameValue} from '../../utils/object.ts'
import type {RoutineSpec} from './spec.ts'

type Prefix = Readonly<{
  turns: readonly Turn[]
  epoch?: EpochState
  portable?: number
  lastConfig?: Readonly<Record<string, Value>>
}>

type Recovery = Readonly<{pressure: Pressure; summary: boolean; bytes?: number; limit?: number}>
type State = Prefix & TurnObservation & Readonly<{cursor?: Cursor; rootInput?: Value; recovery?: Recovery}>
type Snapshot = Prefix & Pick<TurnObservation, 'userInput'> & Readonly<{input: Value}>

const prefixProperties = {
  turns: {type: 'array', items: turnSchema},
  epoch: epochStateSchema,
  portable: {type: 'integer', minimum: 0},
  lastConfig: {type: 'object'},
} as const

const stateContract = new Contract({input: {
  type: 'object', additionalProperties: false, required: ['turns', 'notifications'],
  properties: {...prefixProperties, ...turnObservationProperties, cursor: cursorSchema, rootInput: {},
    recovery: {type: 'object', additionalProperties: false, required: ['pressure', 'summary'], properties: {
      pressure: {enum: ['bytes', 'tokens']}, summary: {type: 'boolean'}, bytes: {type: 'integer', minimum: 0}, limit: {type: 'integer', minimum: 1},
    }}},
}}, 65536)

const snapshotContract = new Contract({input: {
  type: 'object', additionalProperties: false, required: ['input', 'turns'],
  properties: {...prefixProperties, input: {}, userInput: turnObservationProperties.userInput},
}}, 65536)

function stringList(value: Value, field: string): readonly string[] {
  return isObject(value) && Array.isArray(value[field])
    ? value[field].filter((item): item is string => typeof item === 'string')
    : []
}

function publicToolsFromBody(body: Content): readonly string[] {
  return stringList(body.value, 'tools')
}

export function createGenerationExecutor(routine: Pick<RoutineSpec, 'instructions' | 'stream' | 'interactive' | 'config'>): Executor {
  const hidden = [modelBindingSlot] as const

  return {
    proposalsOnly: true,
    fork(source, limit) {
      snapshotContract.input(source.snapshot)
      const snap = source.snapshot as Snapshot
      const count = limit ?? snap.turns.length
      if (count > snap.turns.length || count < 1 && (limit !== undefined || !snap.epoch)) {
        throw new Error(`Fork turn prefix ${count} is outside source trajectory length ${snap.turns.length}`)
      }
      const turns = count === snap.turns.length ? snap.turns : snap.turns.slice(0, count)
      if (count < snap.turns.length && toolProgress(turns, [], snap.epoch?.pending).settled !== count)
        throw new Error('Fork prefix contains unfinished tool calls')
      const portable = snap.portable ?? 0
      if (source.exact && portable <= count) {
        if (count === snap.turns.length) return source
        const {userInput: _, ...selected} = snap
        return {exact: true, snapshot: {...selected, turns}}
      }
      // Changing provider state never moves the original input or an update.
      return {exact: false, snapshot: {input: snap.input, turns: turns.map(portableTurn), portable: count,
        ...(count === snap.turns.length && snap.userInput && {userInput: snap.userInput}), ...(snap.epoch && {epoch: snap.epoch})}}
    },
    forkResult(snapshot, id) {
      const {turns, epoch} = snapshot as Snapshot
      return turns.some(turn => turn.results.some(r => r.id === id && r.outcome !== null)
        || turn.notifications.some(r => r.id === id))
        || !!epoch?.ledger.some(entry => isObject(entry) && entry.call === id)
    },
    tools: publicToolsFromBody,

    snapshot(_body, input, continuation, pendingInput = []) {
      if (!continuation) return null
      const state = continuation.state as State
      stateContract.input(state)
      const {settled} = toolProgress(state.turns, [], state.epoch?.pending)
      // A required handoff can cover every turn, including the last tool effect.
      if (!settled && (!state.epoch || state.epoch.pending.length)) return null
      const turns = settled === state.turns.length ? state.turns : state.turns.slice(0, settled)
      const portable = Math.min(state.portable ?? 0, settled)
      // Input delivered after the settled prefix still belongs to this task.
      // It has no accepted model turn yet and must survive an interruption.
      const userInput = state.turns.slice(settled).flatMap(turn => turn.userInput ?? []).concat(state.userInput ?? [], pendingInput)
      return {
        input: state.rootInput !== undefined ? state.rootInput : input,
        ...(userInput.length && {userInput}),
        turns,
        ...(state.epoch && {epoch: state.epoch}),
        ...(portable > 0 && {portable}),
        ...(state.lastConfig && {lastConfig: state.lastConfig}),
      }
    },

    interruption(body, {continuation, wait}, outcome) {
      const state = continuation.state as State
      const tools = publicToolsFromBody(body)
      const context = new Context(state.turns, state.epoch, state.portable ?? 0)
      const current = context.turns.at(-1)
      const pending = wait.operation === 'call.batch' && current
        ? wait.ids.flatMap((id, index) => {
          const call = current.response.calls[current.results.length + index]
          return call ? [{id, binding: call.binding}] : []
        })
        : (wait.operation === 'call' || wait.operation === 'call.start') && context.pending
          ? [{id: wait.id, binding: context.pending.binding}] : []
      return context.interruption(id => outcome(id, tools, hidden), pending)
    },

    observe(body, input, position, query, outcome, list) {
      return observeContext(input, query, id => outcome(id, publicToolsFromBody(body), hidden), (name, before) => list(name, before, hidden), () => {
        if (!position) throw new Error('Caller context is unavailable')
        const state = position.state as State
        stateContract.input(state)
        return {input, epoch: state.epoch ?? null, portable: state.portable ?? 0, turns: state.turns.map(publicTurn), notifications: state.notifications}
      })
    },

    async execute(ctx: InvocationContext) {
      try {
        const state: State = ctx.continuation ? ctx.continuation.state as State : {turns: [], notifications: []}
        stateContract.input(state)
        const tools = ctx.operation.list()
        let context = new Context(state.turns, state.epoch, state.portable ?? 0)
        let rootInput: Value | undefined = state.rootInput
        let lastConfig: Readonly<Record<string, Value>> | undefined = state.lastConfig
        let batchComplete = false
        let notifications: readonly CompletedToolResult[] = []
        let cursor = state.cursor
        let userInput: readonly Value[] | undefined
        let overflow: Pressure | undefined
        let recovery = state.recovery
        let correction: TurnObservation['correction']

        // Initialize from an owned Call snapshot when ChildAccess.fork was admitted.
        if (!ctx.continuation && ctx.fork) {
          const snap = ctx.fork.snapshot as Snapshot
          context = new Context(snap.turns, snap.epoch, snap.portable)
          rootInput = snap.input
          lastConfig = snap.lastConfig
          userInput = ctx.input === null ? snap.userInput : [...snap.userInput ?? [], ctx.input]
        }

        const checkpoint = (observation: TurnObservation = {notifications, ...(userInput && {userInput})}): State => ({
          turns: context.turns,
          ...observation,
          ...(context.epoch && {epoch: context.epoch}),
          ...(context.portable > 0 && {portable: context.portable}),
          ...(cursor && {cursor}),
          ...(recovery && {recovery}),
          ...(rootInput !== undefined && {rootInput}),
          ...(lastConfig && {lastConfig}),
        })
        const position = ctx.continuation?.position
        // Every summary, including a retry or the next fragment, must leave
        // room for the generation that will use it.
        const canCompact = ctx.remainingCalls > 1 && ctx.remainingTimeMs > 0
        const polling = position === 'exchange' || position === 'finish'
        const completed = () => ({status: 'completed' as const, value: context.turns.at(-1)!.response.content})

        if (position === 'published') {
          if (ctx.resumption?.operation !== 'io.write') throw new Error('Interactive output boundary is unavailable')
          if (!context.pending && !context.outstanding.length)
            return {continuation: {position: 'idle', state: checkpoint()}, wait: {operation: 'io.read'}}
        } else if (position === 'idle') {
          if (ctx.resumption?.operation !== 'io.read') throw new Error('Interactive input boundary is unavailable')
          if (ctx.resumption.message.done) return completed()
          userInput = [ctx.resumption.message.value]
        } else if (polling || ctx.resumption?.operation === 'io.poll') {
          if (ctx.resumption?.operation !== 'io.poll') throw new Error('Interactive input boundary is unavailable')
          const {values} = ctx.resumption
          if (values.length) recovery = undefined
          if (position === 'finish' && !values.length) return completed()
          userInput = state.userInput && values.length ? [...state.userInput, ...values] : state.userInput ?? (values.length ? values : undefined)
          notifications = state.notifications
          correction = state.correction
        } else if (position === 'compact') {
          if (!cursor || ctx.resumption?.operation !== 'call') throw new Error('Invalid summary continuation')
          const {id, outcome} = ctx.resumption
          const result = new Compaction(context, routine.instructions, rootInput !== undefined ? rootInput : ctx.input).resume(cursor, id, outcome)
          if (result instanceof Context) {
            context = result
            cursor = undefined
          } else if ('status' in result) return result
          else if (canCompact) cursor = result
          else if (cursor.required) return outcome.status === 'completed'
            ? {status: 'failed', value: {error: 'context_length_exceeded', message: 'Insufficient budget to finish the context summary and resume generation.'}}
            : outcome
          else cursor = undefined
          notifications = state.notifications
          userInput = state.userInput
          correction = state.correction
        } else if (position === 'accepted') {
          if (ctx.resumption?.operation !== 'call.start' && ctx.resumption?.operation !== 'call.batch') throw new Error('Tool admission is unavailable')
          const ids = ctx.resumption.operation === 'call.batch' ? ctx.resumption.ids : [ctx.resumption.id]
          for (const id of ids) context = context.complete({id, outcome: null})
        } else if (position) {
          if (ctx.resumption?.operation !== 'call' && ctx.resumption?.operation !== 'call.wait')
            throw new Error('Generation child result is unavailable')
          const {id, outcome} = ctx.resumption
          if (position === 'generation' && outcome.status !== 'completed') {
            if (outcome.status !== 'failed' || !isObject(outcome.value)) return outcome
            const refusal = outcome.value
            userInput = state.userInput
            notifications = state.notifications
            overflow = inputOverflow(refusal.error)
            if (overflow) {
              // An input refusal never generated the requested correction.
              // Keep it pending while the summary owns its own retry.
              if (!ctx.remainingCalls || ctx.remainingTimeMs <= 0) return outcome
              if (typeof refusal.fixedBytes === 'number' && typeof refusal.limitBytes === 'number'
                && refusal.fixedBytes > refusal.limitBytes) return outcome
              const bytes = overflow === 'bytes' && typeof refusal.requestBytes === 'number' && Number.isSafeInteger(refusal.requestBytes)
                && refusal.requestBytes >= 0 ? refusal.requestBytes : undefined
              // Only compare refusals of the same pending generation. A remote
              // refusal may have no measurement. One required handoff already
              // covers the removable prefix in that case.
              if (recovery?.pressure === overflow && (bytes !== undefined && recovery.bytes !== undefined
                ? bytes >= recovery.bytes : recovery.summary)) {
                const message = typeof refusal.message === 'string' ? refusal.message : overflow === 'bytes'
                  ? 'The provider refused the request size.' : 'The model context window is full.'
                return {status: 'failed', value: {...refusal, message: message +
                  ' Context recovery did not resolve the refusal. Reduce the input or request fewer attachments before continuing.'}}
              }
              const limit = typeof refusal.limitBytes === 'number' && Number.isSafeInteger(refusal.limitBytes)
                && refusal.limitBytes > 0 ? refusal.limitBytes : undefined
              recovery = {pressure: overflow, summary: false, ...(bytes !== undefined && {bytes}), ...(limit && {limit})}
              correction = state.correction
            } else {
              if (state.correction || ctx.remainingCalls < 1 || ctx.remainingTimeMs <= 0 || context.outstanding.length !== notifications.length) return outcome
              correction = responseCorrection(refusal.error, refusal.message, routine.stream)
              if (!correction) return outcome
            }
          } else if (position === 'generation') {
            recovery = undefined
            context = context.accept(id, outcome.value, state)
            if (context.pending && finalAnswerOnly(state)) {
              return {status: 'failed', value: typeof state.correction === 'string'
                ? {error: invalidOutputSchema, message: state.correction}
                : {error: unofferedTool, message: 'The generation proposed a tool without enough calls to observe its result.'}}
            }
            const content = context.turns.at(-1)!.response.content
            const working = Boolean(context.pending || context.outstanding.length)
            if (!working && canReopenFiles(tools)) context = context.releaseObservedFiles()
            if (!routine.stream && (working ? content !== '' && content !== null : routine.interactive)) {
              return {continuation: {position: 'published', state: checkpoint()}, wait: {operation: 'io.write', value: content}}
            }
            if (!working) {
              if (routine.interactive) {
                return {continuation: {position: 'idle', state: checkpoint()}, wait: {operation: 'io.read'}}
              }
              return {continuation: {position: 'finish', state: checkpoint()},
                wait: {operation: 'io.poll', sealIfEmpty: true}}
            }
          } else notifications = state.notifications
        }

        const current = context.turns.at(-1)
        if (current && context.pending) {
          const offered = new Map(tools.map(tool => [tool.id, tool.input]))
          const batch: {binding: string; input: Value}[] = []
          for (let i = current.results.length; i < current.response.calls.length; i++) {
            const proposal = current.response.calls[i]!
            let input: Value
            try {
              if ('inputError' in proposal) throw new InvalidCallInput(proposal.inputError)
              const schema = offered.get(proposal.binding)
              if (!schema) throw new InvalidCallInput(unavailableTool)
              input = Contract.inputValidator(schema).read(proposal.input)
            } catch (error) {
              if (!(error instanceof InvalidCallInput)) throw error
              if (batch.length) break
              ctx.log?.emit('debug', 'tool.refused', {phase: 'validation', outcome: 'refused', sequence: i,
                generation: context.turns.length, ...(offered.has(proposal.binding) && {operation: proposal.binding}),
                reason: !offered.has(proposal.binding) ? 'unavailable' : 'inputError' in proposal ? 'arguments' : 'schema'})
              context = context.complete({id: null, outcome: {status: 'failed', value: error.message}})
              continue
            }
            batch.push({binding: proposal.binding, input})
          }
          if (batch.length) {
            const joinAll = !context.outstanding.length && current.results.length + batch.length === current.response.calls.length
            return {
              continuation: {position: 'accepted', state: checkpoint()},
              wait: {operation: 'call.batch', calls: batch, ...(joinAll && {wait: 'all' as const, interruptible: true as const})},
            }
          }
        }

        // A message can interrupt either a tool wait or a generation. In both
        // cases take the same snapshot of completed work before responding.
        if (context.outstanding.length) {
          const received = new Set(notifications.map(result => result.id))
          const calls = []
          for (const {id, binding} of context.outstanding) {
            if (received.has(id)) continue
            const outcome = ctx.completed(id, 'drained')
            if (!outcome) {
              calls.push({id, output: true as const})
              continue
            }
            const output = tools.find(tool => tool.id === binding)?.output
            const portMessage = outcome.status === 'completed' && isObject(outcome.value) && outcome.value.done === false
              && Object.hasOwn(outcome.value, 'value') && (sameValue(output, messageSchema)
                || Array.isArray(output?.oneOf) && output.oneOf.some(branch => sameValue(branch, messageSchema)))
            const result = portMessage || !ctx.compaction.enabled ? outcome : projectResult(id, outcome, ctx.compaction.resultBytes,
              outcome.status === 'completed' && sameValue(output, contextOperation.output) ? 'page' : 'tool')
            const receipt: CompletedToolResult = {id, outcome: result, ...(portMessage && {portMessage: true})}
            // A newly delivered result changes the request being measured.
            recovery = undefined
            if (current?.results.some(entry => entry.id === id)) {
              context = context.complete(receipt)
              batchComplete = context.turns.at(-1)!.results.every(entry => entry.outcome !== null)
            } else notifications = [...notifications, receipt]
          }
          if (calls.length && !batchComplete && !userInput && !ctx.pendingInput && !correction && !overflow) {
            const all = calls.length > 1 && calls.every(call => current?.results.some(entry => entry.id === call.id))
            return {continuation: {position: 'batch', state: checkpoint()},
              wait: {operation: 'call.wait', calls, interruptible: true, ...(all && {all: true})}}
          }
        }

        const pin = isObject(ctx.body.value) ? ctx.body.value : undefined
        const slotConfig = isObject(pin?.modelConfig) ? pin.modelConfig as Readonly<Record<string, Value>> : undefined
        // Pure lexical override chain: package slot < live session slot < routine config < call-site override.
        const config: Record<string, Value> = {}
        for (const layer of [slotConfig, ctx.sessionConfig, routine.config, ctx.config]) {
          if (!layer) continue
          for (const [key, value] of Object.entries(layer)) {
            if (value === null) delete config[key]
            else config[key] = value
          }
        }
        // Signed turns depend on the selected model and tools as well as settings.
        const selection = {linkage: ctx.operation.linkage, config}
        if (lastConfig && !sameValue(lastConfig, selection)) {
          context = context.makePortable()
          recovery = undefined
        }
        lastConfig = selection
        const effectiveInput = rootInput !== undefined ? rootInput : ctx.input
        if (!cursor && (overflow || !correction && position !== 'compact' && position !== 'exchange')) {
          const plan = Compaction.plan(context, ctx.compaction, overflow, canCompact)
          if (overflow && !plan.cursor && context === plan.context && ctx.resumption?.operation === 'call') return ctx.resumption.outcome
          context = plan.context
          cursor = plan.cursor
          if (overflow && recovery && cursor) recovery = {...recovery, summary: true}
        }
        const summary = cursor && new Compaction(context, routine.instructions, effectiveInput).request(cursor, config)
        if (summary || overflow) {
          const reason = recovery?.pressure === 'bytes'
            ? recovery.bytes && recovery.limit ? `Request ${recovery.bytes} / ${recovery.limit} bytes` : 'Request byte limit'
            : recovery ? 'Token limit' : 'Context window'
          const action = cursor?.fragment ? `summarizing from byte ${cursor.fragment.offset}`
            : cursor ? `summarizing ${cursor.count} of ${context.turns.length} turns` : 'releasing earlier tool results'
          ctx.progress?.({phase: 'running', detail: `${reason} · ${action}`})
        }

        const observation: TurnObservation = {notifications, ...(userInput && {userInput}), ...(correction && {correction})}
        // Commit the new epoch before the next model admission can fail.
        // The same poll also takes input that arrived during the summary.
        if (!summary && (position === 'compact' || ctx.pendingInput)) {
          return {continuation: {position: 'exchange', state: checkpoint(observation)}, wait: {operation: 'io.poll'}}
        }

        // Emit remaining budget notices only when an allowance is actually
        // scarce; injecting a synthetic user message on every turn of a large
        // budget wastes tokens and breaks tool_result -> assistant alternation.
        const lowCalls = ctx.remainingCalls <= 10
        const lowTime = ctx.deadline < Number.MAX_SAFE_INTEGER && ctx.remainingTimeMs <= 30000
        const loopNotice = !summary && !correction && tools.length ? detectLoop(context.turns) : undefined
        const exchange: TurnObservation = !summary && tools.length
          ? {...observation,
            ...(loopNotice && {loopNotice}),
            ...(lowCalls && {remainingCalls: ctx.remainingCalls}),
            ...(lowTime && {remainingTimeMs: ctx.remainingTimeMs})}
          : observation

        const offeredIds = new Set(tools.map(tool => tool.id))
        const deferredTools = [...new Set(stringList(ctx.body.value, 'deferredTools').filter(id => offeredIds.has(id)))]
        const input: GenerationInput = summary ?? {
          instructions: routine.instructions,
          input: effectiveInput,
          turns: context.turns,
          ...exchange,
          tools,
          ...(deferredTools.length && {deferredTools}),
          ...(context.epoch && {epoch: context.epoch}),
          ...(context.portable > 0 && {portable: context.portable}),
          output: ctx.contract.output,
          config,
          ...(routine.stream ? {stream: true} : {}),
        }

        return {
          continuation: {position: summary ? 'compact' : 'generation', state: checkpoint(exchange)},
          wait: {
            operation: 'call',
            binding: modelBindingSlot,
            input,
            access: {permissions: [modelBindingSlot], calls: 1},
            ...(summary ? {internal: 'compaction'} : ctx.remainingCalls > 1 ? {interruptible: true} : {}),
            ...(input.stream && {io: {output: 'parent' as const}}),
          },
        }
      } catch (error) {
        return {status: 'failed', value: {error: failure(error)}}
      }
    },
  }
}
