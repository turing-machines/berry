import {Notice} from './src/ui/notice.tsx'
import { Component, useEffect, useRef, useState, type ReactNode } from 'react'
import {Switch, View} from 'react-native'
import {Text} from './src/ui/text.tsx'
import {TextField} from './src/ui/text-field.tsx'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import { Api, type Connection } from '../shared/api.ts'
import {hostedConnection} from '../shared/connection.ts'
import { Client } from './src/client.ts'
import { environment } from './src/platform/environment'
import type {Startup as StartupState} from './src/platform/contracts.ts'
import { StyleProvider, useStyle } from './src/ui/style.tsx'
import {WindowFrame} from './src/components/window-frame.tsx'
import { Workspace } from './src/components/workspace.tsx'
import {AttachmentsProvider} from './src/components/attachments.tsx'
import { Button } from './src/ui/button.tsx'
import { ConnectionProgress } from './src/components/startup.tsx'
import {AccountGate} from './src/components/account-gate.tsx'
import {BrowserAccountView} from './src/components/browser-account.tsx'
import {useAccount, type AccountController} from './src/account.ts'
import type {Destination} from '../../machine/ports/destination.ts'

/** Application lifetime is independent of machine readiness. The account and
 * client owners retain authority; the workspace mounts once and hydrates as each
 * owner becomes available, preserving navigation and unfinished account edits. */
