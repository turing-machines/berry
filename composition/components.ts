import {WordCount} from '../bundles/text/word-count.ts'
import {definition, report} from '../bundles/text/report.ts'
import type {Binding} from '../machine/control/step.ts'
import type {Machine} from '../machine/machine.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {fileTools} from '../adapters/workspace/files.ts'
import {directoryTools} from '../adapters/workspace/directories.ts'
import {stateTools} from '../machine/state.ts'
import {contextTool} from './context.ts'
import {workspaceBuildInput} from './build.ts'
import {Processes} from '../adapters/computer/processes.ts'
import {Computer} from '../adapters/computer/computer.ts'
import {DockerSandbox, type SandboxConfiguration} from '../adapters/computer/sandbox.ts'
import {MCP, type MCPOptions} from '../adapters/mcp/client.ts'
import {stateSecrets} from './secrets.ts'
import {ResendMail, type MailConfiguration} from '../adapters/mail/resend.ts'
import {mailBinding, scopedMailBinding} from './mail.ts'
import {Notifications} from './notifications.ts'
import {processTools, commandPort} from '../adapters/computer/tools.ts'
import {Browser, browserNames} from '../adapters/browser/browser.ts'
import {PublicHttp} from '../adapters/web/http.ts'
import {DuckDuckGoSearch, SerperSearch} from '../adapters/web/search.ts'
import {webTools} from '../adapters/web/tools.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {Hosting} from './hosting.ts'
import {UIHost} from './ui-host.ts'
import {instanceTools} from './instance.ts'
import {Communication} from './communication.ts'
import {htmlRenderer, a2uiRenderer, mcpAppRenderer, jsonRenderer, type UIRenderer} from './ui-renderers.ts'
import {existsSync, realpathSync, statSync} from 'node:fs'
import {dirname, basename, resolve, relative, sep} from 'node:path'
import {component, ComponentScope, type Component} from './component.ts'
import type {BoundComponent, ComponentContribution, MachineBindingFactory} from './component-bindings.ts'
import {modelProviders} from './model-providers.ts'
import {readConnectionAccess, type ConnectionAccess} from './connection-access.ts'
import type {Resource} from '../server/resource.ts'

export type HostOptions = Readonly<{workspace: string; environment: Readonly<Record<string, string>>; state: string;
  sandbox?: SandboxConfiguration; dockerEnvironment?: Readonly<Record<string, string>>; mcp?: MCPOptions;
  mail?: readonly MailConfiguration[]; access?: ConnectionAccess; web?: Readonly<{serperKey?: string}>;
  browser?: Readonly<{headless: boolean; executablePath?: string; cdpEndpoint?: string}>}>
export type ComponentRegistration = Readonly<{targets: readonly string[]; component: Component<ComponentContribution>}>

const uiNames = ['show_ui', 'unpublish_ui', 'update_ui', 'send_instance_input', 'ui_action', 'request_user_input', 'submit_user_input']
const instanceNames = ['get_instance_context', 'get_instance_state', 'set_instance_state']
const hostingNames = ['serve', 'start_service', 'connect_service', 'write_service', 'inspect_services', 'stop_service', 'create_schedule', 'inspect_schedules', 'pause_schedule']
const communicationNames = ['list_executions', 'inspect_execution', 'start_execution', 'send_message', 'subscribe_execution', 'unsubscribe_execution']

// A machine borrows a host-wide observation surface. Releasing that machine must
// not close a browser or another host resource still shared by other owners.
function sharedSurface(resource: Resource): Resource {
  let opening: Promise<void> | undefined
  return {name: resource.name, ...(resource.open ? {open: () => opening ??= Promise.resolve().then(() => resource.open!())} : {}),
    read: resource.read.bind(resource), send: resource.send.bind(resource), subscribe: resource.subscribe.bind(resource),
    ...(resource.stream ? {stream: resource.stream.bind(resource)} : {})}
}

