import {isAbsolute, relative, resolve} from 'node:path'
import type {BrowserContext} from 'playwright-core'
import type {Part} from '../../machine/ports/content.ts'
import {replayScript, type Operation} from '../../adapters/code/script.ts'
import {navigationURL} from './navigation.ts'

// The Playwright page API a verification script may use: page operations and
// readers only. Context, network routing, request APIs, listeners, files the
// page writes and closing belong to the browser's owner, never to a script.
const operations = new Set(['goto', 'reload', 'goBack', 'goForward', 'waitForURL', 'waitForLoadState', 'waitForTimeout',
  'waitForSelector', 'waitForFunction', 'url', 'title', 'content', 'setViewportSize', 'viewportSize',
  'locator', 'getByRole', 'getByText', 'getByLabel', 'getByPlaceholder', 'getByTestId', 'getByAltText', 'getByTitle', 'frameLocator',
  'mainFrame', 'keyboard', 'mouse', 'evaluate', 'evaluateAll', 'screenshot', 'click', 'dblclick', 'fill', 'type',
  'pressSequentially', 'press', 'check', 'uncheck', 'setChecked', 'selectOption', 'setInputFiles', 'hover', 'focus', 'blur', 'clear',
  'tap', 'dragTo', 'dispatchEvent', 'scrollIntoViewIfNeeded', 'selectText', 'textContent', 'innerText', 'innerHTML',
  'inputValue', 'getAttribute', 'isVisible', 'isHidden', 'isEnabled', 'isDisabled', 'isChecked', 'isEditable', 'count', 'all',
  'first', 'last', 'nth', 'filter', 'and', 'or', 'waitFor', 'boundingBox', 'allTextContents', 'allInnerTexts', 'ariaSnapshot',
  'contentFrame', 'owner', 'down', 'up', 'insertText', 'move', 'wheel'])

type Step = Readonly<{name: string; args?: readonly unknown[]}>
export type ScriptOutcome = Readonly<{completed: boolean; value: unknown; error?: string; parts: readonly Part[]}>