function Application({api, settings, browserAccount, opening, disconnect, reconnect, entry}: {
  api?: Api | undefined; settings?: Connection | undefined; browserAccount?: AccountController | undefined; opening?: Destination | undefined;
  disconnect(): void; reconnect(settings: Connection, destination?: Destination): Promise<void>;
  entry?: {error: string; retry(): void; openHosted?(id: string): Promise<void>} | undefined
}) {
  const account = useAccount(api, !!api), shownAccount = browserAccount ?? account
  const target = useRef(opening ?? environment.presentation.initial)
  const [connected, setConnected] = useState<{api: Api; client: Client; signal: AbortSignal}>()
  const [error, setError] = useState(''), [attempt, setAttempt] = useState(0), [presented, setPresented] = useState(0)
  const [startup, setStartup] = useState<StartupState>()
  const current = useRef<Client | undefined>(undefined)
  const authorized = useRef<{api: Api; attempt: number} | undefined>(undefined)
  const lifetime = useRef(new AbortController())
  useEffect(() => {const controller = new AbortController(); lifetime.current = controller; return () => controller.abort()}, [api])
  const client = account.authenticated && connected && !connected.signal.aborted && connected.api === api ? connected.client : undefined
  useEffect(() => {if (opening) target.current = opening}, [opening])
  useEffect(() => api?.sameHost ? environment.local?.onStartup(state => {setStartup(state); current.current?.observeHost(state)}) : undefined, [api])
  useEffect(() => environment.onResume(() => {current.current?.refresh(); void account.act({action: 'session'})}), [account.act])
  useEffect(() => environment.presentation.onDestination(value => {
    target.current = value
    const next = current.current
    if (next?.snapshot().status === 'connected') void next.present(value).then(() => {
      if (current.current === next && !next.snapshot().error) {
        setPresented(value => value + 1)
        if (!environment.presentation.dedicated) target.current = undefined
      }
    })
  }), [])
  useEffect(() => {
    if (!api || !browserAccount?.authenticated || !settings?.hosted || account.authenticated || !account.value || account.disabled
      || authorized.current?.api === api && authorized.current.attempt === attempt) return
    const owner = lifetime.current, signal = AbortSignal.any([owner.signal, AbortSignal.timeout(45000)])
    authorized.current = {api, attempt}; setError('')
    void api.authorizeHosted(signal).then(() => {signal.throwIfAborted(); return account.act({action: 'session'})})
      .catch(() => {if (!owner.signal.aborted) setError('Your workspace sign-in could not be completed. Reconnect to check the original connection.')})
  }, [api, settings, browserAccount?.authenticated, account.authenticated, account.value, account.disabled, account.act, attempt])
  useEffect(() => {
    if (!api || !settings || !account.authenticated) return
    const controller = new AbortController()
    let next: Client | undefined, renewal: ReturnType<typeof setTimeout> | undefined
    setError('')
    void (async () => {
      if (settings.hosted && (account.value?.hosted?.accountId !== settings.hosted.accountId
        || account.value.hosted.machineId !== settings.hosted.machineId || account.value.hosted.origin !== new URL(settings.url).origin))
        throw new Error('This connection did not reach its original hosted account and machine')
      if (settings.hosted) await api.renewHosted(controller.signal)
      controller.signal.throwIfAborted()
      const opening = target.current
      next = new Client(api, environment.storage, environment.identity, environment.presentation.viewId, opening)
      current.current = next; setConnected({api, client: next, signal: controller.signal})
      await next.connect()
      controller.signal.throwIfAborted()
      const info = next.snapshot()
      if (!info.machineId || info.generation === undefined) return
      const remember = () => environment.saveConnection(api.connection, {machineId: info.machineId!, generation: info.generation!})
      await remember()
      controller.signal.throwIfAborted()
      if (target.current && target.current !== opening) await next.present(target.current)
      controller.signal.throwIfAborted()
      if (target.current && target.current !== opening && !next.snapshot().error) setPresented(value => value + 1)
      if (next.snapshot().status === 'connected' && !environment.presentation.dedicated) target.current = undefined
      if (settings.hosted) {
        const renew = () => {
          renewal = setTimeout(() => {
            void api.renewHosted(controller.signal).then(async () => {
              controller.signal.throwIfAborted(); await remember(); controller.signal.throwIfAborted(); renew()
            }).catch(cause => {
              if (controller.signal.aborted) return
              next?.close(); if (current.current === next) current.current = undefined
              setConnected(undefined)
              setError(cause instanceof Error ? cause.message : 'Workspace access could not be renewed. Reconnect from your account.')
            })
          }, Math.max(1, api.connection.hosted!.expiresAt - Date.now() - 60_000))
        }
        renew()
      }
    })().catch(cause => {if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Your workspace could not be opened')})
    return () => {controller.abort(); clearTimeout(renewal); next?.close(); if (current.current === next) current.current = undefined}
  }, [api, settings, account.authenticated, attempt])
  const retry = () => {setAttempt(value => value + 1); if (!api) entry?.retry(); else void account.act({action: 'session'})}
  const reopen = environment.local && api?.sameHost ? async (destination?: Destination) => {
    const observed = current.current?.snapshot(), id = observed?.machineId ?? account.value?.machineId
    if (!id) throw new Error('The connected machine identity is unavailable')
    if (destination && (destination.machineId !== id || destination.generation !== observed?.generation)) throw new Error('The selected destination belongs to another machine')
    await reconnect(await environment.local!.reopen(id), destination)
  } : undefined
  return <AttachmentsProvider api={api} environment={environment}><Workspace client={client} api={client ? api : undefined}
    account={shownAccount} environment={environment} presented={presented} disconnect={disconnect} {...(startup ? {startup} : {})} {...(reopen ? {reopen} : {})}
    waiting={(place, connectionError) => !browserAccount && !account.authenticated && !entry?.error ? <AccountGate account={account} disconnect={disconnect} apply={reopen} />
      : <ConnectionProgress place={place} error={error || entry?.error || connectionError || account.error} phase={startup?.phase} retry={retry} remote={disconnect} />}
    openHosted={entry?.openHosted ?? (async id => {
      const scope = shownAccount.value
      if (!scope?.accountId) throw new Error('Sign in before opening a machine')
      const result = await shownAccount.act({action: 'machine-access', id})
      if (current.current !== client) return
      await reconnect(hostedConnection(result, {origin: scope.origin, accountId: scope.accountId, machineId: id}))
    })} /></AttachmentsProvider>
}

function ClientView() {
  const { color, scaled, font } = useStyle()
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
      const api = new Api(settings, environment.request, environment.diagnostics?.log, environment.local?.stream)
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
    {!ready || starting || localFailure && !remote ? <Application entry={{error: localFailure ? error : '', retry: () => {void startLocal()}}}
      disconnect={() => {setRemote(true); setLocalFailure(false); setError('')}} reconnect={connect} />
      : environment.browserAccount && (!endpoint || endpoint.settings.hosted) && !manual && !environment.presentation.error
      ? <BrowserAccountView environment={environment} connection={endpoint?.settings} destination={target} forget={disconnect} connect={() => setManual(true)} open={connect}
          render={(browserAccount, entry) => <Application api={entry.admitted ? endpoint?.api : undefined} settings={entry.admitted ? endpoint?.settings : undefined}
            browserAccount={browserAccount} entry={entry} opening={endpoint?.destination} disconnect={disconnect} reconnect={connect} />} /> : endpoint
      ? <Application api={endpoint.api} settings={endpoint.settings} opening={endpoint.destination} disconnect={disconnect} reconnect={connect} />
      : <View style={{ width: '100%', maxWidth: scaled(420), alignSelf: 'center', padding: scaled(28), gap: scaled(18), marginVertical: 'auto' }}>
        <Text style={{ fontSize: scaled(32), fontWeight: font.weight.semibold, color: color.ink }}>Berry</Text><Text style={{ color: color.secondary, fontSize: scaled(15) }}>{remote ? 'Connect to your language machine.' : 'Start your language machine on this computer.'}</Text>
        {remote ? <><TextField label="Machine address" accessibilityLabel="Machine address" autoCapitalize="none" autoCorrect={false} value={connection.url}
          onChangeText={url => setConnection({ ...connection, url, sameHost: false })} />
        <TextField label="Access token" accessibilityLabel="Access token" secureTextEntry autoCapitalize="none" autoCorrect={false} value={connection.token}
          onChangeText={token => setConnection({ ...connection, token, sameHost: false })} />
        <View style={{flexDirection: 'row', alignItems: 'center', gap: scaled(12)}}>
          <Switch accessibilityLabel="Machine runs on this device" value={connection.sameHost === true} onValueChange={sameHost => setConnection({...connection, sameHost})} />
          <Text style={{color: color.ink, flex: 1}}>Machine runs on this device</Text>
        </View><Text style={{color: color.secondary, fontSize: scaled(12)}}>Enable only for a machine on this device. A tunnel to another device does not make its local interfaces available here.</Text></>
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
    return this.state.failed ? <ClientFailure retry={() => this.setState({failed: false})} /> : this.props.children
  }
}
function ClientFailure({retry}: {retry(): void}) {
  const {scaled} = useStyle()
  return <View style={{padding: scaled(24), gap: scaled(16)}}><Notice>The interface could not be displayed. Your machine work is retained.</Notice>
    <Button label="Reload interface" onPress={retry} /></View>
}
export default function App() {
  return <SafeAreaProvider><StyleProvider storage={environment.storage}><ClientBoundary><WindowFrame title={environment.presentation.title}><ClientView /></WindowFrame></ClientBoundary></StyleProvider></SafeAreaProvider>
}
