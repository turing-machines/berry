import {Component} from '../../machine/component.ts'
import type {ComponentContribution} from '../contracts.ts'
import { createConnection } from '@playwright/mcp'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { chromium, type BrowserContext } from 'playwright-core'
import { mkdirSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { address, immutable, type Json } from '../../machine/memory/value.ts'
import { BrowserView } from './view.ts'
import { navigationGuidance, navigationURL, observationGuidance } from './navigation.ts'
import { validateDefinition, validateInput, type Schema, type ToolDefinition } from '../../machine/control/tool-definition.ts'
import type { Tool, ToolResult } from '../../machine/control/tool.ts'
import type { Part } from '../../machine/ports/content.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import {isObject} from '../../utils/object.ts'

export const browserNames = Object.freeze(['browser_navigate', 'browser_navigate_back', 'browser_snapshot', 'browser_click', 'browser_type',
  'browser_press_key', 'browser_select_option', 'browser_file_upload', 'browser_tabs', 'browser_close', 'browser_handle_dialog', 'browser_take_screenshot',
  'browser_console_messages', 'browser_network_requests', 'browser_network_request'])

type Configuration = Readonly<{ workspace: string; profile: string; headless: boolean;
  environment: Readonly<Record<string, string>>; executablePath?: string; cdpEndpoint?: string }>

// Preserve validation, dropping only annotations that Berry does not store.
function schema(value: Record<string, unknown>): Schema {
  const { $schema, default: defaultValue, properties, items, ...rest } = value
  return { ...rest,
    ...(properties ? { properties: Object.fromEntries(Object.entries(properties as Record<string, Record<string, unknown>>)
      .map(([key, child]) => [key, schema(child)])) } : {}),
    ...(items ? { items: schema(items as Record<string, unknown>) } : {}),
  } as Schema
}

export class PlaywrightBrowserComponent extends Component<ComponentContribution> {
  static readonly package = {id: 'browser', revision: '1',
    presentation: {name: 'Berry Playwright Browser', description: 'Chromium browser automation and observation through Playwright.', publisher: 'Berry', version: '1', family: 'browser'}, dependencies: [], capabilities: browserNames,
    defaults: {headless: true}, configuration: {type: 'object' as const, description: 'Browser connection settings. Changes apply when the machine is reopened.', properties: {
      headless: {type: 'boolean' as const, description: 'Run a local browser without a separate window.'},
      executablePath: {type: 'string' as const, description: 'Optional path to an installed Chromium executable.'},
      cdpEndpoint: {type: 'string' as const, description: 'Optional connection to an existing browser. That browser retains its own lifetime.'},
    }, additionalProperties: false}}
  readonly view: BrowserView
  readonly #configuration: Configuration | undefined
  #client: Client | undefined
  #server: Awaited<ReturnType<typeof createConnection>> | undefined
  #tools: readonly Tool[] = []
  #version = ''
  #opening: Promise<this> | undefined
  #context: Promise<BrowserContext> | undefined
  #pending = 0
  #tail = Promise.resolve()
  #closed = false
  #signal: AbortSignal | undefined

  constructor(host: ComponentHost, installation: ComponentRecord)
  constructor(configuration?: Configuration)
  constructor(input?: ComponentHost | Configuration, installation?: ComponentRecord) {
    super(installation?.id ?? 'browser')
    let configuration: Configuration | undefined
    if (installation) {
      const host = input as ComponentHost, settings = installation.selection?.configuration ?? {}
      if (!isObject(settings) || Object.keys(settings).some(key => !['headless', 'executablePath', 'cdpEndpoint'].includes(key))
        || settings.headless !== undefined && typeof settings.headless !== 'boolean'
        || settings.executablePath !== undefined && typeof settings.executablePath !== 'string'
        || settings.cdpEndpoint !== undefined && typeof settings.cdpEndpoint !== 'string') throw new Error('Invalid browser installation settings')
      if (host.browserEndpoint && settings.cdpEndpoint) throw new Error('This host supplies the browser connection; an installation cannot replace its owned browser')
      configuration = host.workspace && host.state ? {workspace: host.workspace.root, profile: host.state + '.browser',
        environment: host.environment, headless: true, ...settings, ...(host.browserEndpoint ? {cdpEndpoint: host.browserEndpoint} : {})} : undefined
    } else configuration = input as Configuration | undefined
    this.#configuration = configuration ? {...configuration, workspace: resolve(configuration.workspace), profile: resolve(configuration.profile)} : undefined
    this.view = new BrowserView(async (name, args, signal) => {
      const tool = this.tools.find(tool => tool.definition.name === name)!
      const result = await this.#execute(tool.definition, args, {id: 'browser-user', signal}, false)
      if (result.isError) throw new Error('Browser rejected the operation; refresh before trying again')
    }, (action, signal) => this.#operate(signal, action, false), !!configuration?.cdpEndpoint)
  }

  get tools(): readonly Tool[] {return this.#tools}
  get version(): string {return this.#version}

  async start(): Promise<ComponentContribution> {
    await this.open()
    return {bindings: this.tools.map(tool => ({id: tool.definition.name, version: this.version, tool})),
      resources: this.#configuration ? [this.view] : [],
      views: this.#configuration ? [{id: 'browser', title: 'Browser', profile: 'browser', resource: this.view.name}] : []}
  }

  open(): Promise<this> {
    if (this.#closed) return Promise.reject(new Error('Browser is closed'))
    return this.#opening ??= (async () => {
      const configuration = this.#configuration
      if (!configuration) return this
      const {workspace, profile} = configuration
      const client = this.#client = new Client({name: 'berry', version: '0.1.0'}, {capabilities: {roots: {}}})
      client.setRequestHandler(ListRootsRequestSchema, () => ({roots: [{uri: pathToFileURL(workspace).href, name: 'Workspace'}]}))
      const server = this.#server = await createConnection({webmcp: false, codegen: 'none', imageResponses: 'allow', snapshot: {mode: 'none'},
        outputDir: join(workspace, 'browser'), outputMaxSize: 64 * 1024 * 1024,
        timeouts: {action: 10000, navigation: 20000, settle: 250},
      }, () => this.#open())
      const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair()
      try {
        await server.connect(serverTransport)
        await client.connect(clientTransport)
        const listed = await client.listTools({}, {timeout: 5000})
        const definitions = browserNames.map(name => {
          const tool = listed.tools.find(tool => tool.name === name)
          if (!tool) throw new Error(`Required browser tool is unavailable: ${name}`)
          const definition = immutable({name, description: (tool.description ?? name)
            + ' ' + observationGuidance(name)
            + (['browser_navigate', 'browser_tabs'].includes(name) ? ' ' + navigationGuidance : ''),
            input: schema(tool.inputSchema), output: {type: 'object' as const}})
          validateDefinition(definition)
          return definition
        })
        this.#version = address({implementation: 'playwright-mcp-0.0.82-v1', profile, workspace, definitions})
        this.#tools = Object.freeze(definitions.map(definition => Object.freeze({definition,
          execute: (args: unknown, call: Parameters<Tool['execute']>[1]) => this.#execute(definition, args, call)})))
        if (configuration.cdpEndpoint) await this.#open()
        return this
      } catch (error) {await client.close(); await server.close(); throw error}
    })()
  }

  #open(): Promise<BrowserContext> {
    if (this.#closed) throw new Error('Browser is closed')
    this.#signal?.throwIfAborted()
    if (!this.#context) {
      const configuration = this.#configuration!
      mkdirSync(configuration.profile, { recursive: true, mode: 0o700 })
      mkdirSync(join(configuration.workspace, 'browser'), { recursive: true })
      const pending = configuration.cdpEndpoint ? chromium.connectOverCDP(configuration.cdpEndpoint, {
        // CDP attachment keeps the native viewport. Apply the driver's ordinary
        // download policy through BrowserHost's guest-only protocol bridge.
        timeout: 20000,
      }).then(browser => browser.contexts()[0]!) : chromium.launchPersistentContext(configuration.profile, {
        channel: 'chromium', chromiumSandbox: true, headless: configuration.headless,
        viewport: { width: 1280, height: 800 }, timeout: 20000,
        env: { ...configuration.environment },
        ...(configuration.executablePath ? { executablePath: configuration.executablePath } : {}),
      })
      this.#context = pending
      void pending.then(context => {
        this.view.attach(context)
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
      // A CDP connection does not own Electron. Close only its guest pages,
      // then disconnect; the desktop host and application remain alive.
      if (this.#configuration!.cdpEndpoint) {
        try { await Promise.all(context.pages().map(page => page.close())) }
        finally { await context.browser()?.close() }
      } else await context.close()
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
    return this.#operate(call.signal, async signal => {
      this.view.prepare(definition.name, args as Json)
      const response = await this.#client!.callTool({ name: definition.name, arguments: args as Record<string, unknown> },
        undefined, { signal, timeout: 45000 })
      // With an injected context, Playwright MCP disposes its page tracking;
      // this owner remains responsible for physically closing that context.
      if (definition.name === 'browser_close' && response.isError !== true) await this.#stop()
      const content = [...response.content as { type: string; text?: string; data?: string; mimeType?: string }[]]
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
            ? [{name: 'browser_snapshot', arguments: {depth: 5}, label: `Page state after ${definition.name} (observed data, depth 5; request a full or targeted browser_snapshot for deeper content)`}] : []),
          {name: 'browser_console_messages', arguments: {level: 'error'}, label: 'Page console errors (observed data)'},
        ]
        for (const read of observations) {
          try {
            const observation = await this.#client!.callTool({name: read.name, arguments: read.arguments}, undefined, {signal, timeout: 5000})
            content.push({type: 'text', text: `${read.label}${observation.isError === true ? ' unavailable.' : ':'}`})
            content.push(...observation.content as typeof content)
          } catch {
            signal.throwIfAborted()
            content.push({type: 'text', text: `${read.label} unavailable after ${definition.name}, call ${call.id}. Read ${read.name} before claiming the result is verified. The observation failure does not undo the preceding action; inspect its effect before considering a repeat.`})
          }
        }
        try {
          const rendering = await this.view.rendering()
          signal.throwIfAborted()
          content.push({type: 'text', text: 'Page rendering (observed data, selected main frame): '
            + JSON.stringify(rendering) + '\nvisible_hidden lists elements marked hidden that CSS still renders; inspect their visibility rules.'})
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
          if (block.data.length <= remaining) { parts.push({ mediaType: block.mimeType, raw: block.data }); remaining -= block.data.length }
          else parts.push({ text: 'Screenshot exceeds the result limit. Request a smaller element screenshot.' })
        } else throw new Error('Unsupported browser result content')
      }
      return { isError: response.isError === true, content: { parts: parts.length ? parts : [{ text: 'Browser operation completed.' }] } }
    }, model)
  }

  async #operate<T>(caller: AbortSignal, action: (signal: AbortSignal) => Promise<T>, model = true): Promise<T> {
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
      return await this.#run(caller, action, model)
    } finally {
      caller.removeEventListener('abort', abort)
      this.#pending--; release()
    }
  }

  async #run<T>(caller: AbortSignal, action: (signal: AbortSignal) => Promise<T>, model: boolean): Promise<T> {
    this.view.busy(true, model)
    const signal = AbortSignal.any([caller, AbortSignal.timeout(45000)])
    this.#signal = signal
    let stopping: Promise<void> | undefined
    const stop = () => { stopping ??= this.#stop(); void stopping.catch(() => {}) }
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

  override async close(): Promise<void> {
    this.#closed = true
    await this.#opening?.catch(() => {})
    try {await this.view.close(); await this.#stop()} finally {await this.#client?.close(); await this.#server?.close()}
  }
}
