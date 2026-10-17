import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import type {DesktopSession} from '../windows/session.ts'
import type {Execution} from '../../server/protocol.ts'

// What consumer journeys share: a person types one request, watches a long
// answer, and then uses the page it produced.

export const outputs = (view: Execution) => Object.values(view.ports).flatMap(port => port.records.filter(record => record.direction === 'output'))
export const latest = (view: Execution) => Math.max(0, ...outputs(view).map(record => record.sequence))

// The conversation of `agent` that received the person's message. Message
// contents are read from the port; an execution view does not carry them.
export async function receiving(session: DesktopSession, agent: string, text: string): Promise<string> {
  const received = async (execution: string) => {
    for (let after = 0; ;) {
      const page = await session.api.read(execution, after, session.signal)
      if (page.records.some(record => record.direction === 'input' && JSON.stringify(record.content).includes(text))) return true
      if (!page.more || page.cursor <= after) return false
      after = page.cursor
    }
  }
  for (;;) {
    for (const item of (await session.api.sessions(session.signal)).filter(item => item.name === agent)) if (await received(item.executionId)) return item.id
    await delay(500, undefined, {signal: session.signal})
  }
}

export async function current(session: DesktopSession, sessionId: string): Promise<Execution> {
  const item = (await session.api.sessions(session.signal)).find(item => item.id === sessionId)
  assert.ok(item, 'The conversation disappeared')
  const view = await session.api.inspect(item.executionId, session.signal)
  assert.equal(view.outcome, null, 'The conversation ended')
  return view
}

// A long answer is reviewed as the person sees it: the screen after 30 seconds,
// after two minutes, and when the answer is done. A screen the answer already
// passed is not recorded again.
export async function watch(session: DesktopSession, sessionId: string, done: (view: Execution) => boolean,
  names: Readonly<{early: string; later: string; ready: string}>): Promise<Execution> {
  const started = Date.now()
  const until = async (ms: number) => {
    for (;;) {
      const view = await current(session, sessionId)
      if (done(view) || Date.now() - started >= ms) return view
      await delay(2000, undefined, {signal: session.signal})
    }
  }
  // The work's account never scrolls inside the conversation: a long one showed
  // a scrollbar of its own, and its latest steps are what the person follows.
  const seen = async (ms: number) => {
    const view = await until(ms)
    assert.ok(!await session.page.getByTestId('conversation-history').getByLabel('Activity', {exact: true}).evaluateAll(accounts => accounts.some(account =>
      [account, ...account.querySelectorAll('*')].some(node => node.scrollHeight > node.clientHeight + 1 && ['auto', 'scroll'].includes(getComputedStyle(node).overflowY)))),
    'The work account scrolls inside the conversation')
    return view
  }
  let view = await current(session, sessionId)
  for (const [name, ms] of [[names.early, 30000], [names.later, 120000]] as const) if (!done(view)) view = await session.step(name, () => seen(ms))
  return session.step(names.ready, () => seen(Infinity))
}

// A running service the conversation produced, with its address.
export async function served(session: DesktopSession) {
  const services = await session.api.resource('services', session.signal) as {items: {name: string; status: string; observation?: {url?: string; ready?: boolean}}[]}
  return services.items.find(item => item.status === 'running' && item.observation?.ready && item.observation.url)
}

// A separate, hidden application window shows a produced page as a browser
// would; steps on it record its screen.
export async function browse(session: DesktopSession, viewport: Readonly<{width: number; height: number}>) {
  const opened = session.app.waitForEvent('window')
  await session.app.evaluate(({BrowserWindow}) => {
    const window = new BrowserWindow({show: false, webPreferences: {nodeIntegration: false, contextIsolation: true, sandbox: true}})
    void window.loadURL('about:blank')
  })
  const page = await opened, errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('response', response => {if (response.status() >= 400) errors.push(`HTTP ${response.status()}: ${response.url()}`)})
  await page.setViewportSize(viewport)
  return {page, errors}
}
