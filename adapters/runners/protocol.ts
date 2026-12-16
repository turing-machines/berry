import {spawn, type ChildProcessByStdio} from 'node:child_process'
import {createInterface} from 'node:readline'
import {Duplex, type Readable, type Writable} from 'node:stream'
import type {CallHandle, InvocationContext} from '../../runtime/control/executor.ts'
import {captureSuspension, type Resumption, type Suspension} from '../../runtime/control/call/suspension.ts'
import type {Continuation} from '../../runtime/control/call/suspension.ts'
import {failure, type Outcome} from '../../runtime/control/outcome.ts'
import {capture, type Value} from '../../runtime/memory/value.ts'
import {systemEnvironment} from '../secrets/environment.ts'
import type {Operation} from './contract.ts'
import {replayPosition, RunnerReplay} from './replay.ts'

// Runner Protocol (NDJSON over stdio): single SSOT boundary delivering Runtime
// Operations across isolated processes/sandboxes/languages (JS, Python, Go, Rust, etc.).
export type RunnerProtocolRequest =
  | Readonly<{op: 'describe'; rootDir: string; file: string; exports: readonly string[]}>
  | Readonly<{
    op: 'exec'
    rootDir: string
    file: string
    exportName: string
    input: Value
    sessionId: string
    threadId: string
    callId: string
    valueBytes: number
    budget: Readonly<{remainingCalls: number; remainingTimeMs: number}>
    continuation: Continuation | null
    resumption: Resumption | null
  }>

export function executionRequest(rootDir: string, file: string, exportName: string, ctx: InvocationContext): RunnerProtocolRequest {
  return {op: 'exec', rootDir, file, exportName, input: ctx.input, sessionId: ctx.sessionId, threadId: ctx.threadId,
    callId: ctx.id, valueBytes: ctx.valueBytes, continuation: ctx.continuation, resumption: ctx.resumption,
    budget: {remainingCalls: ctx.remainingCalls, remainingTimeMs: ctx.remainingTimeMs}}
}

type ChildFrame =
  | Readonly<{id: number; op: 'call'; target: string; input: Value; access?: Record<string, unknown>}>
  | Readonly<{id: number; op: 'call.wait'; callId: string}>
  | Readonly<{id: number; op: 'call.read'; callId: string}>
  | Readonly<{id: number; op: 'replay.read'; index: number}>
  | Readonly<{id: number; op: 'io.read'}>
  | Readonly<{id: number; op: 'io.write'; value: Value}>
  | Readonly<{id: number; op: 'timer.delay'; ms: number}>
  | Readonly<{id: number; op: 'operation.list'; bindings?: readonly string[]}>
  | Readonly<{id: number; op: 'content.read'; ref: string}>
  | Readonly<{id: number; op: 'content.resolve'; ref: string}>
  | Readonly<{id: number; op: 'content.retain'; value: Value}>
  | Readonly<{op: 'describe.result'; operations: readonly Operation[]}>
  | Readonly<{op: 'suspend'; continuation: Continuation; wait: Suspension['wait']}>
  | Readonly<{op: 'return'; outcome: Outcome}>

export type ProcessCommand = Readonly<{
  command: string
  args: readonly string[]
  cwd?: string
  env?: Readonly<Record<string, string | undefined>>
}>

type Child = ChildProcessByStdio<Writable, Readable, Readable>
export type ProcessLauncher = (command: ProcessCommand, signal: AbortSignal) => Child | Promise<Duplex>

const defaultLauncher: ProcessLauncher = (command) =>
  spawn(command.command, [...command.args], {
    cwd: command.cwd, windowsHide: true,
    // Strip all host secrets/tokens by default; only OS baseline variables pass through.
    env: command.env ? {...systemEnvironment(), ...command.env} : systemEnvironment(),
    stdio: ['pipe', 'pipe', 'pipe'],
  })

function writeLine(stream: Writable, payload: unknown): void {
  if (stream.writable && !stream.destroyed) stream.write(JSON.stringify(payload) + '\n')
}