// Runs one verification script whole against a page of its own. The script
// runs in the machine's guest JavaScript runtime and is replayed from the start
// after each page operation it issues; only this owner touches the page.
export async function runScript(context: BrowserContext, code: string, workspace: string, signal: AbortSignal): Promise<ScriptOutcome> {
  const page = await context.newPage(), errors: string[] = [], images: Part[] = [], recorded: Operation[] = []
  page.setDefaultTimeout(10000)
  page.setDefaultNavigationTimeout(20000)
  // A verification script answers its own dialogs the way a person confirms.
  page.on('dialog', dialog => {void dialog.accept().catch(() => {})})
  page.on('pageerror', error => {if (errors.length < 20) errors.push('Page error: ' + error.message)})
  page.on('console', message => {if (message.type() === 'error' && errors.length < 20) errors.push('Console error: ' + message.text())})
  const finish = (outcome: Omit<ScriptOutcome, 'parts'>): ScriptOutcome => ({...outcome, parts: [...images, ...errors.map(text => ({text}))]})
  try {
    for (;;) {
      signal.throwIfAborted()
      let round
      try { round = replayScript(code, recorded) }
      catch (error) { return finish({completed: false, value: null, error: (error as Error).message}) }
      if (round.outcome) return finish('value' in round.outcome ? {completed: true, value: collect(round.outcome.value)}
        : {completed: false, value: null, error: round.outcome.error})
      if (!round.issued.length) return finish({completed: false, value: null, error: 'The script waits for something that never settles'})
      if (recorded.length + round.issued.length > 2000) return finish({completed: false, value: null, error: 'A script performs at most 2000 page operations'})
      recorded.push(...await Promise.all(round.issued.map(async request => {
        const chain = JSON.parse(request) as Step[]
        try { return {request, value: represent(await perform(chain), chain)} }
        catch (error) { return {request, error: (error as Error).message} }
      })))
    }
  } finally { await page.close().catch(() => {}) }

  async function perform(chain: readonly Step[]): Promise<unknown> {
    let value: unknown = page, described = 'page'
    for (const step of chain) {
      if (!operations.has(step.name)) throw new Error(`${described}.${step.name} is not available to a verification script`)
      const owner = value as Record<string, unknown>, member = owner[step.name]
      described += '.' + step.name
      if (!step.args) {value = member; continue}
      if (typeof member !== 'function') throw new Error(`${described} is not a method`)
      const args = await Promise.all(step.args.map(argument))
      admit(step.name, args)
      try {value = await (member as (...args: unknown[]) => unknown).apply(owner, args)}
      catch (error) {throw new Error(`${described}: ${error instanceof Error ? error.message : String(error)}`)}
    }
    return value
  }

  async function argument(value: unknown): Promise<unknown> {
    if (Array.isArray(value)) return Promise.all(value.map(argument))
    if (!value || typeof value !== 'object') return value
    const held = value as {$chain?: Step[]; $function?: string}
    if (held.$chain) return perform(held.$chain)
    // Playwright sends a function's source to the page and calls it there;
    // this stand-in carries that source and never runs it in this process.
    if (typeof held.$function === 'string') {const source = held.$function; return Object.assign(() => {}, {toString: () => source})}
    return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key, child]) => [key, await argument(child)])))
  }

  // Navigation stays on the web; files come only from the workspace; nothing
  // a script calls may write a file of this process.
  function admit(name: string, args: unknown[]) {
    if (name === 'goto') navigationURL(String(args[0]))
    if (name === 'setInputFiles') {
      const inside = (file: unknown) => {
        if (typeof file !== 'string') throw new Error('setInputFiles takes workspace file paths')
        const path = resolve(workspace, file), from = relative(workspace, path)
        if (from.startsWith('..') || isAbsolute(from)) throw new Error('setInputFiles reads files inside the workspace only')
        return path
      }
      args[0] = Array.isArray(args[0]) ? args[0].map(inside) : inside(args[0])
    }
    for (const option of args.slice(name === 'setInputFiles' ? 1 : 0)) if (option && typeof option === 'object' && !Array.isArray(option) && 'path' in option)
      throw new Error(`${name}: a script returns data; it does not write files`)
  }

  // Page objects stay with this owner. The script holds a locator, frame or
  // input device as the chain that finds it again; other objects, such as a
  // navigation's response, return no data. A screenshot is returned as data.
  function represent(value: unknown, chain: readonly Step[]): unknown {
    // Recognized by form: the bundled client's class names are not its public API.
    const found = (item: unknown) => !!item && typeof item === 'object' && ['locator', 'insertText', 'wheel'].some(name => typeof (item as Record<string, unknown>)[name] === 'function')
    if (value instanceof Uint8Array) return {$image: Buffer.from(value).toString('base64')}
    if (Array.isArray(value)) return value.map((item, index) => found(item) ? {$chain: [...chain.slice(0, -1), {name: 'nth', args: [index]}]} : represent(item, chain))
    if (found(value)) return {$chain: chain}
    if (value && typeof value === 'object') return value.constructor?.name === 'Object'
      ? Object.fromEntries(Object.entries(value).map(([key, child]) => [key, represent(child, chain)])) : null
    return value
  }

  // A returned screenshot becomes an image the model sees; the rest is data.
  function collect(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(collect)
    if (value && typeof value === 'object') {
      const image = (value as {$image?: unknown}).$image
      if (typeof image === 'string') {
        if (images.length >= 4) return '[image omitted: a script returns at most four images]'
        images.push({mediaType: image.startsWith('/9j/') ? 'image/jpeg' : 'image/png', raw: image})
        return `[image ${images.length}]`
      }
      if ('$chain' in value) return '[page object]'
      return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, collect(child)]))
    }
    return value
  }
}
