import {pathToFileURL} from 'node:url'
import {createSurfaceFactory} from './panes.mjs'
import {createWorkbench} from './workbench.mjs'

const sdk = await import(pathToFileURL(process.env.BERRY_SDK_MODULE).href)
const {terminalHost, terminalSession} = sdk

const session = terminalSession()
const host = terminalHost()

const done = new AbortController()
let workbench = null
let initialSessionId = session.id || null

const sessionListeners = new Set()
const notifySessionsChanged = () => {for (const fn of sessionListeners) fn()}
const onSessionsChanged = fn => {sessionListeners.add(fn); return () => sessionListeners.delete(fn)}
const onSessionDeleted = id => {
  if (id === initialSessionId) initialSessionId = null
  workbench?.closeSession(id)
  notifySessionsChanged()
}

let workspace, storageError
try {workspace = sdk.openWorkspace(process.env.BERRY_TERMINAL_STATE_DIR, session.id)}
catch (error) {storageError = error.message}
let shellDefaults = workspace?.view?.defaults

const env = {
  session,
  api: session.api,
  host,
  readDefaults: () => shellDefaults,
  writeDefaults: next => {
    shellDefaults = next
    workbench?.save()
  },
  onOpenOther: (surface, giveFocus) => workbench?.openInOther('chat', surface, giveFocus),
  notifySessionsChanged,
  onSessionsChanged,
  onSessionDeleted,
}
const factory = createSurfaceFactory(sdk, env)

workbench = createWorkbench(sdk, {
  workspace,
  readDefaults: env.readDefaults,
  factory,
  defaultSurface: index => index === 0
    ? (initialSessionId ? factory.openSession(initialSessionId, '', 'running', 'berry.shell') : factory.newShellChat())
    : factory.panels.sessions.open(),
  signal: done.signal,
  onReady: () => {
    void factory.readGenerationModel().then(view => {
      if (!done.signal.aborted && !view.configured) workbench.openModal(factory.runtime('providers'))
    }).catch(() => {})
  },
})

if (storageError) workbench.notice('Could not open saved workspace · ' + storageError)

try {
  await workbench.run()
} finally {
  done.abort()
  workspace?.close()
  session.dispose()
}