// A registration contributes trusted host code; it is not an installed extension
// package. Selection controls construction, while assembly grants control calls.
export async function components(options?: HostOptions,
  renderers: readonly UIRenderer[] = [htmlRenderer, a2uiRenderer, mcpAppRenderer, jsonRenderer],
  selected?: readonly string[], registrations: readonly ComponentRegistration[] = []) {
  selected = selected && Object.freeze([...selected])
  const wants = (names: readonly string[]) => selected === undefined || names.some(name => selected.includes(name))
  const access = readConnectionAccess(options?.access ?? {})
  const scoped = (id: string) => Object.entries(access).filter(([name, scope]) => scope.component === id && wants([name]))
  const clock = new SystemClock()
  function physical(path: string): string {
    return existsSync(path) ? realpathSync(path) : resolve(physical(dirname(path)), basename(path))
  }
  const workspace = component('workspace', [], async () => {
    if (!options) return {value: undefined}
    const value = new Workspace(options.workspace, options.sandbox?.workspaceMB)
    try {
      const state = relative(value.root, physical(resolve(options.state)))
      if (!state || state !== '..' && !state.startsWith(`..${sep}`)) throw new Error('Machine state must be outside the workspace')
      if (options.sandbox?.workspaceMB !== undefined) {
        let parent = physical(resolve(options.state))
        while (!existsSync(parent)) parent = dirname(parent)
        if (statSync(parent).dev === statSync(value.root).dev) throw new Error('Machine state must be outside the bounded workspace filesystem so disk exhaustion cannot block History')
      }
    } catch (error) {await value.close(); throw error}
    return {value, close: () => value.close()}
  })
  const secrets = component('secrets', [], () => ({value: options ? stateSecrets(physical(resolve(options.state))) : undefined}))
  const computer = component('computer', [workspace, secrets], async ([workspace, secrets]) => {
    const sandbox = options?.sandbox && workspace ? await DockerSandbox.open(options.sandbox, workspace.root, options.dockerEnvironment ?? options.environment) : undefined
    return {value: options ? new Computer(options.environment, clock, secrets, sandbox, physical(resolve(options.state)) + '.processes') : undefined}
  })
  const commands = component('commands', [workspace, computer], ([workspace, computer]) => {
    const value = workspace ? new Processes(workspace, options!.environment, clock, computer) : undefined
    return {value, close: async () => {await value?.close()}}
  })
  const code = component('javascript', [], () => {const value = new JavaScript(); return {value, close: () => value.close()}})
  const mail = component('mail', [workspace, secrets], ([workspace, secrets]) => {
    if (options?.mail !== undefined && (!Array.isArray(options.mail) || options.mail.length > 16)) throw new Error('Configure at most 16 mailboxes')
    const boxes = workspace && secrets ? (options?.mail ?? []).map(configuration => new ResendMail(configuration, secrets, workspace)) : []
    const value: ComponentContribution = {bind: ({machine, grants}) => {
      const binding = mailBinding(machine, clock, boxes, grants)
      return {value: {bindings: [binding], scope: (id, connections) => scopedMailBinding(machine, clock, binding, boxes, id, connections)}}
    }}
    return {value}
  })
  const mcp = component('mcp', [workspace, computer, secrets], ([workspace, computer, secrets]) => {
    const value = workspace && computer && secrets ? new MCP(options?.mcp ?? {}, computer, workspace, secrets, fetch) : undefined
    return {value: {bindings: value ? [{id: 'mcp', version: value.version, tool: value.tool}] : [],
      ...(value ? {scope: value.scope.bind(value)} : {})}, close: async () => {await value?.close()}}
  })
  const browser = component('browser', [workspace], async ([workspace]) => {
    const value = workspace ? await Browser.create({workspace: workspace.root, profile: `${physical(resolve(options!.state))}.browser`,
      environment: options!.environment, headless: options?.browser?.headless ?? true,
      ...(options?.browser?.cdpEndpoint ? {cdpEndpoint: options.browser.cdpEndpoint} : {}),
      ...(options?.browser?.executablePath ? {executablePath: options.browser.executablePath} : {})}) : undefined
    return {value: {bindings: value?.tools.map(tool => ({id: tool.definition.name, version: value.version, tool})) ?? [],
      resources: value ? [value.view] : []}, close: async () => {await value?.close()}}
  })
  const web = component('web', [workspace], ([workspace]) => {
    const http = new PublicHttp()
    return {value: {bindings: webTools(http, options?.web?.serperKey ? new SerperSearch(http, options.web.serperKey) : new DuckDuckGoSearch(http), workspace)}}
  })
  const files = component('files', [workspace], ([workspace]) => ({value: {bindings: workspace ? fileTools(workspace).map(tool => ({id: tool.definition.name, version: workspace.version, tool})) : []}}))
  const execution = component('execution', [commands], ([commands]) => ({value: {bindings: commands ? processTools(commands).map(tool => ({id: tool.definition.name, version: commands.version, tool,
    ...(tool.definition.name === 'exec' ? {port: commandPort} : {})})) : []}}))
  const custody = component('custody', [secrets], ([secrets]) => ({value: {bindings: secrets ? [{id: 'list_secrets', version: secrets.version, tool: secrets.tool}] : []}}))
  const text = component('text', [], () => ({value: {bindings: [
    {id: 'word-count', version: '1', tool: new WordCount()}, {id: 'text-report', version: '1', definition, step: report},
  ] as readonly Binding[]}}))
  const providers = component('model-providers', [], () => ({value: {providers: modelProviders}}))
  const registered: readonly ComponentRegistration[] = [
    {component: text, targets: ['word-count', 'text-report']}, {component: mcp, targets: ['mcp']}, {component: mail, targets: ['mail']},
    {component: browser, targets: browserNames}, {component: web, targets: ['web_search', 'web_fetch', 'web_preview']},
    {component: files, targets: ['create_directory', 'delete_path', 'list_directory', 'read_text_file', 'read_media_file', 'write_file', 'edit_file']},
    {component: execution, targets: ['exec', 'write_stdin']}, {component: custody, targets: ['list_secrets']},
    {component: providers, targets: []}, ...registrations,
  ]
  const offered = new Set([...uiNames, ...instanceNames, ...hostingNames, ...communicationNames, 'notify', 'get_state', 'set_state', 'get_context', 'import_directory', 'export_directory'])
  for (const item of registered) for (const name of item.targets) {
    if (offered.has(name)) throw new Error('Duplicate component contribution: ' + name)
    offered.add(name)
  }
  for (const [name, scope] of Object.entries(access)) {
    if (offered.has(name)) throw new Error('Scoped capability shadows an existing contribution: ' + name)
    if (!registered.some(item => item.component.id === scope.component)) throw new Error('Connection access names an unavailable component: ' + scope.component)
  }
  const chosen = registered.filter(item => !item.targets.length || wants(item.targets) || scoped(item.component.id).length)
  const roots: Component<unknown>[] = [workspace, code, ...chosen.map(item => item.component)]
  // Environment values are an existing composition dependency even when the
  // finite command Tools are not selected. They keep their configured meaning.
  if (options) roots.push(computer)
  const host = new ComponentScope(roots)
  await host.open()
  try {
    const contributions = chosen.map(item => {
      const value = host.get(item.component)
      if (value.bindings?.some(binding => !item.targets.includes(binding.id))) throw new Error('Undeclared component contribution: ' + item.component.id)
      const views = scoped(item.component.id)
      if (views.length && !value.scope && !value.bind) throw new Error('Component does not provide connection scopes: ' + item.component.id)
      return {registration: item, value}
    })
    const bindings = contributions.flatMap(({registration, value}) => [...(wants(registration.targets) ? value.bindings ?? [] : []),
      ...(value.scope ? scoped(registration.component.id).map(([id, scope]) => value.scope!(id, scope.connections)) : [])])
    const models = Object.freeze(contributions.flatMap(({value}) => value.providers ?? []))
    const surfaces = contributions.flatMap(({value}) => value.resources ?? []).map(sharedSurface)
    const workspaceValue = host.get(workspace), computerValue = options ? host.get(computer) : undefined
    const attachments = new Map<Machine, {scope: ComponentScope; roots: readonly Component<BoundComponent>[]} >()
    let closing: Promise<void> | undefined
    const bind: MachineBindingFactory = Object.assign(async (machine: Machine, grants: readonly string[], configured: Parameters<MachineBindingFactory>[2]) => {
      if (closing) throw new Error('Host components are closing')
      if (attachments.has(machine)) throw new Error('Machine components are already bound')
      const ui = component('ui', [], () => {const value = new UIHost(machine, clock, renderers); return {value, close: () => value.close()}})
      const presentation = component('presentation', [ui], ([ui]) => ({value: {bindings: ui.bindings, resources: [ui.resource]}}))
      const instances = component('instances', [ui], ([ui]) => ({value: {bindings: instanceTools(machine, ui.instanceScope)}}))
      const hosting = component('hosting', [ui], ([ui]) => {
        const value = new Hosting(machine, clock, workspaceValue, options?.environment, grants, ui.instanceScope, computerValue)
        return {value: {bindings: value.bindings, resources: [value.resource, value.scheduleResource]}, close: async () => {
          try {await value.schedules.close()} finally {await value.resource.close?.()}
        }}
      })
      const communication = component('communication', [], () => {
        const value = new Communication(machine, clock, grants, configured)
        return {value: {bindings: value.bindings, resources: [value.resource]}, close: () => value.observations.close()}
      })
      const notifications = component('notifications', [], () => {const value = new Notifications(machine, clock); return {value: {bindings: [value.binding], resources: [value.resource]}}})
      const state = component('state', [], () => ({value: {bindings: stateTools(machine.state!, 'user')}}))
      const context = component('context', [], () => ({value: {bindings: [contextTool({atCall: machine.queries.atCall.bind(machine.queries), value: machine.value.bind(machine), describeState: machine.describeState.bind(machine)})]}}))
      const directories = component('directories', [], () => ({value: {bindings: workspaceValue ? directoryTools(workspaceValue, Object.freeze({admit: machine.admit.bind(machine), export: machine.export.bind(machine)})) : []}}))
      const bound: readonly {component: Component<BoundComponent>; targets: readonly string[]}[] = [
        {component: presentation, targets: uiNames}, {component: instances, targets: instanceNames},
        {component: hosting, targets: hostingNames}, {component: communication, targets: communicationNames},
        {component: notifications, targets: ['notify']},
        {component: state, targets: ['get_state', 'set_state']}, {component: context, targets: ['get_context']},
        {component: directories, targets: ['import_directory', 'export_directory']},
      ]
      const roots = bound.filter(item => wants(item.targets)).map(item => item.component)
      for (const {registration, value} of contributions) if (value.bind) roots.push(component('bound:' + registration.component.id, [], async () => {
        const instance = await value.bind!({machine, grants, configured}), contribution = instance.value
        try {
          if (contribution.bindings.some(binding => !registration.targets.includes(binding.id))) throw new Error('Undeclared bound contribution: ' + registration.component.id)
          const views = scoped(registration.component.id)
          if (views.length && !value.scope && !contribution.scope) throw new Error('Component does not provide connection scopes: ' + registration.component.id)
          return {value: {...contribution, bindings: [...(wants(registration.targets) ? contribution.bindings : []),
            ...(!value.scope && contribution.scope ? views.map(([id, scope]) => contribution.scope!(id, scope.connections)) : [])]},
            ...(instance.close ? {close: instance.close.bind(instance)} : {})}
        } catch (error) {
          try {await instance.close?.()} catch (cleanup) {throw new AggregateError([error, cleanup], 'Component binding and cleanup failed')}
          throw error
        }
      }))
      const scope = new ComponentScope(roots)
      attachments.set(machine, {scope, roots})
      try {
        await scope.open()
        const result = [...bindings, ...roots.flatMap(item => scope.get(item).bindings)]
        return result
      } catch (error) {attachments.delete(machine); throw error}
    }, {providers: models, release: async (machine: Machine) => {
      const held = attachments.get(machine)
      if (!held) return
      attachments.delete(machine)
      await held.scope.close()
    }})
    return {bindings, bind, providers: models, files: workspaceValue ? workspaceBuildInput(workspaceValue) : undefined, code: host.get(code),
      environment: new Map<string, string>(workspaceValue && computerValue ? [['host.platform', computerValue.platform], ['host.runtime', computerValue.runtime], ['composition.workspace', workspaceValue.root]] : []),
      resources(machine: Machine) {
        const held = attachments.get(machine)
        if (!held || closing) throw new Error('Machine components are unavailable')
        return [...surfaces, ...held.roots.flatMap(item => held.scope.get(item).resources ?? [])]
      },
      inspect: () => ({host: host.inspect(), machines: [...attachments].map(([machine, {scope}]) => ({machine: machine.id, components: scope.inspect()}))}),
      close(): Promise<void> {
        return closing ??= (async () => {
          const results = await Promise.allSettled([...attachments.keys()].map(machine => bind.release!(machine)))
          try {await host.close()} catch (error) {results.push({status: 'rejected', reason: error})}
          const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
          if (errors.length) throw new AggregateError(errors, 'Host component cleanup is unconfirmed')
        })()
      },
    }
  } catch (error) {
    try {await host.close()} catch (cleanup) {throw new AggregateError([error, cleanup], 'Host assembly and cleanup failed')}
    throw error
  }
}
