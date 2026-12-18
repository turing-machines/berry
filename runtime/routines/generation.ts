import {Compaction, backgroundCompactionSchema, canCompactBackground, cursorSchema, matchesBackgroundPrefix, type BackgroundCompaction, type Cursor} from '../context/compaction.ts'
import {Context} from '../context/context.ts'
import {contextOperation} from '../context/read.ts'
import {observeContext, projectResult} from '../context/page.ts'
import type {Executor, InvocationContext} from '../control/executor.ts'
import {failure, type Outcome} from '../control/outcome.ts'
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

const maxBackgroundFailures = 2

type Prefix = Readonly<{
  turns: readonly Turn[]
  epoch?: EpochState
  portable?: number
  lastConfig?: Readonly<Record<string, Value>>
  background?: BackgroundCompaction
}>

type Recovery = Readonly<{pressure: Pressure; summary: boolean; bytes?: number; limit?: number}>
type State = Prefix & TurnObservation & Readonly<{cursor?: Cursor; backgroundFailures?: number; rootInput?: Value; recovery?: Recovery}>
type Snapshot = Prefix & Pick<TurnObservation, 'userInput'> & Readonly<{input: Value}>

const prefixProperties = {
  turns: {type: 'array', items: turnSchema},
  epoch: epochStateSchema,
  portable: {type: 'integer', minimum: 0},
  lastConfig: {type: 'object'},
  background: backgroundCompactionSchema,
} as const

