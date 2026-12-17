import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {responseFailure} from '../adapters/http/problem.ts'
import {translateTerminalKey} from '../adapters/terminal/keys.ts'
import type {ProcessObservation} from '../adapters/process/contract.ts'
import type {Connection} from '../sdk/client/connection.ts'
import {sessionPortHeader} from '../server/routes.ts'
import {isObject} from '../utils/object.ts'
import {type Berry, encodeMouse, TerminalExitError} from '../sdk/node/index.ts'
import {LocalEndpoint} from './local-endpoint.ts'
import {TerminalDisplay} from './terminal-display.ts'
import {terminalColorEnabled} from './terminal-rows.ts'
import type {TerminalViewport} from './terminal-workspace.ts'

export type TerminalSource = {uiDir: string; ports: string} | {workspace: string}

export async function terminalWorkspace(target: string, signal: AbortSignal, root = process.cwd()) {
  const access = await LocalEndpoint.read()
  const {url, managementToken: token} = access
  const response = await fetch(url + LocalEndpoint.terminalPath, {signal, redirect: 'error',
    headers: {authorization: 'Bearer ' + token, 'x-berry-package': target, [LocalEndpoint.workspaceHeader]: encodeURIComponent(root)}})
  if (!response.ok) throw await responseFailure('runtime', response)
  const workspace = await response.json() as {digest: string; session: string | null} | null
  if (!workspace) return null
  return {...workspace, async start(command: Parameters<Berry['startSession']>[0]) {
    const operator = LocalEndpoint.projectClient(access, root)
    try {return (await operator.startSession(command, signal)).sessionId}
    finally {operator.dispose()}
  }}
}

function dimensions(view: Pick<TerminalViewport, 'columns' | 'rows'> = process.stdout) {
  return {cols: view.columns || 80, rows: view.rows || 24}
}

// Both run and open receive a capability for the session's Computer terminal
// on the operator's machine, reopening from its installed package when exited.
export async function terminalAddress(connection: Connection, session: string, signal: AbortSignal, launch?: TerminalSource, pane?: TerminalViewport) {
  const remote = launch && 'ports' in launch ? launch : undefined
  if (remote) await LocalEndpoint.ensure(signal)
  const local = await LocalEndpoint.current()
  if (!local) return null
  if (!connection.token) throw new Error('An operator runtime credential is required')
  const size = dimensions(pane)
  const response = await fetch(local.url + LocalEndpoint.terminalPath, {method: 'POST', signal, redirect: 'error',
    headers: {authorization: 'Bearer ' + local.managementToken, 'x-berry-runtime': connection.url, 'x-berry-runtime-token': connection.token,
      'x-berry-session': session, 'x-berry-cols': String(size.cols), 'x-berry-rows': String(size.rows),
      ...(launch && 'workspace' in launch && {'x-berry-package': launch.workspace}),
      ...(remote && {[sessionPortHeader]: remote.ports, 'content-type': 'application/json'})},
    ...(remote && {body: JSON.stringify({uiDir: remote.uiDir})})})
  if (!response.ok) throw await responseFailure('runtime', response)
  const value = await response.json()
  if (!isObject(value) || value.url !== null && (typeof value.url !== 'string' || !/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{64}\/$/.test(value.url)))
    throw new Error('Invalid terminal view address')
  return value.url
}

