import {createHmac, randomUUID} from 'node:crypto'
import {resolve} from 'node:path'
import {ApiError, reconnect} from '../adapters/http/problem.ts'
import {installedBuild} from '../host/build.ts'
import {openLocalRuntime} from '../host/local-runtime.ts'
import {packageLimits} from '../host/package-limits.ts'
import type {WorkspaceTerminal} from '../host/runtime-host.ts'
import {runtimeServer} from '../host/runtime-server.ts'
import {latestWorkspaceSession} from '../sdk/node/index.ts'
import {Berry} from '../sdk/client/api.ts'
import {bearer, checkOrigin} from '../server/admission.ts'
import {http} from '../server/http.ts'
import {Listener} from '../server/listener.ts'
import {HTTPError, body, noBody} from '../server/request.ts'
import {matchRoute, sessionPortHeader} from '../server/routes.ts'
import {serveStdio} from '../server/stdio.ts'
import {logError, type Logger} from '../utils/log.ts'
import {isObject} from '../utils/object.ts'
import {interrupted} from '../utils/promise.ts'
import {localHostRestart, packageRoot} from './installation.ts'
import {openBrowser} from './interface.ts'
import {LocalEndpoint} from './local-endpoint.ts'
import type {StartupStage} from './local-process.ts'
import {printLocalRuntime} from './output.ts'
import {packSourceClosure} from './source.ts'

const localOperator = 'operator'

