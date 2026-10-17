import {BrowserResource} from '../../machine/browser.ts'
import {fitImage} from '../../adapters/images/image.ts'
import type { createConnection } from '@playwright/mcp'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { BrowserContext } from 'playwright-core'
import { mkdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve, join, relative, isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import { address, immutable, type Json } from '../../machine/memory/value.ts'
import { BrowserView } from './view.ts'
import type { SandboxConnection } from '../../adapters/sandbox/connection.ts'
import { navigationGuidance, navigationURL, observationGuidance } from './navigation.ts'
import { validateDefinition, validateInput, type Schema, type ToolDefinition } from '../../machine/control/tool-definition.ts'
import type { Tool, ToolResult } from '../../machine/control/tool.ts'
import type { Part } from '../../machine/ports/content.ts'
import { runScript } from './script.ts'

export const browserOperations = Object.freeze(['navigate', 'navigate_back', 'snapshot', 'click', 'type',
  'press_key', 'select_option', 'file_upload', 'tabs', 'close', 'handle_dialog', 'take_screenshot',
  'console_messages', 'network_requests', 'network_request'])

export type BrowserConfiguration = Readonly<{ workspace: string; profile: string; headless: boolean;
  environment: Readonly<Record<string, string>>; executablePath?: string; cdpEndpoint?: string; embedded?: boolean }>

// Playwright MCP names this operation browser_run_code_unsafe because it runs
// code in its own process. Here the code runs in the machine's guest
// JavaScript runtime, which has no host capability; only page operations
// reach the browser, on a page of the script's own.
const runCode = immutable({name: 'browser_run_code', description: 'Run a Playwright script whole, as one verification: a JavaScript function such as async page => { await page.goto(url); await page.getByRole("button", {name: "Add"}).click(); return await page.getByRole("status").textContent() }. It is invoked with page, a fresh page of the shared browser closed afterwards. Use the Playwright page and locator API: navigation, getByRole/getByLabel/getByText locators, click, fill, setInputFiles with workspace paths, textContent, inputValue, isVisible, evaluate in the page, screenshot. Dialogs are accepted. The script cannot read files, start processes, route requests or write files; return what it observed. Its returned value, any returned screenshots as images, and the page errors are the result; a thrown error stops it and is reported with the operation that failed. Write the script once in a file in the workspace and run it with filename to repeat the same check after a change.',
  input: {type: 'object' as const, properties: {
    code: {type: 'string' as const, description: 'A JavaScript function invoked with page, for example async page => { ... }.'},
    filename: {type: 'string' as const, description: 'A workspace file containing that function. Relative paths resolve against the workspace root. Give code or filename.'}},
    additionalProperties: false}, output: {type: 'object' as const}})

const borrowedCloseGuidance = 'This connection borrows an external browser. browser_close releases the connection without requesting closure of external pages or the browser service. To close a particular tab, use browser_tabs with action close and its current index. A disconnected local view does not prove that an external page was closed.'

// Preserve validation, dropping only annotations that Berry does not store.
function schema(value: Record<string, unknown>): Schema {
  const { $schema, default: defaultValue, properties, items, ...rest } = value
  return { ...rest,
    ...(properties ? { properties: Object.fromEntries(Object.entries(properties as Record<string, Record<string, unknown>>)
      .map(([key, child]) => [key, schema(child)])) } : {}),
    ...(items ? { items: schema(items as Record<string, unknown>) } : {}),
  } as Schema
}

export class PlaywrightBrowserResource extends BrowserResource {
  readonly view: BrowserView
  readonly #configuration: BrowserConfiguration
  #client: Client | undefined
  #server: Awaited<ReturnType<typeof createConnection>> | undefined
  #tools: readonly Tool[] = []
  #version = ''
  #opening: Promise<this> | undefined
  #context: Promise<BrowserContext> | undefined
  #pending = 0
  #tail = Promise.resolve()
  #closed = false
  #closing: Promise<void> | undefined
  readonly #lifetime = new AbortController()
  readonly #sandbox: SandboxConnection | undefined
  #signal: AbortSignal | undefined

  // A hosted machine's browser runs in its sandbox; this side drives it over
  // the DevTools protocol and owns no browser process.
  constructor(component: string, configuration: BrowserConfiguration, sandbox?: SandboxConnection) {
    const captured = immutable({...configuration, workspace: resolve(configuration.workspace), profile: resolve(configuration.profile),
      embedded: configuration.embedded ?? false})
    // The desktop host owns a stable profile behind a disposable CDP locator.
    // A user-selected remote endpoint is its configured scope, not that host.
    // Unrelated inherited environment values do not replace a browser binding.
    const {environment: _environment, cdpEndpoint, ...scope} = captured
    super(component, 'browser', address({component, configuration: {...scope,
      ...(!captured.embedded && cdpEndpoint ? {cdpEndpoint} : {})}, ...(sandbox ? {sandbox: sandbox.version} : {})}))
    this.#sandbox = sandbox
    this.#configuration = captured
    this.view = new BrowserView(async (name, args, signal) => {
      const tool = this.tools.find(tool => tool.definition.name === `${this.component}.${name.slice('browser_'.length)}`)!
      const result = await this.#execute({...tool.definition, name}, args, {id: 'browser-user', signal}, false)
      if (result.isError) throw new Error('Browser rejected the operation; refresh before trying again')
    }, (action, signal) => this.#operate(signal, action, false), configuration.embedded ?? false)
  }

  get tools(): readonly Tool[] {return this.#tools}
  get version(): string {return this.#version}

  open(): Promise<this> {
    if (this.#closed) return Promise.reject(new Error('Browser is closed'))
    return this.#opening ??= (async () => {
      const configuration = this.#configuration
      const {workspace} = configuration
      const client = this.#client = new Client({name: 'berry', version: '0.1.0'}, {capabilities: {roots: {}}})
      client.setRequestHandler(ListRootsRequestSchema, () => ({roots: [{uri: pathToFileURL(workspace).href, name: 'Workspace'}]}))
      // The browser driver loads with the first opening, not with every
      // runtime process that only declares this component.
      const {createConnection} = await import('@playwright/mcp')
      const server = this.#server = await createConnection({webmcp: false, codegen: 'none', imageResponses: 'allow', snapshot: {mode: 'none'},
        outputDir: join(workspace, 'browser'), outputMaxSize: 64 * 1024 * 1024,
        timeouts: {action: 10000, navigation: 20000, settle: 250},
      }, () => this.#open())
      const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair()
      try {
        await server.connect(serverTransport)
        await client.connect(clientTransport)
        const listed = await client.listTools({}, {timeout: 5000})
        const definitions = browserOperations.map(operation => {
          // Upstream protocol names stay at this integration boundary. They are
          // not callable aliases on the Berry machine.
          const name = `browser_${operation}`
          const tool = listed.tools.find(tool => tool.name === name)
          if (!tool) throw new Error(`Required browser tool is unavailable: ${name}`)
          const definition = immutable({name, description: (tool.description ?? name)
            + ' ' + observationGuidance(name)
            + (name === 'browser_close' && configuration.cdpEndpoint ? ' ' + borrowedCloseGuidance : '')
            + (['browser_navigate', 'browser_tabs'].includes(name) ? ' ' + navigationGuidance : ''),
            input: schema(tool.inputSchema), output: {type: 'object' as const}})
          validateDefinition(definition)
          return definition
        })
        definitions.push(runCode)
        this.#version = address({implementation: 'playwright-mcp-0.0.82-v2', resource: this.identity, definitions})
        this.#tools = Object.freeze(definitions.map(definition => Object.freeze({definition: {...definition,
          name: `${this.component}.${definition.name.slice('browser_'.length)}`, title: definition.name.slice('browser_'.length).replaceAll('_', ' '),
          description: definition.description.replace(new RegExp(`\\bbrowser_(${browserOperations.join('|')})\\b`, 'g'),
            (_name, operation: string) => `${this.component}.${operation}`)},
          execute: (args: unknown, call: Parameters<Tool['execute']>[1]) => definition === runCode ? this.#run_code(args, call) : this.#execute(definition, args, call)})))
        if (configuration.cdpEndpoint) await this.#open()
        if (this.#closed) throw new Error('Browser is closed')
        return this
      } catch (error) {await client.close(); await server.close(); throw error}
    })()
  }

  #open(): Promise<BrowserContext> {
    if (this.#closed) throw new Error('Browser is closed')
    this.#signal?.throwIfAborted()
    if (!this.#context) {
      const configuration = this.#configuration, sandbox = this.#sandbox
      if (!sandbox) mkdirSync(configuration.profile, { recursive: true, mode: 0o700 })
      const pending = import('playwright-core').then(({chromium}) => sandbox ? sandbox.browser().then(endpoint => chromium.connectOverCDP(endpoint, {timeout: 20000}))
        .then(browser => browser.contexts()[0] ?? browser.newContext())
        : configuration.cdpEndpoint ? chromium.connectOverCDP(configuration.cdpEndpoint, {
        // CDP attachment keeps the native viewport. Apply the driver's ordinary
        // download policy through BrowserHost's guest-only protocol bridge.
        timeout: 20000,
      }).then(browser => browser.contexts()[0]!) : chromium.launchPersistentContext(configuration.profile, {
        channel: 'chromium', chromiumSandbox: true, headless: configuration.headless,
        viewport: { width: 1280, height: 800 }, timeout: 20000,
        env: { ...configuration.environment },
        ...(configuration.executablePath ? { executablePath: configuration.executablePath } : {}),
      }))
      this.#context = pending
      void pending.then(context => {
        if (!this.#closed) this.view.attach(context)
        context.on('close', () => { if (this.#context === pending) this.#context = undefined })
      }, () => { if (this.#context === pending) this.#context = undefined })
    }
    return this.#context
  }

  async #stop(): Promise<void> {
    const pending = this.#context
    if (!pending) return
    try {
      const context = await pending
      // Playwright may expose targets from several external contexts through
      // this CDP context. Disconnect; never infer page ownership from that view.
      if (this.#configuration.cdpEndpoint || this.#sandbox) await context.browser()?.close()
      else await context.close()
    }
    finally { if (this.#context === pending) this.#context = undefined }
  }

  async #execute(definition: ToolDefinition, args: unknown, call: Parameters<Tool['execute']>[1], model = true): Promise<ToolResult> {
    validateInput(definition, args)
    call.signal.throwIfAborted()
    if (this.#closed) throw new Error('Browser is closed')
    if (['browser_navigate', 'browser_tabs'].includes(definition.name)) {
      const url = (args as {url?: string}).url
      if (url !== undefined) {
        try { navigationURL(url) }
        catch (error) { return {isError: true, content: `Navigation refused before changing any page or tab. ${(error as Error).message}`} }
      }
    }
    if (!model && this.#pending) return { isError: true, content: 'Browser is busy; this call did not act.' }
    // A screenshot a model reads is a JPEG unless it names a format or a file:
    // as PNG, one viewport of a photographic site took 1.16 MB of the result and
    // the full page exceeded it, so the observer captured the page again.
    const screenshot = model && definition.name === 'browser_take_screenshot'
      && (args as {type?: unknown}).type === undefined && (args as {filename?: unknown}).filename === undefined
    const sent = (screenshot ? {...args as object, type: 'jpeg'} : args) as Record<string, unknown>
    return this.#operate(call.signal, async signal => {
      this.view.prepare(definition.name, args as Json)
      const response = await this.#client!.callTool({ name: definition.name, arguments: sent },
        undefined, { signal, timeout: 45000 })
      // MCP disposes its tracking; the resource releases its own context/use.
      if (definition.name === 'browser_close' && response.isError !== true) await this.#stop()
      const content = [...response.content as { type: string; text?: string; data?: string; mimeType?: string }[]]
      if (definition.name === 'browser_console_messages' && (args as {all?: boolean}).all === true) {
        content.push({type: 'text', text: 'Historical console diagnostics were requested with all:true. Entries can belong to earlier navigations and earlier site revisions; compare each entry URL with the page under inspection. Use all:false or omit all for current-navigation diagnostics. Retained earlier errors are evidence of that earlier page, not proof that the current revision still fails.'})
      }
      if (definition.name === 'browser_close' && response.isError !== true && this.#configuration.cdpEndpoint) {
        content.push({type: 'text', text: `Connection owner observation: released the borrowed CDP connection without requesting closure of external pages or the browser service. The SDK close result does not confirm closure of an external page. Reconnect and use ${this.component}.tabs with action close and the current tab index to close a particular page.`})
      }
      if (definition.name === 'browser_take_screenshot' && response.isError !== true
        && typeof (args as {filename?: unknown}).filename === 'string' && !content.some(block => block.type === 'image')) {
        content.push({type: 'text', text: 'Screenshot saved as requested, but filename selected file-only output: no pixels were returned to this call. Read the exact saved file with a granted media reader to inspect this capture. For future inline visual observations, omit filename; the image will still be saved automatically. This file link alone cannot establish visual correctness.'})
      }
      // MCP reports a pending chooser/dialog in the action result. Its ordinary
      // page readers cannot run until that modal is handled; do not manufacture
      // observation errors for a successful action that opened a chooser.
      const modal = content.some(block => block.type === 'text' && /### Modal state\n- \[[^\n]+\]: can be handled by /.test(block.text ?? ''))
      if (response.isError !== true) await this.view.completed(definition.name, args as Json, modal)
      signal.throwIfAborted()
      const page = this.view.page
      if (page) content.unshift({ type: 'text', text: 'Observed browser page: ' + JSON.stringify(page) })
      if (model && page && !modal && !['browser_console_messages', 'browser_network_requests', 'browser_network_request'].includes(definition.name)) {
        // Automatic SDK snapshots are file links. Explicit snapshots return the
        // state inline, before another model turn can miss transient feedback.
        // Observation failure cannot turn an already performed action into refusal.
        const observations = [
          ...(!['browser_snapshot', 'browser_take_screenshot'].includes(definition.name)
            ? [{name: 'browser_snapshot', arguments: {depth: 5}, label: `Page state after ${this.component}.${definition.name.slice('browser_'.length)} (observed data, depth 5; request a full or targeted ${this.component}.snapshot for deeper content)`}] : []),
          {name: 'browser_console_messages', arguments: {level: 'error'}, label: 'Page console errors (observed data)'},
        ]
        for (const read of observations) {
          try {
            const observation = await this.#client!.callTool({name: read.name, arguments: read.arguments}, undefined, {signal, timeout: 5000})
            content.push({type: 'text', text: `${read.label}${observation.isError === true ? ' unavailable.' : ':'}`})
            content.push(...observation.content as typeof content)
          } catch {
            signal.throwIfAborted()
            content.push({type: 'text', text: `${read.label} unavailable after ${this.component}.${definition.name.slice('browser_'.length)}, call ${call.id}. Read ${this.component}.${read.name.slice('browser_'.length)} before claiming the result is verified. The observation failure does not undo the preceding action; inspect its effect before considering a repeat.`})
          }
        }
        try {
          const rendering = await this.view.rendering()
          signal.throwIfAborted()
          content.push({type: 'text', text: 'Page rendering (observed data, selected main frame): '
            + JSON.stringify(rendering) + '\nfirst_screen "empty" means a person opening this page sees nothing in its first screen; failed names each resource'
            + ' the page could not load and why, and loading those still arriving. visible_hidden lists elements marked hidden that CSS still renders; inspect their visibility rules.'
            + ' weight is what a visitor downloads in bytes, with its three largest resources.'})
        } catch {
          signal.throwIfAborted()
          content.push({type: 'text', text: 'Page rendering observation unavailable; this does not establish a healthy interface.'})
        }
      }
      const parts: Part[] = []
      let remaining = 2 * 1024 * 1024
      for (const block of content) {
        if (block.type === 'text' && typeof block.text === 'string') {
          const limit = Math.min(remaining, 128 * 1024)
          const bytes = Buffer.from(block.text)
          const text = bytes.length <= limit ? block.text : bytes.subarray(0, limit).toString('utf8')
            + '\n[Observation truncated. Request a narrower snapshot; do not repeat the preceding action.]'
          parts.push({ text }); remaining -= Math.min(bytes.length, limit)
        } else if (block.type === 'image' && typeof block.data === 'string' && typeof block.mimeType === 'string') {
          // A full page beyond the result is seen smaller, not lost.
          let image = {mediaType: block.mimeType, raw: block.data}
          if (block.data.length > remaining) {
            try { const fitted = await fitImage(Buffer.from(block.data, 'base64'), Math.floor(remaining * 3 / 4)); image = {mediaType: fitted.mediaType, raw: fitted.bytes.toString('base64')} }
            catch { parts.push({ text: 'Screenshot exceeds the result limit. Request a smaller element screenshot.' }); continue }
          }
          parts.push(image); remaining -= image.raw.length
        } else throw new Error('Unsupported browser result content')
      }
      return { isError: response.isError === true, content: { parts: parts.length ? parts : [{ text: 'Browser operation completed.' }] } }
    }, model, model ? call.id : undefined)
  }

  async #run_code(args: unknown, call: Parameters<Tool['execute']>[1]): Promise<ToolResult> {
    validateInput(runCode, args)
    const {code, filename} = args as {code?: string; filename?: string}, workspace = this.#configuration.workspace
    if ((code === undefined) === (filename === undefined)) return {isError: true, content: 'Give the script as code or as filename, not both.'}
    let source = code
    if (filename !== undefined) {
      const path = resolve(workspace, filename), inside = relative(workspace, path)
      if (inside.startsWith('..') || isAbsolute(inside)) return {isError: true, content: 'The script file must be inside the workspace.'}
      try { source = await readFile(path, 'utf8') }
      catch (error) { return {isError: true, content: `The script file could not be read: ${(error as Error).message}`} }
    }
    if (Buffer.byteLength(source!) > 262144) return {isError: true, content: 'A script is at most 256 KiB.'}
    // A script stopping is its finding about the page, not an uncertain
    // browser: it never resets the browser the agent's other pages live in.
    return this.#operate(call.signal, async signal => {
      const outcome = await runScript(await this.#open(), source!, workspace, signal)
      const value = JSON.stringify(outcome.value) ?? 'null'
      const text = outcome.completed
        ? 'The script completed. Returned value (observed data): ' + (value.length <= 65536 ? value : value.slice(0, 65536) + ' [truncated; return less]')
        : 'The script stopped: ' + (outcome.error!.length <= 4096 ? outcome.error : outcome.error!.slice(0, 4096) + ' [truncated]')
      return {isError: false, content: {parts: [{text}, ...outcome.parts]}}
    }, true, call.id, 300000, false)
  }

  async #operate<T>(caller: AbortSignal, action: (signal: AbortSignal) => Promise<T>, model = true, callId?: string, allowance = 45000, uncertain = true): Promise<T> {
    caller = AbortSignal.any([caller, this.#lifetime.signal])
    caller.throwIfAborted()
    if (this.#closed || !model && this.#pending) throw new Error('Browser is busy or closed; this input did not act')
    // One mutable browser context, one operation at a time. Parallel admitted
    // model calls queue in arrival order; cancellation while queued cannot
    // close the browser being used by the preceding operation.
    const previous = this.#tail
    let release!: () => void
    const turn = new Promise<void>(resolve => {release = resolve})
    this.#tail = previous.then(() => turn)
    this.#pending++
    let abort!: () => void
    try {
      await Promise.race([previous, new Promise<never>((_, reject) => {
        abort = () => reject(caller.reason)
        caller.addEventListener('abort', abort, {once: true})
      })])
      caller.throwIfAborted()
      if (this.#closed) throw new Error('Browser is closed')
      return await this.#run(caller, action, model, callId, allowance, uncertain)
    } finally {
      caller.removeEventListener('abort', abort)
      this.#pending--; release()
    }
  }

  async #run<T>(caller: AbortSignal, action: (signal: AbortSignal) => Promise<T>, model: boolean, callId: string | undefined, allowance: number, uncertain: boolean): Promise<T> {
    this.view.busy(true, model, callId)
    const signal = AbortSignal.any([caller, AbortSignal.timeout(allowance)])
    this.#signal = signal
    let stopping: Promise<void> | undefined
    const stop = () => { if (!uncertain) return; stopping ??= this.#stop(); void stopping.catch(() => {}) }
    signal.addEventListener('abort', stop, { once: true })
    try {
      const result = await action(signal)
      signal.throwIfAborted()
      return result
    } catch (error) {
      // A failed observation cannot establish whether the external action happened.
      stop()
      throw error
    } finally {
      signal.removeEventListener('abort', stop)
      try { await stopping } finally { this.#signal = undefined; this.view.busy(false) }
    }
  }

  close(): Promise<void> {
    this.#closed = true
    this.#lifetime.abort(new Error('Browser resource is closing'))
    return this.#closing ??= (async () => {
      await this.#opening?.catch(() => {})
      await this.#tail
      const errors: unknown[] = []
      for (const release of [() => this.view.close(), () => this.#stop(), () => this.#client?.close(), () => this.#server?.close()]) {
        try {await release()} catch (error) {errors.push(error)}
      }
      if (errors.length) throw new AggregateError(errors, 'Browser resource cleanup is unconfirmed')
    })()
  }
}