const stateContract = new Contract({input: {
  type: 'object', additionalProperties: false, required: ['turns', 'notifications'],
  not: {required: ['cursor', 'background']},
  properties: {...prefixProperties, ...turnObservationProperties, cursor: cursorSchema, backgroundFailures: {type: 'integer', minimum: 1}, rootInput: {},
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
      const keepBackground = snap.background && matchesBackgroundPrefix(turns, snap.background) ? snap.background : undefined
      if (source.exact && portable <= count) {
        if (count === snap.turns.length && keepBackground === snap.background) return source
        const {userInput: _, background: _bg, ...selected} = snap
        return {exact: true, snapshot: {...selected, turns, ...(keepBackground && {background: keepBackground})}}
      }
      // Changing provider state never moves the original input or an update.
      // Only an exact fork inherits access to an in-flight background compaction.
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
      const background = state.background && matchesBackgroundPrefix(turns, state.background) ? state.background : undefined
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
        ...(background && {background}),
      }
    },

    interruption(body, {continuation, wait}, outcome) {
      const state = continuation.state as State
      const tools = publicToolsFromBody(body)
      const context = new Context(state.turns, state.epoch, state.portable ?? 0)
      const current = context.turns.at(-1)
      const internalCompaction = continuation.position === 'compact' || continuation.position === 'compact.start' || continuation.position === 'compact.idle'
      const pending = wait.operation === 'call.batch' && current
        ? wait.ids.flatMap((id, index) => {
          const call = current.response.calls[current.results.length + index]
          return call ? [{id, binding: call.binding}] : []
        })
        : !internalCompaction && (wait.operation === 'call' || wait.operation === 'call.start') && context.pending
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
        let background = state.background
        let backgroundFailures = state.backgroundFailures
        let batchComplete = false
        let notifications: readonly CompletedToolResult[] = []
        let cursor = state.cursor
        let userInput: readonly Value[] | undefined
        let overflow: Pressure | undefined
        let recovery = state.recovery
        let correction: TurnObservation['correction']
        let compacted = false
        let backgroundFailed = false

        // Initialize from an owned Call snapshot when ChildAccess.fork was admitted.
        if (!ctx.continuation && ctx.fork) {
          const snap = ctx.fork.snapshot as Snapshot
          context = new Context(snap.turns, snap.epoch, snap.portable)
          rootInput = snap.input
          lastConfig = snap.lastConfig
          background = snap.background
          userInput = ctx.input === null ? snap.userInput : [...snap.userInput ?? [], ctx.input]
        }

        const checkpoint = (observation: TurnObservation = {notifications, ...(userInput && {userInput})}): State => ({
          turns: context.turns,
          ...observation,
          ...(context.epoch && {epoch: context.epoch}),
          ...(context.portable > 0 && {portable: context.portable}),
          ...(cursor && {cursor}),
          ...(background && {background}),
          ...(backgroundFailures && {backgroundFailures}),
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
        const effectiveInput = rootInput !== undefined ? rootInput : ctx.input

        const resolveConfig = () => {
          const pin = isObject(ctx.body.value) ? ctx.body.value : undefined
          const slotConfig = isObject(pin?.modelConfig) ? pin.modelConfig as Readonly<Record<string, Value>> : undefined
          // Pure lexical override chain: package slot < live session slot < routine config < call-site override.
          const resolved: Record<string, Value> = {}
          for (const layer of [slotConfig, ctx.sessionConfig, routine.config, ctx.config]) {
            if (!layer) continue
            for (const [key, value] of Object.entries(layer)) {
              if (value === null) delete resolved[key]
              else resolved[key] = value
            }
          }
          return resolved
        }

        const startBackground = (
          nextCursor: Cursor,
          nextPosition: 'compact.start' | 'compact.idle',
          observation: TurnObservation,
          config = resolveConfig(),
        ) => {
          const summary = new Compaction(context, routine.instructions, effectiveInput).request(nextCursor, config)
          const action = nextCursor.fragment
            ? `compacting from byte ${nextCursor.fragment.offset} in background`
            : `compacting ${nextCursor.count} of ${context.turns.length} turns in background`
          ctx.progress?.({phase: 'running', detail: `Context window · ${action}`})
          cursor = nextCursor
          ctx.log?.emit('debug', 'compaction.background.start', {
            count: nextCursor.count, generation: context.turns.length,
            ...(nextCursor.fragment && {bytes: nextCursor.fragment.offset}),
          })
          return {
            continuation: {position: nextPosition, state: checkpoint(observation)},
            wait: {
              operation: 'call.start' as const,
              binding: modelBindingSlot,
              input: summary,
              access: {permissions: [modelBindingSlot], calls: 1},
              internal: 'compaction',
            },
          }
        }

        const drainBackground = (forced?: Outcome): Cursor | undefined => {
          if (!background) return undefined
          if (!matchesBackgroundPrefix(context.turns, background)) {
            ctx.log?.emit('debug', 'compaction.background.discarded', {sourceId: background.call, reason: 'prefix_changed'})
            background = undefined
            return undefined
          }
          let outcome: Outcome | null
          if (forced) {
            outcome = forced
          } else {
            try {
              outcome = ctx.completed(background.call, 'settled')
            } catch {
              background = undefined
              return undefined
            }
          }
          if (!outcome) return undefined
          const active = background
          background = undefined
          const result = new Compaction(context, routine.instructions, effectiveInput).resume(active.cursor, active.call, outcome)
          if (result instanceof Context) {
            if (result !== context) {
              context = result
              compacted = true
              backgroundFailures = undefined
              ctx.log?.emit('debug', 'compaction.background.applied', {
                sourceId: active.call, generation: result.epoch?.epoch, count: active.cursor.count, pending: result.turns.length,
              })
            } else {
              backgroundFailed = true
              backgroundFailures = (backgroundFailures ?? 0) + 1
              ctx.log?.emit('warn', 'compaction.background.failed', {
                sourceId: active.call, outcome: outcome.status, reason: 'rejected', failures: backgroundFailures,
              })
            }
            return undefined
          }
          if ('status' in result) {
            backgroundFailed = true
            backgroundFailures = (backgroundFailures ?? 0) + 1
            ctx.log?.emit('warn', 'compaction.background.failed', {
              sourceId: active.call, outcome: result.status, failures: backgroundFailures,
            })
            return undefined
          }
          return result
        }

        const maybeBackground = (
          nextPosition: 'compact.start' | 'compact.idle',
          observation: TurnObservation,
          config?: Record<string, Value>,
        ) => {
          const nextBg = drainBackground()
          if (nextBg) {
            if (canCompact && ctx.compaction.enabled && canCompactBackground(context, nextBg.count)) {
              return startBackground(nextBg, nextPosition, observation, config)
            }
            return undefined
          }
          if (!background && !compacted && !backgroundFailed && ctx.compaction.enabled && ctx.compaction.background
            && canCompact && (backgroundFailures ?? 0) < maxBackgroundFailures) {
            const plan = Compaction.plan(context, ctx.compaction, undefined, true)
            context = plan.context
            if (plan.cursor && canCompactBackground(context, plan.cursor.count)) {
              return startBackground(plan.cursor, nextPosition, observation, config)
            }
          }
          return undefined
        }

        const enterIdle = () => {
          const canIdleCompact = routine.interactive || ctx.parentId !== undefined
          const started = canIdleCompact ? maybeBackground('compact.idle', {notifications: []}) : (drainBackground(), undefined)
          if (started) return started
          if (routine.interactive) {
            return {
              continuation: {position: 'idle', state: checkpoint()},
              wait: background
                ? {operation: 'ready' as const, choices: [{operation: 'io.read' as const}, {operation: 'call.wait' as const, id: background.call}]}
                : {operation: 'io.read' as const},
            }
          }
          return {continuation: {position: 'finish', state: checkpoint()},
            wait: {operation: 'io.poll' as const, sealIfEmpty: true as const}}
        }

        if (position === 'published') {
          if (ctx.resumption?.operation !== 'io.write') throw new Error('Interactive output boundary is unavailable')
          if (!context.pending && !context.outstanding.length) return enterIdle()
        } else if (position === 'idle') {
          if (ctx.resumption?.operation === 'ready') {
            if (ctx.resumption.selected === 0) {
              return {continuation: {position: 'idle', state: checkpoint()}, wait: {operation: 'io.read'}}
            }
            return enterIdle()
          }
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
        } else if (position === 'compact.start' || position === 'compact.idle') {
          if (!cursor || ctx.resumption?.operation !== 'call.start') throw new Error('Invalid background summary continuation')
          const through = context.turns[cursor.count - 1]?.id
          if (through) background = {call: ctx.resumption.id, through, cursor}
          cursor = undefined
          if (position === 'compact.idle') return enterIdle()
          notifications = state.notifications
          userInput = state.userInput
          correction = state.correction
        } else if (position === 'compact.wait') {
          if (!background || ctx.resumption?.operation !== 'call.wait') throw new Error('Invalid background summary wait')
          notifications = state.notifications
          userInput = state.userInput
          correction = state.correction
          const nextBg = drainBackground(ctx.resumption.outcome)
          if (nextBg) {
            if (!canCompact) {
              return {status: 'failed', value: {error: 'context_length_exceeded', message: 'Insufficient budget to finish the context summary and resume generation.'}}
            }
            cursor = {...nextBg, required: true}
            if (recovery) recovery = {...recovery, summary: true}
          } else if (!compacted) {
            overflow = recovery?.pressure
          }
        } else if (position === 'compact') {
          if (!cursor || ctx.resumption?.operation !== 'call') throw new Error('Invalid summary continuation')
          const {id, outcome} = ctx.resumption
          const result = new Compaction(context, routine.instructions, effectiveInput).resume(cursor, id, outcome)
          if (result instanceof Context) {
            context = result
            cursor = undefined
            backgroundFailures = undefined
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
            if (!working) return enterIdle()
          } else notifications = state.notifications
        }

        // Overlap background compaction with tool execution whenever a new turn
        // crosses the watermark and proposes tools.
        if (context.pending && !overflow && !correction) {
          const started = maybeBackground('compact.start', {notifications: []})
          if (started) return started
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
            const started = maybeBackground('compact.start', {notifications})
            if (started) return started
            const all = calls.length > 1 && calls.every(call => current?.results.some(entry => entry.id === call.id))
            return {continuation: {position: 'batch', state: checkpoint()},
              wait: {operation: 'call.wait', calls, interruptible: true, ...(all && {all: true})}}
          }
        }

        const config = resolveConfig()
        // Signed turns depend on the selected model and tools as well as settings.
        const selection = {linkage: ctx.operation.linkage, config}
        if (lastConfig && !sameValue(lastConfig, selection)) {
          context = context.makePortable()
          recovery = undefined
          backgroundFailures = undefined
        }
        lastConfig = selection

        const observation: TurnObservation = {notifications, ...(userInput && {userInput}), ...(correction && {correction})}
        const nextBg = !cursor ? drainBackground() : undefined
        if (overflow && compacted) {
          overflow = undefined
        } else if (overflow && background) {
          // Join the already-running background compaction instead of issuing a duplicate call.
          return {
            continuation: {position: 'compact.wait', state: checkpoint(observation)},
            wait: {operation: 'call.wait', calls: [{id: background.call}]},
          }
        } else if (overflow && nextBg) {
          if (!canCompact) {
            return {status: 'failed', value: {error: 'context_length_exceeded', message: 'Insufficient budget to finish the context summary and resume generation.'}}
          }
          cursor = {...nextBg, required: true}
          if (recovery) recovery = {...recovery, summary: true}
        } else if (!overflow && nextBg) {
          if (canCompact && ctx.compaction.enabled && canCompactBackground(context, nextBg.count)) {
            return startBackground(nextBg, 'compact.start', observation, config)
          }
        } else if (!cursor && !background && (overflow || !correction && position !== 'compact' && position !== 'exchange' && !compacted && !backgroundFailed)) {
          const plan = Compaction.plan(context, ctx.compaction, overflow, canCompact)
          if (overflow && !plan.cursor && context === plan.context) {
            if (ctx.resumption?.operation === 'call') return ctx.resumption.outcome
            return {status: 'failed', value: {
              error: overflow === 'bytes' ? 'request_bytes_exceeded' : 'context_length_exceeded',
              message: overflow === 'bytes' ? 'The provider refused the request size.' : 'The model context window is full.',
            }}
          }
          context = plan.context
          if (plan.cursor) {
            if (!overflow && ctx.compaction.background) {
              if ((backgroundFailures ?? 0) < maxBackgroundFailures && canCompactBackground(context, plan.cursor.count)) {
                return startBackground(plan.cursor, 'compact.start', observation, config)
              }
            } else {
              cursor = plan.cursor
              if (overflow && recovery && cursor) recovery = {...recovery, summary: true}
            }
          }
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

        // Commit the new epoch before the next model admission can fail.
        // The same poll also takes input that arrived during the summary.
        if (!summary && (position === 'compact' || compacted || ctx.pendingInput)) {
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