export async function runProtocolProcess(
  command: ProcessCommand,
  request: RunnerProtocolRequest,
  ctx?: InvocationContext,
  signal?: AbortSignal,
  launcher: ProcessLauncher = defaultLauncher,
): Promise<Outcome | Suspension | readonly Operation[]> {
  signal?.throwIfAborted()
  const replay = request.op === 'exec' && ctx && (!ctx.continuation || ctx.continuation.position === replayPosition)
    ? new RunnerReplay(ctx, request.budget) : undefined
  const child = await launcher(command, signal ?? new AbortController().signal)
  const stream = child instanceof Duplex
  const input = stream ? child : child.stdin
  const output = stream ? child : child.stdout
  const exit = new Promise<{code: number | null; sig: NodeJS.Signals | null; err?: Error}>(resolve => {
    child.once('error', err => resolve({code: null, sig: null, err}))
    if (stream) child.once('close', () => resolve({code: null, sig: null}))
    else child.once('close', (code, sig) => resolve({code, sig}))
  })
  input.on('error', () => {})
  let stderr = ''
  if (!stream) child.stderr.setEncoding('utf8').on('data', chunk => {
    if (stderr.length < 32768) stderr += chunk
  })
  let forceKill: ReturnType<typeof setTimeout> | undefined
  const terminate = () => {
    if (stream) {child.destroy(); return}
    if (child.exitCode !== null || child.signalCode !== null) return
    child.kill('SIGTERM')
    forceKill ??= setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }, 500)
    forceKill.unref()
  }
  signal?.addEventListener('abort', terminate, {once: true})

  if (signal?.aborted) terminate()

  let terminalResult: Outcome | Suspension | readonly Operation[] | undefined
  let protocolError: Error | undefined
  const handles = new Map<string, CallHandle>()
  const lines = createInterface({input: output, crlfDelay: Infinity})
  const pendingOps = new Set<Promise<void>>()

  const handleOp = async (msg: ChildFrame) => {
    if (msg.op === 'describe.result') {
      if (request.op !== 'describe' || !Array.isArray(msg.operations) || msg.operations.length !== request.exports.length) throw new Error('Unexpected operation descriptions')
      terminalResult = msg.operations
      return
    }
    if (msg.op === 'suspend') {
      if (!ctx) throw new Error('Suspension unavailable during describe')
      let {continuation, wait} = msg
      if (continuation.position === replayPosition) {
        if (!replay) throw new Error('Replay unavailable for a named continuation')
        continuation = replay.suspend(continuation.state, wait)
        if (wait.operation === 'io.read' || wait.operation === 'call.read') wait = {...wait, remember: true}
      }
      terminalResult = captureSuspension({continuation, wait}, ctx.valueBytes)
      return
    }
    if (msg.op === 'return') {
      terminalResult = msg.outcome
      return
    }
    if (!ctx) {
      writeLine(input, {id: msg.id, ok: false, error: 'Runtime Operations unavailable during describe'})
      return
    }
    try {
      let value: unknown
      switch (msg.op) {
        case 'call': {
          const handle = await ctx.call(msg.target, msg.input ?? null, msg.access as never)
          handles.set(handle.id, handle)
          value = {callId: handle.id}
          break
        }
        case 'call.wait': {
          const handle = handles.get(msg.callId)
          if (!handle) throw new Error(`Unknown call handle: ${msg.callId}`)
          value = await handle.wait()
          break
        }
        case 'call.read': {
          const handle = handles.get(msg.callId)
          if (!handle) throw new Error(`Unknown call handle: ${msg.callId}`)
          value = await handle.read(ctx.signal)
          break
        }
        case 'replay.read':
          if (!replay) throw new Error('Replay unavailable for a named continuation')
          value = await replay.read(msg.index)
          break
        case 'io.read':
          value = await ctx.io.read()
          break
        case 'io.write':
          await ctx.io.write(msg.value)
          value = null
          break
        case 'timer.delay':
          await ctx.timer.delay(msg.ms)
          value = null
          break
        case 'operation.list':
          value = ctx.operation.list(msg.bindings)
          break
        case 'content.read':
          value = ctx.content.read(msg.ref).value
          break
        case 'content.resolve':
          value = await ctx.content.resolve(msg.ref)
          break
        case 'content.retain':
          value = await ctx.content.retain(msg.value)
          break
        default:
          throw new Error(`Unsupported Runner Protocol operation: ${(msg as {op: string}).op}`)
      }
      writeLine(input, {id: msg.id, ok: true, value})
    } catch (error) {
      writeLine(input, {id: msg.id, ok: false, error: error instanceof Error ? error.message : String(error)})
    }
  }

  lines.on('line', line => {
    const trimmed = line.trim()
    if (!trimmed) return
    let parsed: ChildFrame
    try {parsed = JSON.parse(trimmed) as ChildFrame}
    catch (cause) {
      protocolError = new Error(`Invalid Runner Protocol frame: ${trimmed.slice(0, 200)}`, {cause})
      terminate()
      return
    }
    const op = handleOp(parsed).catch(error => {
      protocolError ??= error instanceof Error ? error : new Error(String(error))
      terminate()
    })
    pendingOps.add(op)
    op.finally(() => pendingOps.delete(op))
  })

  writeLine(input, replay ? {...request, ...replay.input()} : request)

  const ended = await exit
  if (forceKill) clearTimeout(forceKill)
  lines.close()
  signal?.removeEventListener('abort', terminate)
  await Promise.allSettled(pendingOps)

  if (signal?.aborted) {
    return request.op === 'exec' ? {status: 'cancelled', value: null} : (() => {throw new Error('Cancelled')})()
  }
  if (protocolError) {
    if (request.op === 'exec') return {status: 'failed', value: failure(protocolError)}
    throw protocolError
  }
  if (ended.err) {
    if (request.op === 'exec') return {status: 'failed', value: failure(ended.err)}
    throw ended.err
  }
  if (terminalResult !== undefined) {
    if (request.op === 'exec') {
      if ('wait' in terminalResult) return terminalResult
      const outcome = terminalResult as Outcome
      if (outcome.status === 'completed') return {status: 'completed', value: capture(outcome.value ?? null, ctx!.valueBytes)}
      return outcome
    }
    if (!Array.isArray(terminalResult)) throw new Error('value' in terminalResult ? String(terminalResult.value) : 'Missing operation descriptions')
    return terminalResult
  }
  const detail = stderr.trim() || `Runner process exited with code ${ended.code ?? ended.sig ?? 'unknown'}`
  if (request.op === 'exec') return {status: 'failed', value: failure(new Error(detail))}
  throw new Error(detail)
}
