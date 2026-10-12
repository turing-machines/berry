import {Notice} from './src/ui/notice.tsx'
import { Component, useEffect, useRef, useState, type ReactNode } from 'react'
import { Switch, Text, View } from 'react-native'
import {TextField} from './src/ui/text-field.tsx'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import { Api, type Connection } from '../shared/api.ts'
import {hostedConnection} from '../shared/connection.ts'
import { Client } from './src/client.ts'
import { environment } from './src/platform/environment'
import type {Startup as StartupState} from './src/platform/contracts.ts'
import { ThemeProvider, useTheme } from './src/ui/theme.tsx'
import {WindowFrame} from './src/components/window-frame.tsx'
import { Workspace } from './src/components/workspace.tsx'
import {AttachmentsProvider} from './src/components/attachments.tsx'
import { Button } from './src/ui/button.tsx'
import { Startup } from './src/components/startup.tsx'
import {AccountGate} from './src/components/account-gate.tsx'
import {BrowserAccountView} from './src/components/browser-account.tsx'
import {useAccount, type AccountController} from './src/account.ts'
import type {Destination} from '../shared/destination.ts'

function AuthorizedWorkspace({api, settings, account, presentationAccount, target, disconnect, reconnect}: {api: Api; settings: Connection;
  account: AccountController; presentationAccount?: AccountController | undefined; target: {current: Destination | undefined}; disconnect(): void; reconnect(settings: Connection, destination?: Destination): Promise<void>}) {
  const [client, setClient] = useState<Client>()
  const [error, setError] = useState(''), [attempt, setAttempt] = useState(0), [presented, setPresented] = useState(0)
  const current = useRef<Client | undefined>(undefined)
  useEffect(() => api.sameHost ? environment.local?.onStartup(state => current.current?.observeHost(state)) : undefined, [api])
  useEffect(() => environment.onResume(() => current.current?.refresh()), [])
  useEffect(() => environment.presentation.onDestination(value => {
    const next = current.current
    if (next?.snapshot().status === 'connected') void next.present(value).then(() => {
      if (current.current === next && !next.snapshot().error) {
        setPresented(value => value + 1)
        if (!environment.presentation.dedicated) target.current = undefined
      }
    })
  }), [target])
  useEffect(() => {
    const controller = new AbortController()
    let next: Client | undefined
    let renewal: ReturnType<typeof setTimeout> | undefined
    setError('')
    void (async () => {
      if (settings.hosted && (account.value?.hosted?.accountId !== settings.hosted.accountId
        || account.value.hosted.machineId !== settings.hosted.machineId || account.value.hosted.origin !== new URL(settings.url).origin)) {
        throw new Error('This connection did not reach its original hosted account and machine')
      }
      // Ordinary sign-in creates this machine's independent session. Replace
      // the opening ticket before displaying its workspace or saving the view.
      if (settings.hosted) await api.renewHosted(controller.signal)
      const info = await api.info(controller.signal), opening = target.current
      if (opening && (opening.machineId !== info.machineId || opening.generation !== info.generation)) throw new Error('Destination belongs to another machine or generation')
      const remember = () => environment.saveConnection(api.connection, {machineId: info.machineId, generation: info.generation})
      await remember()
      controller.signal.throwIfAborted()
      next = new Client(api, environment.storage, environment.identity, environment.presentation.viewId, opening)
      current.current = next
      await next.connect()
      controller.signal.throwIfAborted()
      if (target.current && target.current !== opening) await next.present(target.current)
      controller.signal.throwIfAborted()
      if ((opening || target.current) && !next.snapshot().error) setPresented(value => value + 1)
      if (next.snapshot().status === 'connected' && !environment.presentation.dedicated) target.current = undefined
      setClient(next)
      if (settings.hosted) {
        const renew = () => {
          renewal = setTimeout(() => {
            void api.renewHosted(controller.signal).then(async () => {
              controller.signal.throwIfAborted()
              await remember()
              controller.signal.throwIfAborted()
              renew()
            }).catch(error => {
              if (controller.signal.aborted) return
              next?.close(); current.current = undefined; setClient(undefined)
              setError(error instanceof Error ? error.message : 'Hosted access could not be renewed. Reopen this machine from your account.')
            })
          }, Math.max(1, api.connection.hosted!.expiresAt - Date.now() - 60_000))
        }
        renew()
      }
    })().catch(error => {if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'Your machine could not be opened')})
    return () => {controller.abort(); clearTimeout(renewal); next?.close(); current.current = undefined}
  }, [api, settings, target, attempt])
  if (!client) return <Startup error={error} retry={() => setAttempt(value => value + 1)} remote={disconnect} />
  const shownAccount = presentationAccount ?? account
  return <AttachmentsProvider api={api} environment={environment}><Workspace client={client} api={api} account={shownAccount} environment={environment} presented={presented} disconnect={disconnect}
    openHosted={async id => {
      const scope = shownAccount.value
      if (!scope?.accountId) throw new Error('Sign in before opening a hosted machine')
      if (shownAccount.scope === 'browser') await shownAccount.act({action: 'application-select', id})
      const result = await shownAccount.act({action: 'machine-access', id})
      if (current.current !== client) return
      await reconnect(hostedConnection(result, {origin: scope.origin, accountId: scope.accountId, machineId: id}))
    }}
    {...(environment.local && api.sameHost ? {reopen: async (destination?: Destination) => {
      const observed = current.current?.snapshot(), id = observed?.machineId
      if (!id) throw new Error('The connected machine identity is unavailable')
      if (destination && (destination.machineId !== id || destination.generation !== observed.generation)) throw new Error('The selected destination belongs to another machine')
      const connection = await environment.local!.reopen(id)
      await reconnect(connection, destination)
    }} : {})} /></AttachmentsProvider>
}

