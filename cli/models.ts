import {terminalMenu, type MenuItem, type MenuPage} from './terminal-menu.ts'
import {credentialInput} from './credential-input.ts'
import {ModelAccessRequired} from '../host/models.ts'
import {ApiError, providerMenuRows, modelMenuRows} from '../sdk/node/index.ts'
import {isModelKind, modelKinds, type ModelKind} from '../runtime/models/kind.ts'
import {RuntimeTarget} from './runtime-target.ts'
import {UsageError, type Invocation} from './arguments.ts'
import {printResult} from './output.ts'
import {interactive} from './prompt.ts'

async function connectModel(runtime: RuntimeTarget, signal: AbortSignal, options: Invocation['options'], provider: string) {
  const piped = options.has('--key-stdin')
  const {LocalModels} = await import('../host/local-models.ts')
  const {models} = await LocalModels.operator(signal)
  const {key} = models.connectionOptions(provider)
  const {providers} = await runtime.modelSettings(signal, undefined, provider)
  const selected = providers.find(item => item.provider === provider)!
  if (piped || !selected.connected) {
    if (piped && process.stdin.isTTY) throw new Error('Pipe the credential through stdin when using --key-stdin')
    if (!piped && !interactive(options)) throw new Error('Pipe the credential to berry runtime models --provider ' + provider + ' --key-stdin')
    await runtime.setSecret(key, await credentialInput(key, signal), signal)
  }
}

// Only a typed refusal before admission can enroll access and retry. Network
// failures and model outcomes pass through with their original identities.
export async function withModelAccess<T>(prepare: () => Promise<T>, options: ReadonlyMap<string, string>, signal: AbortSignal) {
  const enrolled = new Set<string>()
  for (;;) {
    try {return await prepare()} catch (error) {
      const required = error instanceof ModelAccessRequired ? error : error instanceof ApiError && error.problem.domain === 'runtime'
        ? ModelAccessRequired.from(error.problem.reason, error.message) : undefined
      if (!required || !interactive(options) || enrolled.has(required.reason)) throw error
      enrolled.add(required.reason)
      await modelWizard(RuntimeTarget.local(options.get('--store')), options, signal, 'setup', required.kind, required.provider)
      signal.throwIfAborted()
    }
  }
}

export async function runtimeModels(runtime: RuntimeTarget, args: Invocation['args'], options: Invocation['options'], signal: AbortSignal) {
  const [kind, model] = args, provider = options.get('--provider')
  if (kind !== undefined && !isModelKind(kind)) throw new UsageError('Choose a model kind: ' + modelKinds.join(', '))
  if (provider !== undefined && !provider.trim()) throw new UsageError('Provide a provider ID')
  if (options.has('--key-stdin') && (!provider || runtime.location.kind !== 'local'))
    throw new UsageError('--key-stdin requires a local runtime and --provider')
  if (model === undefined && (kind || !provider) && interactive(options) && process.stdout.isTTY && !options.has('--key-stdin')) {
    await modelWizard(runtime, options, signal, 'configure', kind, provider)
    return
  }
  if (provider && runtime.location.kind === 'local' && (model || !kind || options.has('--key-stdin')))
    await connectModel(runtime, signal, options, provider)
  const choice = kind && model ? {kind, model, ...(provider && {provider})} : undefined
  const settings = await runtime.modelSettings(signal, kind, provider, choice)
  printResult('runtime models', options.has('--json') ? settings : {...settings, kind}, options)
}

// Setup and settings use the same pages. Confirming a model saves the
// explicit default through the addressed runtime.
export async function modelWizard(runtime: RuntimeTarget, options: Invocation['options'], signal: AbortSignal,
  intent: 'setup' | 'configure', kind?: ModelKind, provider?: string) {
  if (!interactive(options)) return
  signal = AbortSignal.any([signal, AbortSignal.timeout(300000)])
  if (intent === 'setup' && provider) {
    // A pinned requirement only needs its own credential. It cannot change defaults.
    await connectModel(runtime, signal, options, provider)
    return
  }
  const offers = (kind: ModelKind, filter?: string): MenuPage => async signal => {
    const settings = await runtime.modelSettings(signal, kind, filter)
    const items: MenuItem[] = modelMenuRows(settings.models).map(row => ({
      ...row,
      async action(signal) {
        const {models: [saved]} = await runtime.modelSettings(signal, kind, row.value.provider, {kind, ...row.value})
        console.log('Default ' + kind + ' model: ' + saved!.model + ' (' + saved!.provider + ')')
      },
    }))
    return {title: 'Choose a ' + kind + ' model', items, notice: items.length ? '' : 'Manage connections in Providers.'}
  }
  const sources: MenuPage = async signal => {
    const {providers} = await runtime.modelSettings(signal)
    return {title: 'Providers', items: providerMenuRows(providers).map(row => ({
      ...row,
      async action(signal) {
        await connectModel(runtime, signal, options, row.id)
        if (intent === 'setup') return offers(kind ?? 'generation', row.id)
        return sources
      },
    }))}
  }
  const defaultsPage: MenuPage = async signal => {
    const {models: defaults, kinds} = await runtime.modelSettings(signal)
    const items: MenuItem[] = kinds.map(k => {
      const row = defaults.find(row => row.kind === k)
      return {id: k, label: k, detail: '   ' + (row ? row.model + ' (' + row.provider + ')' + (row.unavailable ? ' — unavailable' : '') : 'Not selected'),
        page: offers(k, provider)}
    })
    if (runtime.location.kind === 'local') items.push({id: 'providers', label: 'Providers', page: sources})
    return {title: 'Runtime default models', items}
  }
  if (intent === 'setup') {
    const role = kind ?? 'generation'
    const settings = await runtime.modelSettings(signal, role)
    return terminalMenu(settings.models.length ? offers(role) : sources, signal)
  }
  await terminalMenu(kind || provider ? offers(kind ?? 'generation', provider) : defaultsPage, signal)
}
