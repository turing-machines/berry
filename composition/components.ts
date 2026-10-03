import { WordCount } from '../bundles/text/word-count.ts'
import { definition, report } from '../bundles/text/report.ts'
import type { Binding } from '../machine/control/step.ts'
import { Workspace } from '../adapters/workspace/workspace.ts'
import { fileTools } from '../adapters/workspace/files.ts'
import { directoryTools } from '../adapters/workspace/directories.ts'
import type { Machine } from '../machine/machine.ts'
import { stateTools } from '../machine/state.ts'
import { contextTool } from './context.ts'
import {workspaceBuildInput} from './build.ts'
import { Processes } from '../adapters/computer/processes.ts'
import {Computer} from '../adapters/computer/computer.ts'
import {DockerSandbox, type SandboxConfiguration} from '../adapters/computer/sandbox.ts'
import {MCP, type MCPOptions} from '../adapters/mcp/client.ts'
import {stateSecrets} from './secrets.ts'
import {ResendMail, type MailConfiguration} from '../adapters/mail/resend.ts'
import {mailBinding} from './mail.ts'
import {Notifications} from './notifications.ts'
import { processTools, commandPort } from '../adapters/computer/tools.ts'
import { Browser } from '../adapters/browser/browser.ts'
import {PublicHttp} from '../adapters/web/http.ts'
import {DuckDuckGoSearch, SerperSearch} from '../adapters/web/search.ts'
import {webTools} from '../adapters/web/tools.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { JavaScript } from '../adapters/code/javascript.ts'
import { Hosting } from './hosting.ts'
import { UIHost } from './ui-host.ts'
import {instanceTools} from './instance.ts'
import { Communication, type ConfiguredExecutions } from './communication.ts'
import {htmlRenderer, a2uiRenderer, mcpAppRenderer, jsonRenderer, type UIRenderer} from './ui-renderers.ts'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { dirname, basename, resolve, relative, sep } from 'node:path'