function AccountClient({api, settings, browserAccount, opening, disconnect, reconnect}: {api: Api; settings: Connection; browserAccount?: AccountController | undefined; opening?: Destination | undefined;
  disconnect(): void; reconnect(settings: Connection, destination?: Destination): Promise<void>}) {
  const account = useAccount(api, true), target = useRef(opening ?? environment.presentation.initial)
  const [entryError, setEntryError] = useState(''), [attempt, setAttempt] = useState(0)
  const entry = useRef<number | undefined>(undefined)
  const lifetime = useRef(new AbortController())
  useEffect(() => {const controller = new AbortController(); lifetime.current = controller; return () => controller.abort()}, [api])
  useEffect(() => {
    if (!browserAccount?.authenticated || !settings.hosted || account.authenticated || !account.value || account.disabled || entry.current === attempt) return
    entry.current = attempt; setEntryError('')
    const signal = AbortSignal.any([lifetime.current.signal, AbortSignal.timeout(45000)])
    void api.authorizeHosted(signal).then(() => {signal.throwIfAborted(); return account.act({action: 'session'})})
      .catch(() => {if (!lifetime.current.signal.aborted) setEntryError('Application sign-in could not be completed. Try again to check the original connection.')})
  }, [api, settings, browserAccount?.authenticated, account.authenticated, account.value, account.disabled, account.act, attempt])
  useEffect(() => environment.presentation.onDestination(value => {target.current = value}), [])
  useEffect(() => environment.onResume(() => {void account.act({action: 'session'})}), [account.act])
  useEffect(() => {if (!account.authenticated) environment.presentation.title?.('Sign in to Berry')}, [account.authenticated])
  return account.authenticated ? <AuthorizedWorkspace api={api} settings={settings} account={account} presentationAccount={browserAccount} target={target} disconnect={disconnect} reconnect={reconnect} />
    : browserAccount ? <Startup error={entryError || account.error} retry={() => setAttempt(value => value + 1)} remote={disconnect} />
    : <AccountGate account={account} disconnect={disconnect} apply={environment.local && api.sameHost ? async () => {
      const id = account.value?.machineId
      if (!id) throw new Error('The connected machine identity is unavailable')
      await reconnect(await environment.local!.reopen(id))
    } : undefined} />
}

