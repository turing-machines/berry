import {runtimeSecretName} from '../utils/secret-name.ts'
import {credentialInput} from './credential-input.ts'
import {hasWebInterface, isPackageName, manifestFilename} from '../host/package-manifest.ts'
import {randomUUID} from 'node:crypto'
import {aborted} from 'node:util'
import type {NodeLogging} from '../adapters/log/node.ts'
import {fileUploads} from './attachments.ts'
import {activeSessionStatuses, ApiError, Berry, completedValue, historySequence, HistorySnapshot, historyValues, sessionPageLimit, terminalFrames, type HistoryEntry, type SessionEvent} from '../sdk/node/index.ts'
import {publishFile} from '../adapters/files/publish.ts'
import {argumentValue, hasFunctionRef, UsageError, type Invocation} from './arguments.ts'
import {cliNotice, printLocalRuntime, printResult, sessionCommand, sessionDetails} from './output.ts'
import {reportSessionFailure} from './crash-report.ts'
import {packageRoot} from './installation.ts'
import {buildArtifactId} from '../host/build.ts'
import {SessionOutput, type TerminalDisplay} from './session-output.ts'
import {configSnapshot} from '../sdk/client/config.ts'
import {defaultMessageCount, foreground, localHostOptions} from './help.ts'
import {stat} from 'node:fs/promises'
import {basename, resolve} from 'node:path'
import type {TerminalSource} from './terminal-view.ts'
import {LocalEndpoint} from './local-endpoint.ts'
import {startupStageLabel, type StartupStage} from './local-process.ts'
import {readPublication} from '../host/ui/publication.ts'
import type {RuntimeTarget} from './runtime-target.ts'
import {runtimeModels, withModelAccess} from './models.ts'
import {openBrowser} from './interface.ts'
import {TerminalChat, redrawTerminal} from './terminal.ts'
import type {TerminalViewport, SessionView} from './terminal-workspace.ts'
import {showDocument, TerminalDocument} from './terminal-document.ts'
import {showSessionList} from './session-list.ts'
import {readContent, textOf} from '../adapters/content/parts.ts'
import {sessionMessages} from './session-messages.ts'
import {selectSessionAction} from './session-actions.ts'
import {manageSessions} from './session-manager.ts'
import {displaySessionId, resolveSessionId, sessionInactive, stopActiveSessions} from '../sdk/client/session-control.ts'

const bindingAddress = /^(?:package\/sha256:[a-f0-9]{64}|source)\/sha256:[a-f0-9]{64}$/

function looksLikePath(target: string): boolean {
  if (bindingAddress.test(target)) return false
  return target === '.' || target === '..'
    || /^(?:\.\.?[/\\]|[/\\]|[A-Za-z]:[/\\])/.test(target)
    || /[/\\]$/.test(target)
    || basename(target) === manifestFilename
    || target.endsWith('.md') || target.endsWith('.tgz')
    || (/[\\/]/.test(target) && !isPackageName(target))
}

function sinceTime(raw: string): number {
  const duration = /^([1-9][0-9]*)(s|m|h|d)$/.exec(raw)
  const units: Record<string, number> = {s: 1000, m: 60000, h: 3600000, d: 86400000}
  const since = duration ? Date.now() - Number(duration[1]) * units[duration[2]!]!
    : /^\d{4}-\d{2}-\d{2}T.*Z$/.test(raw) ? Date.parse(raw) : NaN
  if (!Number.isSafeInteger(since) || since < 0) throw new UsageError('Use --since with a UTC timestamp or a duration such as 1h.')
  return since
}