export async function attachTerminalView(address: string, signal: AbortSignal, pane?: TerminalViewport): Promise<void> {
  const input = process.stdin, output = process.stdout
  if (!input.isTTY || !output.isTTY) throw new Error('Open this terminal interface from an interactive terminal')
  const stop = new AbortController(), attached = AbortSignal.any([signal, stop.signal])
  const display = new TerminalDisplay(output, terminalColorEnabled(), pane)
  const resource = address + 'api/resource'
  const command = async (body: object, lifetime: AbortSignal) => {
    const response = await fetch(resource, {method: 'POST', redirect: 'error', signal: AbortSignal.any([lifetime, AbortSignal.timeout(5000)]),
      headers: {'content-type': 'application/json'}, body: JSON.stringify(body)})
    if (!response.ok) throw await responseFailure('runtime', response)
    return response.json()
  }
  let token: string | undefined, sequence = 0
  let revision = -1, renewed = 0
  let failure: unknown, writes = Promise.resolve()
  const raw = input.isRaw
  const queue = (operation: () => Promise<unknown>) => {
    writes = writes.then(async () => {if (!attached.aborted) await operation()}).catch(error => {failure ??= error; stop.abort()})
  }
  let releaseInput: (() => void) | undefined, releaseResize: (() => void) | undefined
  let buffered = ''
  const resize = () => queue(() => command({operation: 'resize', token, sequence: ++sequence, ...dimensions(pane)}, attached))
  const write = (chunk: string, detach: boolean) => {
    // Ctrl+] releases the viewer. Deliver preceding input before releasing
    // control so the first keystrokes of a draft survive an immediate detach.
    if (!pane) input.pause()
    queue(async () => {
      for (const part of chunk.match(/[\s\S]{1,8192}/gu) ?? []) await command({operation: 'write', token, sequence: ++sequence, chars: part}, attached)
      if (detach) stop.abort()
      else if (!pane) input.resume()
    })
  }
  const keys = (chunk: string) => {
    const end = chunk.indexOf('\x1d')
    write(end < 0 ? chunk : chunk.slice(0, end), end >= 0)
  }
  const flush = (detach = false) => {
    if (buffered || detach) write(buffered, detach)
    buffered = ''
  }
  const ended = () => {stop.abort()}
  try {
    while (!attached.aborted) {
      const response = await fetch(resource + (revision < 0 ? '' : '?after=' + revision),
        {signal: AbortSignal.any([attached, AbortSignal.timeout(10000)]), redirect: 'error'})
      if (!response.ok) throw await responseFailure('runtime', response)
      const frame: ProcessObservation = await response.json()
      if (!frame.screen) throw new Error('The process has no terminal')
      if (frame.state === 'running' && !token) {
        let lease
        try {lease = await command({operation: 'claim', client: randomUUID()}, attached)}
        catch (error) {
          // A finite process can exit between its first frame and the claim.
          // Read its final frame without repeating the input operation.
          const final = await fetch(resource, {signal: AbortSignal.any([attached, AbortSignal.timeout(5000)]), redirect: 'error'})
          if (!final.ok || (await final.json()).state !== 'exited') throw error
          continue
        }
        token = lease.token
        renewed = Date.now()
        if (pane) {
          releaseInput = pane.listen((event, raw) => {
            if (event.type === 'key' && event.key === 'ctrl+]') {flush(true); return}
            if (event.type === 'mouse') {
              raw = encodeMouse(display, event)
              if (!raw) return
            } else if (event.type === 'text' && raw.startsWith('\x1b[200~') && !display.mode(2004)) raw = event.text
            else if (event.type === 'key' || event.type === 'sequence') raw = translateTerminalKey(raw, display.mode(1))
            if (!buffered) queueMicrotask(flush)
            buffered += raw
          }, true)
          releaseResize = pane.onResize(resize)
        } else {
          input.setRawMode(true)
          input.setEncoding('utf8')
          input.on('data', keys).once('end', ended).resume()
          output.on('resize', resize)
          releaseInput = () => {input.off('data', keys).off('end', ended).pause(); input.setRawMode(raw)}
          releaseResize = () => output.off('resize', resize)
        }
        const size = dimensions(pane)
        if (size.cols !== frame.screen.cols || size.rows !== frame.screen.rows) resize()
      } else if (frame.state === 'running' && token && Date.now() - renewed >= 3000) {
        await command({operation: 'renew', token}, attached)
        renewed = Date.now()
      }
      if (frame.cursor !== revision) {
        revision = frame.cursor
        display.draw(frame.screen)
        if (!pane && output.writableNeedDrain) await once(output, 'drain', {signal: attached})
      }
      if (frame.state !== 'running') {
        TerminalExitError.check(frame)
        break
      }
    }
  } catch (error) {if (!stop.signal.aborted || signal.aborted) throw error}
  finally {
    stop.abort()
    releaseResize?.()
    releaseInput?.()
    display.close()
    await writes
    if (token) await command({operation: 'release', token}, AbortSignal.timeout(5000)).catch(() => {})
  }
  if (failure) throw failure
}
