import { useEffect, useRef, useState } from 'react'
import { Text, TextInput, View } from 'react-native'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import { Api, type Connection } from '../shared/api.ts'
import { Conversation } from './src/conversation.ts'
import { environment } from './src/platform/environment'
import type {Startup as StartupState} from './src/platform/contracts.ts'
import { ThemeProvider, useTheme } from './src/theme.tsx'
import { Workspace } from './src/components/workspace.tsx'
import { Button } from './src/components/button.tsx'
import { Startup } from './src/components/startup.tsx'

function Client() {
  const { color } = useTheme()
  const [conversation, setConversation] = useState<Conversation>()
  const [api, setApi] = useState<Api>()
  const [connection, setConnection] = useState<Connection>({ url: 'http://127.0.0.1:8080', token: '' })
  const [ready, setReady] = useState(false)
  const [error, setError] = useState(environment.presentation.error ?? '')
  const [remote, setRemote] = useState(!environment.local)
  const [providerKey, setProviderKey] = useState('')
  const [starting, setStarting] = useState(false)
  const [startup, setStartup] = useState<StartupState>()
  const [localFailure, setLocalFailure] = useState(false)
  const current = useRef<Conversation | undefined>(undefined)
  const connecting = useRef<AbortController | undefined>(undefined)
  const target = useRef(environment.presentation.initial)
  useEffect(() => environment.onResume(() => current.current?.refresh()), [])
  useEffect(() => environment.presentation.onDestination(value => {
    target.current = value
    const next = current.current
    if (next?.snapshot().status === 'connected') void next.present(value)
  }), [])
  useEffect(() => environment.local?.onStartup(setStartup), [])
  const connect = async (settings: Connection) => {
    connecting.current?.abort()
    const controller = new AbortController()
    connecting.current = controller
    try {
      if (environment.presentation.error) throw new Error(environment.presentation.error)
      setError('')
      const api = new Api(settings, environment.request, 'poll')
      const opening = target.current
      const info = await api.info(controller.signal)
      if (opening && (opening.machineId !== info.machineId || opening.generation !== info.generation)) throw new Error('Destination belongs to another machine or generation')
      controller.signal.throwIfAborted()
      await environment.saveConnection(settings, {machineId: info.machineId, generation: info.generation})
      controller.signal.throwIfAborted()
      const next = new Conversation(api, environment.storage, environment.identity, environment.presentation.viewId, opening)
      setApi(api)
      current.current?.close(); current.current = next; setConversation(next)
      await next.connect()
      if (current.current !== next) return
      if (target.current && target.current !== opening) await next.present(target.current)
      if (next.snapshot().status === 'connected') target.current = undefined
    } catch (error) {if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'Connection failed')}
  }
  useEffect(() => {
    let live = true
    void Promise.resolve(environment.ready?.()).then(() => environment.connection()).then(async settings => {
      if (environment.presentation.error) return
      const selected = settings ?? (target.current ? null : await environment.local?.connection())
      if (live && selected) { setRemote(settings !== null); setConnection(selected); await connect(selected) }
      else if (target.current) setRemote(true)
    })
      .catch(error => { if (live) { setLocalFailure(!!environment.local); setError(error instanceof Error ? error.message : 'Saved connection could not be opened') } }).finally(() => { if (live) setReady(true) })
    return () => { live = false; connecting.current?.abort(); current.current?.close() }
  }, [])
  const disconnect = () => {
    connecting.current?.abort()
    current.current?.close(); current.current = undefined; setConversation(undefined)
    void environment.saveConnection(null).catch(() => setError('Saved connection could not be removed'))
  }
  const startLocal = async () => {
    if (!environment.local || starting) return
    setStarting(true)
    setLocalFailure(false)
    setError('')
    try {
      const settings = providerKey ? await environment.local.configure(providerKey) : await environment.local.connection()
      if (!settings) throw new Error('Enter your OpenRouter API key to start the local machine')
      setProviderKey('')
      await connect(settings)
    } catch (error) { setLocalFailure(true); setError(error instanceof Error ? error.message : 'Local machine could not start') }
    finally { setStarting(false) }
  }
  return <SafeAreaView style={{ flex: 1, backgroundColor: color.ground }}>
    {!ready || starting || localFailure && !remote ? <Startup state={startup} error={localFailure ? error : undefined}
      retry={() => { void startLocal() }} remote={() => { setRemote(true); setLocalFailure(false); setError('') }} /> : conversation ? <Workspace conversation={conversation} api={api!} environment={environment} disconnect={disconnect} />
      : <View style={{ width: '100%', maxWidth: 420, alignSelf: 'center', padding: 28, gap: 18, marginVertical: 'auto' }}>
        <Text style={{ fontSize: 32, fontWeight: '600', color: color.ink }}>Berry</Text><Text style={{ color: color.secondary, fontSize: 15 }}>{remote ? 'Connect to your language machine.' : 'Start your language machine on this computer.'}</Text>
        {remote ? <><Text style={{ color: color.muted, fontSize: 12 }}>Machine address</Text><TextInput accessibilityLabel="Machine address" autoCapitalize="none" autoCorrect={false} value={connection.url}
          onChangeText={url => setConnection({ ...connection, url })} style={{ borderWidth: 1, borderColor: color.border, borderRadius: 10, padding: 13, backgroundColor: color.surface, fontSize: 15, color: color.ink }} />
        <Text style={{ color: color.muted, fontSize: 12 }}>Access token</Text><TextInput accessibilityLabel="Access token" secureTextEntry autoCapitalize="none" autoCorrect={false} value={connection.token}
          onChangeText={token => setConnection({ ...connection, token })} style={{ borderWidth: 1, borderColor: color.border, borderRadius: 10, padding: 13, backgroundColor: color.surface, fontSize: 15, color: color.ink }} /></>
          : <><Text style={{ color: color.muted, fontSize: 12 }}>OpenRouter API key</Text><TextInput accessibilityLabel="OpenRouter API key" secureTextEntry autoCapitalize="none" autoCorrect={false} value={providerKey}
            onChangeText={setProviderKey} style={{ borderWidth: 1, borderColor: color.border, borderRadius: 10, padding: 13, backgroundColor: color.surface, fontSize: 15, color: color.ink }} />
            <Text style={{ color: color.muted, fontSize: 12 }}>Stored using your operating system's secret storage. Your machine and workspace stay on this computer.</Text></>}
        {!!error && <Text accessibilityRole="alert" style={{ color: color.danger }}>{error}</Text>}
        {remote ? <Button label="Connect" primary onPress={() => { void connect(connection) }} /> : <Button label={starting ? 'Starting…' : 'Start machine'} primary disabled={starting} onPress={() => { void startLocal() }} />}
        {!!environment.local && <Button label={remote ? 'Use local machine' : 'Connect to a remote machine'} onPress={() => setRemote(!remote)} />}
      </View>}
  </SafeAreaView>
}
export default function App() {
  return <SafeAreaProvider><ThemeProvider storage={environment.storage}><Client /></ThemeProvider></SafeAreaProvider>
}