function ClientView() {
  const { color } = useTheme()
  const [endpoint, setEndpoint] = useState<{api: Api; settings: Connection; id: number; destination?: Destination}>()
  const [connection, setConnection] = useState<Connection>({ url: 'http://127.0.0.1:8080', token: '' })
  const [ready, setReady] = useState(false)
  const [error, setError] = useState(environment.presentation.error ?? '')
  const [remote, setRemote] = useState(!environment.local)
  const [starting, setStarting] = useState(false)
  const [, setStartup] = useState<StartupState>()
  const [localFailure, setLocalFailure] = useState(false)
  const [manual, setManual] = useState(false)
  const target = environment.presentation.initial
  useEffect(() => environment.local?.onStartup(setStartup), [])
  const connect = async (settings: Connection, destination?: Destination) => {
    try {
      if (environment.presentation.error) throw new Error(environment.presentation.error)
      setError('')
      const api = new Api(settings, environment.request, 'poll', environment.diagnostics?.log)
      setEndpoint(previous => ({api, settings, id: (previous?.id ?? 0) + 1, ...(destination ? {destination} : {})}))
    } catch (error) {setError(error instanceof Error ? error.message : 'Connection failed')}
  }
  useEffect(() => {
    let live = true
    void Promise.resolve(environment.ready?.()).then(() => environment.browserAccount?.recovery ? null : environment.connection()).then(async settings => {
      if (environment.presentation.error) return
      const selected = settings ?? (target ? null : await environment.local?.connection())
      if (live && selected) { setRemote(settings !== null); setConnection(selected); await connect(selected) }
      else if (target) setRemote(true)
    })
      .catch(error => { if (live) { setLocalFailure(!!environment.local); setError(error instanceof Error ? error.message : 'Saved connection could not be opened') } }).finally(() => { if (live) setReady(true) })
    return () => { live = false }
  }, [])
  const disconnect = () => {
    setEndpoint(undefined)
    setManual(false)
    void environment.saveConnection(null).catch(() => setError('Saved connection could not be removed'))
  }
  const startLocal = async () => {
    if (!environment.local || starting) return
    setStarting(true)
    setLocalFailure(false)
    setError('')
    try {
      const settings = await environment.local.connection()
      if (!settings) throw new Error('Local machine connection is unavailable')
      await connect(settings)
    } catch (error) { setLocalFailure(true); setError(error instanceof Error ? error.message : 'Local machine could not start') }
    finally { setStarting(false) }
  }
  return <SafeAreaView edges={['left', 'right', 'bottom']} style={{ flex: 1, backgroundColor: color.ground }}>
    {!ready || starting || localFailure && !remote ? <Startup error={localFailure ? error : undefined}
      retry={() => { void startLocal() }} remote={() => { setRemote(true); setLocalFailure(false); setError('') }} />
      : environment.browserAccount && (!endpoint || endpoint.settings.hosted) && !manual && !environment.presentation.error
      ? <BrowserAccountView environment={environment} connection={endpoint?.settings} destination={target} forget={disconnect} connect={() => setManual(true)} open={connect}
          render={browserAccount => endpoint ? <AccountClient key={endpoint.id} api={endpoint.api} settings={endpoint.settings} browserAccount={browserAccount}
            opening={endpoint.destination} disconnect={disconnect} reconnect={connect} /> : null} /> : endpoint
      ? <AccountClient key={endpoint.id} api={endpoint.api} settings={endpoint.settings} opening={endpoint.destination} disconnect={disconnect} reconnect={connect} />
      : <View style={{ width: '100%', maxWidth: 420, alignSelf: 'center', padding: 28, gap: 18, marginVertical: 'auto' }}>
        <Text style={{ fontSize: 32, fontWeight: '600', color: color.ink }}>Berry</Text><Text style={{ color: color.secondary, fontSize: 15 }}>{remote ? 'Connect to your language machine.' : 'Start your language machine on this computer.'}</Text>
        {remote ? <><TextField label="Machine address" accessibilityLabel="Machine address" autoCapitalize="none" autoCorrect={false} value={connection.url}
          onChangeText={url => setConnection({ ...connection, url, sameHost: false })} />
        <TextField label="Access token" accessibilityLabel="Access token" secureTextEntry autoCapitalize="none" autoCorrect={false} value={connection.token}
          onChangeText={token => setConnection({ ...connection, token, sameHost: false })} />
        <View style={{flexDirection: 'row', alignItems: 'center', gap: 12}}>
          <Switch accessibilityLabel="Machine runs on this device" value={connection.sameHost === true} onValueChange={sameHost => setConnection({...connection, sameHost})} />
          <Text style={{color: color.ink, flex: 1}}>Machine runs on this device</Text>
        </View><Text style={{color: color.secondary, fontSize: 12}}>Enable only for a machine on this device. A tunnel to another device does not make its local interfaces available here.</Text></>
          : <Text style={{color: color.secondary}}>Start the machine, then configure model providers and other components in Settings.</Text>}

        {!!error && <Notice>{error}</Notice>}
        {remote ? <Button label="Connect" primary onPress={() => { void connect(connection) }} /> : <Button label={starting ? 'Starting…' : 'Start machine'} primary disabled={starting} onPress={() => { void startLocal() }} />}
        {!!environment.local && <Button label={remote ? 'Use local machine' : 'Connect to a remote machine'} onPress={() => setRemote(!remote)} />}
        {!!environment.browserAccount && !target && <Button label="Back to Berry Account" onPress={() => setManual(false)} />}
      </View>}
  </SafeAreaView>
}
class ClientBoundary extends Component<{children: ReactNode}, {failed: boolean}> {
  override state = {failed: false}
  static getDerivedStateFromError() {return {failed: true}}
  override componentDidCatch(error: Error) {environment.diagnostics?.failure(error, 'render')}
  override render() {
    return this.state.failed ? <View style={{padding: 24, gap: 16}}><Notice>The interface could not be displayed. Your machine work is retained.</Notice>
      <Button label="Reload interface" onPress={() => this.setState({failed: false})} /></View> : this.props.children
  }
}
export default function App() {
  return <SafeAreaProvider><ThemeProvider storage={environment.storage}><ClientBoundary><WindowFrame title={environment.presentation.title}><ClientView /></WindowFrame></ClientBoundary></ThemeProvider></SafeAreaProvider>
}