// Single-process local runtime server: CLI -> HTTP -> RuntimeHost -> SQLite.
export async function serveLocal(
  source: string | undefined,
  options: ReadonlyMap<string, string>,
  signal: AbortSignal,
  log?: Logger,
  onStage?: (stage: StartupStage) => void,
) {
  const startedAt = performance.now()
  let phase: StartupStage | 'listen' | 'ready' = 'listen'
  let startupSpan: ReturnType<Logger['start']> | undefined
  const stop = new AbortController()
  const lifetime = AbortSignal.any([signal, stop.signal])
  const access = LocalEndpoint.credentials()
  const build = await installedBuild(resolve(packageRoot, '../../..'))
  const restart = await localHostRestart()
  const profile = LocalEndpoint.directory
  const clientOrigin = options.get('--client-origin')
  if (clientOrigin !== undefined) {
    const parsed = new URL(clientOrigin)
    if (parsed.origin !== clientOrigin || (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(parsed.hostname)))) {
      throw new Error('Choose an HTTPS or loopback HTTP browser origin')
    }
  }

  let restarting = false
  let announced = false
  let runtimeId: string | undefined
  const enter = (next: StartupStage | 'ready') => {
    startupSpan?.end('info', {outcome: 'completed'})
    startupSpan = undefined
    phase = next
    if (next === 'ready') {
      log?.emit('info', 'runtime.ready', {durationMs: performance.now() - startedAt})
      return
    }
    startupSpan = log?.start('runtime.startup', {phase: next})
    if (!announced) {
      if (process.connected) process.send?.({stage: next})
      else onStage?.(next)
    }
  }

  try {
    await LocalEndpoint.serve(!!restart, access, signal, async publish => {
      const prepared = source ? await packSourceClosure(source, lifetime, log) : []
      enter('storage')
      const storePath = options.get('--store') ?? LocalEndpoint.store
      const volumeId = await LocalEndpoint.stoppedId(storePath) ?? randomUUID()
      enter('host')
      const local = await openLocalRuntime({
        id: volumeId,
        stateDir: profile,
        database: storePath,
        ...(options.get('--workspace') && {workspace: options.get('--workspace')!}),
        fullFacilities: true,
        ...(log && {log}),
      }, lifetime)
      const {host, store, models, audio, terminals, credentials: vault, refreshModels} = local
      runtimeId = host.id

      try {
        let deployedEntries: Readonly<Record<string, string>> = {}
        for (let i = 0; i < prepared.length - 1; i++) {
          await host.store.put(prepared[i]!.bytes, lifetime)
        }
        const rootPkg = prepared.at(-1)
        if (rootPkg?.manifest.name) {
          await host.deploy(rootPkg.manifest.name, rootPkg.bytes, lifetime)
          deployedEntries = await host.packageEntries(rootPkg.manifest.name, lifetime)
        }

        const {handle, upgrade, attachPorts, closePorts} = runtimeServer(
          host,
          {runtime: host.id, scope: localOperator, ...access, ...(clientOrigin && {clientOrigin})},
          packageLimits,
          lifetime,
          audio,
          vault,
          {onCredentialsChanged: refreshModels, models, openBrowser},
        )

        const watchSessionEnded = (client: Berry, sessionId: string) => async (endSignal: AbortSignal) => {
          let after: string | undefined, failures = 0
          while (!endSignal.aborted) {
            let failure: unknown
            try {
              for await (const event of client.streamSessionEvents(sessionId, after ? {after} : {tail: 0}, endSignal)) {
                if (event.type === 'outcome') return
                if (event.type === 'output' && event.position) {after = event.position; failures = 0}
              }
            } catch (error) {
              if (error instanceof ApiError && error.problem.reason === 'SESSION_NOT_FOUND') return
              failure = error
            }
            if (!await reconnect(failure, ++failures, endSignal, () => {})) {
              if (failure && !endSignal.aborted) throw failure
              return
            }
          }
        }

        async function availableTerminal(session: string, signal: AbortSignal, workspace?: WorkspaceTerminal) {
          try {return await host.sessionTerminalLaunch(session, localOperator, signal, workspace)}
          catch (error) {
            if (error instanceof HTTPError && error.reason === 'SESSION_FINISHED') return null
            throw error
          }
        }

        terminals?.bindHost({
          canAccess: async () => true,
          canObserveSession: async () => true,
          apiHandler: handle,
          openSession: async (callerSession, targetSession, cols, rows, runtimeUrl, sig) => {
            const [callerPkg, targetPkg] = await Promise.all([
              host.sessionPackageName(callerSession, localOperator, sig),
              host.sessionPackageName(targetSession, localOperator, sig),
            ])
            if (callerPkg && callerPkg === targetPkg) return null
            const launched = await availableTerminal(targetSession, sig)
            if (!launched) return null
            const token = attachPorts(targetSession, launched.directory)
            const client = new Berry({url: runtimeUrl, token: access.token})
            return {
              url: runtimeUrl,
              id: targetSession,
              local: true,
              authorize: s => host.host.runtime.catalog.read(localOperator, targetSession, s),
              ended: watchSessionEnded(client, targetSession),
              launch: {uiDir: launched.uiDir, stateKey: launched.stateKey, command: launched.command, token, cols, rows},
            }
          },
        })

        const project = (header: string | string[] | undefined) => {
          if (typeof header !== 'string') throw new HTTPError(400, 'Missing project directory')
          return local.project(decodeURIComponent(header))
        }
        const operator = (directory?: ReturnType<typeof project>) => http({
          lendPorts: false,
          requestBytes: packageLimits.maxArchiveBytes,
          connect: token => token === access.managementToken ? host.connect(localOperator, Number.MAX_SAFE_INTEGER, directory) : undefined,
          views: {
            open: (session, surface, sig) => host.views.open(session, surface, sig, 'publication'),
            serve: host.views.serve.bind(host.views),
          },
        })

        let listenUrl = ''
        const requestedPort = options.has('--port') ? Number(options.get('--port')) : 0
        const listener = new Listener(async (request, response, port) => {
          const isLocalHost = request.headers.host === '127.0.0.1:' + port || request.headers.host === 'localhost:' + port
          if (isLocalHost && (request.method === 'GET' || request.method === 'HEAD') && (request.url === '/' || request.url === '/health')) {
            if (checkOrigin(request, response, port, request.url, clientOrigin)) return
            noBody(request)
            const stopping = signal.aborted || stop.signal.aborted
            const snapshot = {
              status: stopping ? 'draining' : 'ok',
              phase,
              runtime: runtimeId,
              storage: 'sqlite' as const,
              uptimeMs: Math.floor(performance.now() - startedAt),
              ...(build && {build: build.build, revision: build.revision}),
            }
            const encoded = JSON.stringify(snapshot)
            response.writeHead(stopping ? 503 : 200, {
              'content-type': 'application/json', 'cache-control': 'no-store',
              'x-content-type-options': 'nosniff', 'content-length': String(Buffer.byteLength(encoded)),
            }).end(request.method === 'HEAD' ? undefined : encoded)
            return
          }
          if (await host.views.handleLocal(request, response, port)) return
          const directory = request.headers[LocalEndpoint.workspaceHeader]
          if (request.method === 'POST') {
            const operation = matchRoute(request.method, request.url ?? '')?.id
            if ((operation === 'openSessionView' || operation === 'startSession') && bearer(request) === access.managementToken)
              return operator(operation === 'startSession' ? project(directory) : undefined)(request, response, port)
          }
          if (request.method === 'GET' && request.url === LocalEndpoint.terminalPath) {
            checkOrigin(request, response, port, request.url)
            if (bearer(request) !== access.managementToken) throw new HTTPError(403, 'Local operator access is required')
            noBody(request)
            const target = request.headers['x-berry-package']
            if (typeof target !== 'string') throw new HTTPError(400, 'Missing package')
            const launch = terminals && await host.workspaceTerminal(target, lifetime)
            let workspace = null
            if (terminals && launch) {
              const {root, version} = project(directory)
              const saved = latestWorkspaceSession(terminals.workspaceDirectory(launch.name, root))
              const previous = saved && await availableTerminal(saved, lifetime, launch)
              workspace = {digest: launch.digest, session: previous && previous.directory?.version === version ? saved : null}
            }
            response.writeHead(200, {'content-type': 'application/json', 'cache-control': 'no-store'}).end(JSON.stringify(workspace))
            return
          }
          if (request.method === 'POST' && request.url === LocalEndpoint.terminalPath) {
            checkOrigin(request, response, port, request.url)
            if (bearer(request) !== access.managementToken) throw new HTTPError(403, 'Local operator access is required')
            if (!terminals) {
              response.writeHead(200, {'content-type': 'application/json', 'cache-control': 'no-store'}).end(JSON.stringify({url: null}))
              return
            }
            const {'x-berry-runtime': targetUrl, 'x-berry-runtime-token': token, 'x-berry-session': session, [sessionPortHeader]: ports} = request.headers
            if (typeof targetUrl !== 'string' || typeof token !== 'string' || typeof session !== 'string' || !session
              || (ports !== undefined && (typeof ports !== 'string' || !ports.startsWith('ports.')))) {
              throw new HTTPError(400, 'Invalid terminal attachment')
            }
            let parsedTarget: URL
            try {parsedTarget = new URL(targetUrl)} catch {throw new HTTPError(400, 'Invalid terminal attachment')}
            const localOrigin = new URL(listenUrl)
            const isLocal = parsedTarget.port === localOrigin.port && ['127.0.0.1', 'localhost'].includes(parsedTarget.hostname) && token === access.token
            const workspace = request.headers['x-berry-package']
            if (workspace !== undefined && (!isLocal || ports || typeof workspace !== 'string')) throw new HTTPError(400, 'Invalid workspace terminal attachment')
            const client = new Berry({url: targetUrl, token})
            const cols = Number(request.headers['x-berry-cols']) || 80
            const rows = Number(request.headers['x-berry-rows']) || 24
            const cancelled = new AbortController()
            response.once('close', () => cancelled.abort())
            const opening = AbortSignal.any([lifetime, cancelled.signal])
            let launch: {uiDir: string; command?: readonly string[]; token: string; cols: number; rows: number} | undefined
            if (ports) {
              const payload = await body(request, 16384)
              if (isObject(payload) && typeof payload.uiDir === 'string') {
                launch = {uiDir: payload.uiDir, token: ports, cols, rows}
              }
            } else {
              noBody(request)
            }
            const selected = workspace === undefined ? undefined : await host.workspaceTerminal(workspace, opening)
            const launched = isLocal && !ports && selected !== null
              ? await host.sessionTerminalLaunch(session, localOperator, opening, selected) : null
            const isWorkspace = launched?.workspace
            const address = await terminals.open({
              url: client.url,
              id: session,
              local: isLocal,
              ...(!isLocal && {remoteScope: createHmac('sha256', token).update(client.url).digest('hex')}),
              authorize: s => isLocal
                ? (isWorkspace ? Promise.resolve() : host.host.runtime.catalog.read(localOperator, session, s))
                : client.readSession(session, s).catch(error => {
                  if (error instanceof ApiError) throw new HTTPError(error.problem.status ?? 502, error.problem.message ?? error.message, error.problem.reason, {cause: error})
                  throw error
                }),
              ...(isLocal && {reopen: async s => {
                if (!launched) return null
                if (isWorkspace) {
                  const ui = await launched.activate()
                  const grants = await host.sessionGrants(session, s)
                  const portToken = attachPorts(session, launched.directory, {persistent: true, ...(grants && {grants})})
                  return {
                    uiDir: ui.uiDir, stateKey: launched.stateKey, command: ui.command, token: portToken, cols, rows,
                    onClose: () => closePorts(portToken),
                  }
                }
                return {uiDir: launched.uiDir, stateKey: launched.stateKey, command: launched.command, token: attachPorts(session, launched.directory), cols, rows}
              }}),
              ...(!isWorkspace && {ended: watchSessionEnded(client, session)}),
            }, opening, launch)
            response.writeHead(200, {'content-type': 'application/json', 'cache-control': 'no-store'}).end(JSON.stringify({url: address}))
            return
          }
          const idleOnly = request.url === LocalEndpoint.stopIdlePath
          if (request.method === 'POST' && (idleOnly || request.url === LocalEndpoint.stopPath)) {
            checkOrigin(request, response, port, request.url!)
            if (bearer(request) !== access.managementToken) throw new HTTPError(403, 'Local operator access is required')
            noBody(request)
            if (idleOnly && (options.has('--stdio') || terminals?.active || !host.host.runtime.idle)) {
              throw new HTTPError(409, 'Local sessions are active')
            }
            restarting = request.headers['x-berry-restart'] === '1'
            if (response.destroyed) stop.abort()
            else {
              response.once('close', () => stop.abort())
              response.writeHead(204).end()
            }
            return
          }
          return handle(request, response, port)
        }, 'loopback', 0, async (request, socket, head, port) => {
          if (!await host.views.upgradeLocal(request, socket, head, port)) await upgrade(request, socket, head, port)
        }, log)

        try {
          listenUrl = await listener.listen(requestedPort)
          const origin = new URL(listenUrl)
          host.views.mount(selection => {
            const label = createHmac('sha256', access.managementToken).update(selection).digest('hex').slice(0, 48)
            return origin.protocol + '//' + label + '.apps.localhost:' + origin.port
          })
          enter('recover')
          await host.recoverOwned(lifetime)
          void host.host.runtime.run({signal: lifetime}).catch(error => {
            if (!lifetime.aborted) log?.emit('error', 'local.delivery-failed', logError(error))
          })
          await publish(listenUrl, store, process.pid)
          enter('ready')
          if (!announced) {
            announced = true
            printLocalRuntime(listenUrl, deployedEntries, options.has('--json'), true, options.has('--stdio') ? console.error : console.log)
            if (process.connected) process.send?.({entries: deployedEntries})
          }

          const pipe = options.has('--stdio')
            ? serveStdio(process.stdin, process.stdout, {
              connect: () => host.connect(localOperator, Number.MAX_SAFE_INTEGER),
              views: host.views,
              requestBytes: packageLimits.maxArchiveBytes,
              concurrency: Number.MAX_SAFE_INTEGER,
              ...(log && {log}),
            }, lifetime)
            : undefined

          const running = listener.closed
          try {await interrupted(pipe ? Promise.race([running, pipe]) : running, lifetime)}
          catch (error) {if (!lifetime.aborted || error !== lifetime.reason) throw error}
          finally {stop.abort(); if (pipe) await pipe}
        } finally {await listener.close()}
      } finally {await local.close()}
    })
  } catch (error) {
    startupSpan?.end(signal.aborted ? 'debug' : 'error', {outcome: signal.aborted ? 'cancelled' : 'failed', ...(!signal.aborted && logError(error))})
    startupSpan = undefined
    if (!signal.aborted) log?.emit('error', 'runtime.failed', {phase, durationMs: performance.now() - startedAt, ...logError(error)})
    throw error
  }
  if (restarting) await restart?.()
}
