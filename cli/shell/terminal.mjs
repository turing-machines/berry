import {get} from 'node:http'
import * as sdk from '../../sdk/node/index.ts'
import {managementClient} from '../../sdk/client/management.ts'
import {LocalEndpoint} from '../local-endpoint.ts'
import {createSurfaceFactory} from './panes.mjs'
import {createWorkbench} from './workbench.mjs'
import {openWorkspace} from './workspace.ts'

// Keep one operator connection open while the workbench uses the project's
// files and terminals. The workspace owns PTYs across client reconnects.
async function localWorkspace(stop) {
  const {signal} = stop
  await LocalEndpoint.ensure(signal)
  const access = await LocalEndpoint.read()
  const response = await new Promise((resolve, reject) => {
    const request = get(access.url + LocalEndpoint.terminalPath, {signal, headers: {
      authorization: 'Bearer ' + access.managementToken,
      [LocalEndpoint.workspaceHeader]: encodeURIComponent(process.cwd()),
    }}, resolve)
    request.once('error', reject)
    request.setTimeout(15000, () => request.destroy(new Error('Workspace connection timed out')))
  })
  response.setTimeout(0)
  response.once('close', () => stop.abort(new Error('Local runtime disconnected')))
  if (response.statusCode !== 200) {
    response.resume()
    throw new Error('Cannot open workspace (HTTP ' + response.statusCode + ')')
  }
  const directory = response.headers['x-berry-state']
  const address = response.headers['x-berry-terminal']
  const project = response.headers[LocalEndpoint.workspaceHeader]
  if (!project || !directory || !address) throw new Error('Incomplete workspace connection')
  const root = decodeURIComponent(project)
  return {
    root, directory: decodeURIComponent(directory),
    host: sdk.terminalHost({BERRY_TERMINAL_HOST_URL: address}),
    starter: LocalEndpoint.projectClient(access, root),
  }
}

export async function runShell(runtime, signal) {
  const stop = new AbortController()
  const abort = () => stop.abort(signal.reason)
  signal.throwIfAborted()
  signal.addEventListener('abort', abort, {once: true})
  let local, api, workspace
  try {
    if (runtime.location.kind === 'local') local = await localWorkspace(stop)
    const lifetime = stop.signal
    api = new sdk.Berry(await runtime.connection(lifetime))
    let transport
    const management = managementClient(async (...args) => {
      transport ??= runtime.management(lifetime)
      return (await transport)(...args)
    })
    let workbench, defaultAgent
    const warnings = []
    try {if (local) workspace = openWorkspace(local.directory)}
    catch (error) {warnings.push(error.message)}
    try {
      defaultAgent = await runtime.defaultAgent()
      if (local) await runtime.syncDefaultAgent(lifetime, false)
    }
    catch (error) {warnings.push(error.message)}

    const listeners = new Set()
    const notifySessionsChanged = () => {for (const fn of listeners) fn()}
    const env = {
      api, management, signal: lifetime, defaultAgent, root: local?.root,
      host: local?.host ?? sdk.terminalHost({}),
      async *startChat(command, signal) {
        if (!command.binding) throw new Error('No default chat agent installed. Open Packages to choose an agent.')
        if (local) await runtime.installedEntry(command.binding, undefined, signal)
        yield* (local?.starter ?? api).startSession(command, signal, {stream: true, ports: 'both'})
      },
      starter: local?.starter ?? api,
      defaults: workspace?.view?.defaults,
      onDefaultsChanged: () => workbench?.save(),
      onOpenOther: (surface, giveFocus) => workbench?.openInOther('chat', surface, giveFocus),
      notifySessionsChanged,
      onSessionsChanged: fn => {listeners.add(fn); return () => listeners.delete(fn)},
      onSessionDeleted: id => {
        workbench?.closeSession(id)
        notifySessionsChanged()
      },
    }
    const factory = createSurfaceFactory(sdk, env)
    workbench = createWorkbench(sdk, {
      workspace,
      factory,
      defaultSurface: index => index === 0 ? factory.newChat() : factory.panels.sessions.open(),
      signal: lifetime,
      onReady: () => {
        if (local) void factory.readGenerationModel().then(view => {
          if (!lifetime.aborted && !view.configured) workbench.openModal(factory.runtime('providers'))
        }).catch(() => {})
      },
    })
    if (warnings.length) workbench.notice(warnings.join(' · '))
    await workbench.run()
    if (!signal.aborted) lifetime.throwIfAborted()
  } finally {
    signal.removeEventListener('abort', abort)
    stop.abort()
    api?.dispose()
    local?.starter.dispose()
    workspace?.close()
  }
}