export async function executeCLI({command, args, options}: Invocation, signal: AbortSignal, runtime: RuntimeTarget | undefined, interaction = signal, viewport?: TerminalViewport): Promise<void> {
  let api: Berry | undefined, projectClient: Berry | undefined
  try {
    let target = args[0]!
    if (command === 'runtime start' && !foreground(options)) {
      const hostArgs = target ? [target] : []
      for (const name of localHostOptions) {
        const value = options.get('--' + name)
        if (value !== undefined) hostArgs.push('--' + name + '=' + value)
      }
      const showStage = options.has('--json') ? undefined : (stage: StartupStage) => console.error(startupStageLabel[stage] + '...')
      const {url, entries} = await withModelAccess(() => LocalEndpoint.ensure(signal, hostArgs, showStage), options, interaction)
      printLocalRuntime(url, entries, options.has('--json'))
      return
    }
    if (command === 'runtime stop') {
      await LocalEndpoint.stop(signal)
      console.log(options.has('--json') ? JSON.stringify({stopped: true}) : 'Local runtime stopped.')
      return
    }
    if (['<routine>', 'check', 'build', 'runtime start'].includes(command)) {
      const level = process.env.BERRY_LOG || (command === 'runtime start' ? 'warn' : undefined)
      let diagnostics: NodeLogging | undefined
      if (level) {
        const {NodeLogging, stderr} = await import('../adapters/log/node.ts')
        const artifactId = await buildArtifactId(packageRoot)
        diagnostics = new NodeLogging({service: 'cli', level, artifactId, write: async line => {
          await stderr(line)
          redrawTerminal()
        }})
      }
      try {
        if (command === 'runtime start') {
          const {serveLocal} = await import('./local-server.ts')
          const showStage = options.has('--json') || options.has('--stdio') ? undefined
            : (stage: StartupStage) => console.error(startupStageLabel[stage] + '...')
          await withModelAccess(() => serveLocal(args[0], options, signal, diagnostics?.log, showStage), options, interaction)
        } else {
          const {runSource} = await import('./source.ts')
          await runSource(command, target ?? '.', options, signal, diagnostics?.log)
        }
      }
      finally {await diagnostics?.close()}
      return
    }
    if (!runtime) throw new Error('Missing runtime selection')
    const admit = <T>(open: () => Promise<T>) => runtime.location.kind === 'local'
      ? withModelAccess(open, options, signal) : open()
    if (command === 'runtime secret set' || command === 'runtime secret remove') {
      const name = args[0]!
      if (!runtimeSecretName.test(name)) throw new UsageError('Use an uppercase environment variable name')
      const value = command === 'runtime secret remove' ? null : await credentialInput(name, signal)
      await runtime.setSecret(name, value, signal)
      printResult(command, {name}, options)
      return
    }
    if (command === 'runtime config') {
      const manage = await runtime.management(signal)
      const input = await argumentValue(options, '--input', signal)
      const revision = options.get('--revision')
      if (revision !== undefined && (input === undefined || !/^\d+$/.test(revision) || !Number.isSafeInteger(Number(revision))))
        throw new UsageError('Use --revision with a nonnegative integer and --input.')
      const current = revision === undefined ? configSnapshot(await manage('readRuntimeConfig')) : undefined
      const result = input === undefined ? current : configSnapshot(await manage('updateRuntimeConfig', undefined,
        {expected: current?.revision ?? Number(revision), config: input}))
      printResult(command, result, options)
      return
    }
    if (command === 'runtime models') {
      await runtimeModels(runtime, args, options, signal)
      return
    }
    const root = options.has('--workspace') ? resolve(options.get('--workspace')!) : undefined
    if (root !== undefined && runtime.location.kind !== 'local') throw new UsageError('--workspace requires a local runtime.')
    const position = options.get('--from')
    if (command === 'session fork' && !position) throw new UsageError('Use --from with a position from berry history entries.')
    let binding = command === 'run' ? target : options.get('--binding')
    const localTarget = binding && !bindingAddress.test(binding) ? await stat(binding, {throwIfNoEntry: false}) : undefined
    const hasFunction = !!binding && hasFunctionRef(basename(binding))
    if (binding && !hasFunction && !localTarget && looksLikePath(binding))
      throw new UsageError('Source path not found: ' + binding + '. Check the path and try again.')
    const file = hasFunction || binding?.endsWith('.md') && !!localTarget?.isFile()
    const project = !!localTarget || hasFunction
    const named = !!binding && !project && isPackageName(binding) && (runtime.managed || options.has('--export'))
    if (file && options.has('--export')) throw new UsageError('The source already selects the routine.')
    const json = options.has('--json')
    const background = options.has('--background')
    const interactive = !json && !!process.stdin.isTTY && !!process.stdout.isTTY
    const packageInterface = command === 'run' && !background && !file && !options.has('--export')
      && (interactive || !['--input', '--files', '--request-id'].some(flag => options.has(flag)))
    async function presentWeb(url: string, id?: string) {
      if (json) {
        console.log(JSON.stringify({id, url}))
        return
      }
      if (viewport) viewport.draw([url])
      else console.log(url)
      if (id && !viewport) {
        const {persist} = await api!.readSession(id, signal)
        console.error('Session ' + displaySessionId(id) + (persist ? ' is saved across runtime restarts.' : ' is temporary and will be lost when the runtime stops.'))
        console.error('Reopen with ' + sessionCommand('open', id))
      }
      await openBrowser(url, signal).catch(() => {signal.throwIfAborted(); if (!viewport) console.error('Open the URL above in your browser.')})
      if (viewport) await aborted(signal, viewport)
    }
    let sourceDigest: string | undefined
    await using sourceLifetime = new AsyncDisposableStack()
    let terminalUiDir: string | undefined
    if (project) {
      const {packSourceClosure} = await import('./source.ts')
      const closure = await packSourceClosure(binding!, signal, undefined, sourceLifetime)
      const rootPkg = closure.at(-1)!
      sourceDigest = rootPkg.sha256
      const pkgName = rootPkg.manifest.name
      if (!pkgName) throw new UsageError('Package berry.json must declare a "name" before running on a runtime server.')
      if (rootPkg.manifest.ui && packageInterface) {
        const ui = rootPkg.rootDir + '/' + rootPkg.manifest.ui
        if (!await hasWebInterface(ui)) terminalUiDir = ui
      }
      await admit(() => runtime.deployClosure(closure, signal))
      const entry = options.get('--export')
      binding = entry ? `${pkgName}/${entry}` : pkgName
    } else if (named) {
      binding = await runtime.installedEntry(binding!, options.get('--export'), signal)
    } else if (options.has('--export')) throw new UsageError('--export requires a package name or source.')
    if (command === 'run') target = binding!
    const runtimeConnection = await runtime.connection(signal)
    const useInterface = command === 'session open' ? !options.has('--after') && !options.has('--thread') : command === 'run' && packageInterface
    const openWeb = useInterface && !terminalUiDir && (command === 'session open' || project || named || interactive)
    api = new Berry(runtimeConnection)
    const openSessionView = (id: string, lifetime: AbortSignal, pane?: TerminalViewport) => executeCLI(
      {command: 'session open', args: [id], options: new Map()}, AbortSignal.any([signal, lifetime]), runtime, lifetime, pane)
    const visit = async (target: string, current?: string, focus = interaction, view?: SessionView) => {
      const id = await resolveSessionId(target, api!, focus)
      if (id === current) return view?.focusChat()
      const session = await api!.readSession(id, focus)
      if (session.call.outcome) {
        const details = sessionDetails(session)
        if (view) return view.details(details)
        if (command === 'session manage') return showDocument(new TerminalDocument('Session details', details), focus)
        return console.log(details)
      }
      if (view) await view.open((pane, lifetime) => openSessionView(id, lifetime, pane))
      else await openSessionView(id, focus)
    }
    if (target && command !== 'session start' && (command.startsWith('session ') || command.startsWith('history '))) target = await resolveSessionId(target, api, signal)
    async function connectTerminal(id: string, events?: AsyncGenerator<SessionEvent, void>, launch?: TerminalSource) {
      const {attachTerminalView, terminalAddress} = await import('./terminal-view.ts')
      const url = await terminalAddress(runtimeConnection, id, signal, launch, viewport).catch(error => {
        // A foreground run can still drain the stream acquired at admission.
        if (events && sessionInactive(error)) return null
        throw error
      })
      if (!url) return false
      // The presentation now owns its observation of the same session.
      await events?.return()
      if (json) console.log(JSON.stringify({id, kind: 'terminal', url: url + 'api/resource'}))
      else await attachTerminalView(url, interaction, viewport)
      return true
    }
    let admitted: string | undefined, terminal = false, outcomeStatus: string | undefined
    const reportFailureFor = async (error: unknown, persist?: boolean, requestId?: string) => reportSessionFailure({
      error, ...(api && {api}), ...(admitted && {sessionId: admitted}), ...(persist !== undefined && {persist}),
      ...(outcomeStatus && {outcomeStatus}), runtime: runtime.location.kind,
      cliArtifact: await buildArtifactId(packageRoot),
      ...(runtime.location.kind === 'local' && {logPath: LocalEndpoint.log}), json, ...(requestId && {requestId}),
    })
    async function openSession(client: Berry, id: string, initial?: {events: AsyncGenerator<SessionEvent, void>; receipt: Extract<SessionEvent, {type: 'admitted'}>; persist: boolean; stop: AbortController}) {
      if (useInterface && (interactive || !initial) && await connectTerminal(id, initial?.events)) return
      const view = openWeb ? await runtime!.sessionView(client, id, undefined, signal) : undefined
      if (view) return await presentWeb(view, id)
      if (initial) {
        if (!json) printResult(command, initial.receipt.value, options)
        else if (!project) console.log(JSON.stringify(initial.receipt))
      }
      const thread = options.get('--thread'), after = options.get('--after')
      let publication: HistoryEntry | undefined
      if (thread !== undefined) {
        const snapshot = await HistorySnapshot.open(client.history, {sessionId: id, published: true}, signal)
        for await (const page of snapshot) {
          publication = page.entries.find(e => e.thread === thread && e.type === 'thread.published')
          if (publication) break
        }
        if (!publication) throw new UsageError('Thread is not published in this session.')
      }
      let cursor = after
      let chat: TerminalChat | undefined

      async function* primary(connection: AbortSignal, includeInput: boolean) {
        const replay = () => client.streamSessionEvents(id, {after: cursor, includeInput}, connection)
        if (!initial) {
          if (!includeInput || thread !== undefined || cursor !== undefined) return yield* replay()
          for await (const frame of terminalFrames(viewport?.rows ?? process.stdout.rows, options => client.streamSessionEvents(id, options, connection))) yield* frame
          return
        }
        // Admission pins the original execution. A persisted session may park
        // at a checkpoint before its outcome, then resume from the last event.
        for await (const event of initial.events) {
          if (event.type === 'detached') {
            if (!initial.persist) throw new Error('The session detached before its outcome was available.')
            return yield* replay()
          }
          yield event
        }
      }
      async function observe(connection: AbortSignal, display?: TerminalDisplay) {
        using writer = new SessionOutput(process.stdout)
        let emitted = false
        for await (const event of primary(connection, !!display)) {
          if ('position' in event) cursor = event.position
          const publication = event.type === 'output' && (openWeb || display) ? readPublication(event.value) : undefined
          if (openWeb && publication?.format === 'html' && !publication.draft && !publication.actions.length) {
            const url = await runtime!.sessionView(client, id, publication.source.surface, connection)
            if (url) return url
          }
          if (project && json && openWeb && ['activity', 'progress', 'telemetry'].includes(event.type)) continue
          if (json) console.log(JSON.stringify(event))
          else if (event.type === 'input') {await display?.(event.value, 'input')}
          else if (event.type === 'output') {
            if (display && publication) continue
            let content
            // Ports also carry arbitrary application values with a "parts" field.
            if (display) try {content = readContent(event.value)} catch {}
            if (display && content) {
              const position = event.position
              for (const part of content.parts) {
                if (!viewport && chat && position && 'file' in part && TerminalDocument.supports(part))
                  chat.document(part.filename, lifetime => TerminalDocument.open(part, range => client.history.readFile({
                    sessionId: id, position, ref: part.file.$ref, ...(range && {range})}, lifetime), lifetime), event.more === undefined)
                else await display(textOf({parts: [part]}))
              }
              redrawTerminal()
            } else if (display) await display(event.value)
            else await writer.write(event.value, connection)
            emitted = true
          } else await writer.status(event, display)
          if (event.type === 'outcome') {
            outcomeStatus = event.value.status
            if (chat?.managingSessions && event.value.status === 'cancelled') {terminal = true; chat.notice('Session cancelled.'); return}
            const value = completedValue(event.value)
            terminal = true
            if (!json && !emitted && value !== null) {
              if (display) await display(value)
              else if (command === 'run') console.log(typeof value === 'string' ? value : JSON.stringify(value))
            }
          }
        }
      }
      let url: string | undefined
      const follow = async (connection: AbortSignal, display?: TerminalDisplay) => {
        if (!publication) {
          url = await observe(connection, display)
          return
        }
        using writer = new SessionOutput(process.stdout)
        const value = historyValues(id, query => client.history.readValue(query, connection))
        for await (const entry of client.history.follow(id, {published: true, from: after ?? publication.position}, connection)) {
          if (entry.position === after && entry.thread !== thread) throw new UsageError('Position belongs to another thread.')
          if (entry.thread !== thread) continue
          if (entry.position !== after) {
            if (json) console.log(JSON.stringify(entry))
            else if (entry.type === 'io.output') {
              const content = await value(entry, 'content')
              if (display) await display(content)
              else await writer.write(content, connection)
            } else if (display) await display(entry)
            else {writer.endLine(); console.error(entry.type, entry.binding ?? entry.status)}
          }
          if (entry.type === 'thread.finished' || entry.type === 'thread.published' && !activeSessionStatuses.some(s => s === entry.status)) return
        }
      }
      if (!interactive || publication?.expose === 'output') await follow(signal)
      else {
        chat = new TerminalChat(id, thread === undefined && !viewport ? (view, focus) =>
          manageSessions(client, id, target => visit(target, id, focus, view), focus, view) : undefined)
        const send = (line: string, request: string, connection: AbortSignal) =>
          client.writeSessionInput(id, {value: line, requestId: request, ...(thread !== undefined && {thread})}, connection)
        for (;;) {
          const page = await chat.attach(follow, send, signal, initial?.stop ?? new AbortController(), viewport)
          if (!page) break
          initial = undefined
          try {
            const action = await selectSessionAction(page, runtimeConnection.url, interaction)
            if (!action) continue
            if (action.command === 'input') {
              await send(action.target, randomUUID(), signal)
              continue
            }
            await visit(action.target, id)
            chat.notice('Returned to session ' + displaySessionId(id))
          } catch (error) {
            signal.throwIfAborted()
            if (!(error instanceof DOMException && error.name === 'AbortError')) chat.notice(cliNotice(error))
          }
        }
        if (terminal && !viewport) console.error('Session completed.')
      }
      if (url) await presentWeb(url, id)
    }
    if (command === 'session manage') {
      if (!interactive) throw new UsageError('The session manager needs a terminal. Use berry session list for tabular or JSON output.')
      await manageSessions(api, undefined, visit, interaction)
    } else if (command === 'session list' || command === 'history entries') {
      const raw = options.get('--limit'), after = options.get('--after'), from = options.get('--from')
      if (raw !== undefined && (!/^[1-9][0-9]*$/.test(raw) || Number(raw) > sessionPageLimit.maximum))
        throw new UsageError(`Choose a page limit from ${sessionPageLimit.minimum} to ${sessionPageLimit.maximum}`)
      const page = raw === undefined ? {} : {limit: Number(raw)}
      if (command === 'session list') {
        const since = options.get('--since'), status = options.get('--status'), sort = options.get('--sort') ?? 'updated'
        if (sort !== 'created' && sort !== 'updated') throw new UsageError('Use --sort created or --sort updated.')
        await showSessionList(api, {...page, sort, ...(since !== undefined && {since: sinceTime(since)}), ...(status && {status}),
          ...(after !== undefined && {after})}, options, signal, interactive ? interaction : undefined)
      } else {
        const history = {...page, ...(options.has('--ancestors') && {ancestors: true as const}), ...(options.has('--published') && {published: true as const}), ...(after !== undefined && {cursor: after}), ...(from !== undefined && {from})}
        printResult(command, await api.history.readEntries(target, history, signal), options)
      }
    } else if (command === 'session fork') {
      const title = options.get('--title')
      const requestId = options.get('--request-id') ?? randomUUID()
      const receipt = await api.forkSession(target, {position: position!, requestId, mode: options.has('--call-only') ? 'call' : 'continue',
        ...(binding !== undefined && {binding}), ...(title !== undefined && {title}),
        ...(options.has('--allow-effects') && {allowEffects: true})}, signal)
      printResult(command, receipt, options)
    } else if (command === 'session messages') {
      const raw = options.get('--last'), count = Number(raw ?? defaultMessageCount)
      if (raw !== undefined && (!/^[1-9][0-9]*$/.test(raw) || !Number.isSafeInteger(count))) throw new UsageError('Use a positive integer for --last.')
      printResult(command, await sessionMessages(api.history, target, count, signal), options)
    } else if (command === 'history search') {
      printResult(command, await api.history.searchEntries({sessionIds: [target], query: args[1]!}, signal), options)
    } else if (command === 'session export') {
      const file = args[1]!
      await publishFile(file, historySequence.encode(api, target, signal), 'create', signal)
      printResult(command, {file}, options)
    } else if (command === 'run' || command === 'session start' || command === 'session input write') {
      const files = await fileUploads(options, signal)
      if (command === 'session input write' && !options.has('--input') && !files.length) throw new UsageError('Use --input to send a message.')
      const input = await argumentValue(options, '--input', signal) ?? null
      let id: string | undefined
      let persisted = false
      try {
        const workspace = command === 'run' && useInterface && interactive && (named || project) && runtime.location.kind === 'local'
          ? await (await import('./terminal-view.ts')).terminalWorkspace(sourceDigest ?? target, signal, root) : null
        id = options.get('--request-id') ?? randomUUID()
        if (command === 'session input write') printResult(command, await api.writeSessionInput(target, {value: input, requestId: id, files,
          ...(options.has('--thread') && {thread: options.get('--thread')!})}, signal), options, target)
        else {
          const client = api
          const recordWorkspace = options.has('--record-workspace')
          const persist = !!workspace || options.has('--persist') || recordWorkspace
          persisted = persist
          const title = options.get('--title')
          const start = {binding: target, input, files, requestId: id, ...(recordWorkspace && {recordWorkspace: true as const}), ...(title !== undefined && {title}), ...(persist && {persist: true})}
          if (workspace) {
            const reuse = !recordWorkspace && !['--input', '--files', '--request-id', '--title'].some(flag => options.has(flag))
            admitted = reuse && workspace.session ? workspace.session : await admit(() => workspace.start(start))
            if (!await connectTerminal(admitted, undefined, {workspace: workspace.digest})) throw new Error('Workspace terminal is unavailable')
            return
          }
          if (root !== undefined) projectClient = LocalEndpoint.projectClient(await LocalEndpoint.read(), root)
          const starter = projectClient ?? client
          // A remote runtime cannot supply executable code to the operator's
          // terminal. Only the package explicitly launched here can do that.
          if (terminalUiDir && interactive && runtime.location.kind !== 'local') {
            const {connection, ...receipt} = await admit(() => client.startSession(start, signal, {ports: 'both'}))
            admitted = receipt.sessionId
            if (!await connectTerminal(admitted, undefined, {uiDir: terminalUiDir, ports: connection.token})) throw new Error('Terminal launch returned no interface')
          } else if (command === 'run' && !background) {
            const stop = new AbortController()
            const connection = AbortSignal.any([signal, stop.signal])
            // Keep the stream acquired at admission. A short-lived session can
            // finish and release its history before a second request attaches.
            const {events, receipt} = await admit(async () => {
              const events = starter.startSession(start, connection, {stream: true, ...(interactive && !projectClient && {ports: 'both'})})
              const first = (await events.next()).value
              if (first?.type !== 'admitted') throw new Error('Missing session admission')
              return {events, receipt: first}
            })
            admitted = receipt.value.sessionId
            try {
              await openSession(client, admitted, {events, receipt, persist, stop})
            } finally {await events.return()}
          } else {
            const receipt = await admit(() => starter.startSession(start, signal))
            admitted = receipt.sessionId
            printResult(command, receipt, options)
          }
        }
      } catch (error) {
        await reportFailureFor(error, persisted, id)
      }
    } else if (command === 'session events') {
      const tail = options.get('--tail')
      if (tail !== undefined && (!/^(0|[1-9]\d*)$/.test(tail) || Number(tail) > sessionPageLimit.maximum || options.has('--after')))
        throw new UsageError(`Use either --after POSITION or --tail 0..${sessionPageLimit.maximum}.`)
      for await (const event of api.streamSessionEvents(target, {after: options.get('--after'), ...(tail !== undefined && {tail: Number(tail)}), includeInput: options.has('--include-input')}, signal))
        console.log(JSON.stringify(event))
    } else if (command === 'session input close') {
      await api.closeSessionInput(target, signal)
      printResult(command, {sessionId: target}, options)
    } else if (command === 'session child stop') {
      await api.stopCurrentChildCall(target, args[1]!, signal)
      printResult(command, {sessionId: target, callId: args[1]!}, options)
    } else if (command === 'history value' || command === 'history file') {
      const source = {sessionId: target, position: args[1]!, ref: args[2]!}
      if (command === 'history value') console.log(JSON.stringify(await api.history.readValue(source, signal)))
      else {
        const response = await api.history.readFile(source, signal)
        await publishFile(args[3]!, response.body!, 'create', signal)
        printResult(command, {file: args[3]!}, options)
      }
    } else if (command === 'session open') {
      admitted = target
      try {await openSession(api, target)}
      catch (error) {
        if (viewport) throw error
        await reportFailureFor(error)
      }
    } else if (command === 'session read') printResult(command, await api.readSession(target, signal), options)
    else if (command === 'session rename') {
      await api.renameSession(target, args[1]!, signal)
      printResult(command, {id: target}, options)
    } else if (command === 'session delete') {
      await api.deleteSession(target, signal)
      printResult(command, {id: target}, options)
    } else if (command === 'session stop') {
      if (options.has('--all')) {
        const result = await stopActiveSessions(api, undefined, signal, id => api!.stopSession(id, signal),
          (id, error) => console.error(displaySessionId(id) + ': ' + cliNotice(error)))
        printResult(command, result, options)
        if (result.failed) process.exitCode = 1
      } else {
        await api.stopSession(target, signal)
        printResult(command, {id: target}, options)
      }
    }
    else throw new UsageError('Unknown command: ' + command)
  } catch (error) {
    if (runtime?.location.kind === 'local' && error instanceof ApiError && error.problem.reason === 'INCOMPATIBLE_SESSION_LIST')
      throw new Error(error.message + ' Use the CLI build that started this local runtime to finish active work.', {cause: error})
    throw error
  } finally {projectClient?.dispose(); api?.dispose()}
}