// Installed host code. An assembly selects these IDs; it cannot import code.
export async function components(options?: Readonly<{ workspace: string; environment: Readonly<Record<string, string>>; state: string;
  sandbox?: SandboxConfiguration; dockerEnvironment?: Readonly<Record<string, string>>;
  mcp?: MCPOptions;
  mail?: readonly MailConfiguration[];
  web?: Readonly<{serperKey?: string}>;
  browser?: Readonly<{ headless: boolean; executablePath?: string; cdpEndpoint?: string }> }>,
  renderers:readonly UIRenderer[]=[htmlRenderer,a2uiRenderer,mcpAppRenderer,jsonRenderer]) {
  const bindings: Binding[] = [
    { id: 'word-count', version: '1', tool: new WordCount() },
    { id: 'text-report', version: '1', definition, step: report },
  ]
  let workspace: Workspace | undefined, processes: Processes | undefined, browser: Browser | undefined
  let computer: Computer | undefined
  let mcp: MCP | undefined
  let mailboxes: readonly ResendMail[] = []
  if (options) {
    workspace = new Workspace(options.workspace, options.sandbox?.workspaceMB)
    // Resolve the existing prefix too: a symlink must not place history in the workspace.
    function physical(path: string): string {
      return existsSync(path) ? realpathSync(path) : resolve(physical(dirname(path)), basename(path))
    }
    const state = relative(workspace.root, physical(resolve(options.state)))
    if (!state || state !== '..' && !state.startsWith(`..${sep}`)) {
      throw new Error('Machine state must be outside the workspace')
    }
    if (options.sandbox?.workspaceMB !== undefined) {
      let parent = physical(resolve(options.state))
      while (!existsSync(parent)) parent = dirname(parent)
      if (statSync(parent).dev === statSync(workspace.root).dev) throw new Error('Machine state must be outside the bounded workspace filesystem so disk exhaustion cannot block History')
    }
    const secrets = stateSecrets(physical(resolve(options.state)))
    if (options.mail !== undefined && (!Array.isArray(options.mail) || options.mail.length > 16)) throw new Error('Configure at most 16 mailboxes')
    mailboxes = (options.mail ?? []).map(configuration => new ResendMail(configuration, secrets, workspace!))
    const sandbox = options.sandbox ? await DockerSandbox.open(options.sandbox, workspace.root, options.dockerEnvironment ?? options.environment) : undefined
    computer = new Computer(options.environment, new SystemClock(), secrets, sandbox, physical(resolve(options.state)) + '.processes')
    mcp = new MCP(options.mcp ?? {}, computer, workspace, secrets, fetch)
    bindings.push({id: 'mcp', version: mcp.version, tool: mcp.tool})
    bindings.push({id: 'list_secrets', version: secrets.version, tool: secrets.tool})
    processes = new Processes(workspace, options.environment, new SystemClock(), computer)
    bindings.push(...fileTools(workspace).map(tool => ({ id: tool.definition.name, version: workspace!.version, tool })),
      ...processTools(processes).map(tool => ({ id: tool.definition.name, version: processes!.version, tool,
        ...(tool.definition.name === 'exec' ? { port: commandPort } : {}) })))
    try {
      browser = await Browser.create({ workspace: workspace.root, profile: `${physical(resolve(options.state))}.browser`,
        environment: options.environment, headless: options.browser?.headless ?? true,
        ...(options.browser?.cdpEndpoint ? { cdpEndpoint: options.browser.cdpEndpoint } : {}),
        ...(options.browser?.executablePath ? { executablePath: options.browser.executablePath } : {}) })
      bindings.push(...browser.tools.map(tool => ({ id: tool.definition.name, version: browser!.version, tool })))
    } catch (error) { await mcp.close(); await processes.close(); await workspace.close(); throw error }
  }
  const code = new JavaScript()
  const web = new PublicHttp()
  bindings.push(...webTools(web, options?.web?.serperKey ? new SerperSearch(web, options.web.serperKey) : new DuckDuckGoSearch(web), workspace))
  let hosting: Hosting | undefined
  let ui: UIHost | undefined
  let communication: Communication | undefined
  let notifications: Notifications | undefined
  return { bindings: bindings as readonly Binding[],
    bind: (machine: Machine, grants?: readonly string[], configured?: ConfiguredExecutions): readonly Binding[] => {
      ui = new UIHost(machine, new SystemClock(), renderers)
      hosting = new Hosting(machine, new SystemClock(), workspace, options?.environment, grants, ui.instanceScope, computer)
      communication = new Communication(machine, new SystemClock(), grants ?? [], configured)
      notifications = new Notifications(machine, new SystemClock())
      return [...bindings, notifications.binding, mailBinding(machine, new SystemClock(), mailboxes, grants), ...hosting.bindings, ...ui.bindings, ...instanceTools(machine, ui.instanceScope), ...communication.bindings, ...stateTools(machine.state!, 'user'),
      contextTool({ atCall: machine.queries.atCall.bind(machine.queries), value: machine.value.bind(machine), describeState: machine.describeState.bind(machine) }), ...(workspace ? directoryTools(workspace, Object.freeze({
      admit: machine.admit.bind(machine), export: machine.export.bind(machine),
    })) : [])]
    },
    files: workspace ? workspaceBuildInput(workspace) : undefined,
    code, environment: new Map<string, string>(workspace && processes ? [
      ['host.platform', processes.platform], ['host.runtime', processes.runtime], ['composition.workspace', workspace.root],
    ] : []),
    get resources() { return [...(browser ? [browser.view] : []), ...(communication ? [communication.resource] : []), ...(hosting ? [hosting.resource, hosting.scheduleResource] : []), ...(ui ? [ui.resource] : []), ...(notifications ? [notifications.resource] : [])] }, async close(): Promise<void> {
    try { await communication?.observations.close() } finally { try { await ui?.close() } finally { try { await hosting?.schedules.close() } finally { try { await hosting?.resource.close?.() } finally { try { await code.close() } finally {
      try { await browser?.close() } finally { try { await mcp?.close() } finally { try { await processes?.close() } finally { await workspace?.close() } } }
    } } } } }
  } }
}
