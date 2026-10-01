import { useEffect, useRef, useState } from 'react'
import { Text, TextInput, View } from 'react-native'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import { Api, type Connection } from '../shared/api.ts'
import { parseDestination } from '../shared/destination.ts'
import { Conversation } from './src/conversation.ts'
import { environment, type Startup as StartupState } from './src/platform/environment'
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
  const [error, setError] = useState('')
  const [remote, setRemote] = useState(!environment.local)
  const [providerKey, setProviderKey] = useState('')
  const [starting, setStarting] = useState(false)
  const [startup, setStartup] = useState<StartupState>()
  const [localFailure, setLocalFailure] = useState(false)
  const current = useRef<Conversation | undefined>(undefined)
  const destinationConsumed = useRef(false)
  const pendingDestinations = useRef<string[]>([])
  const destinationQueue = useRef(Promise.resolve())
  const enqueueDestination = (next: Conversation, raw: string) => {
    const task = destinationQueue.current.then(async () => {
      if (current.current !== next) return
      await next.openDestination(parseDestination(raw))
    })
    destinationQueue.current = task.catch(() => {})
    return task
  }
  useEffect(() => environment.onResume(() => current.current?.refresh()), [])
  useEffect(() => environment.onDestination(raw => {
    const next = current.current
    if (!next || next.snapshot().status !== 'connected') {
      if (pendingDestinations.current.length < 32) pendingDestinations.current.push(raw)
      return
    }
    void enqueueDestination(next, raw).catch(error => setError(error instanceof Error ? error.message : 'Destination could not be opened'))
  }), [])
  useEffect(() => environment.local?.onStartup(setStartup), [])
  const connect = async (settings: Connection, remember = true) => {
    try {
      setError('')
      const api = new Api(settings, environment.request)
      const next = new Conversation(api, environment.storage, environment.identity, environment.viewId)
      setApi(api)
      current.current?.close(); current.current = next; setConversation(next)
      await next.connect()
      const rawDestination = environment.destination ?? await environment.initialDestination
      if (rawDestination && !destinationConsumed.current) {
        await enqueueDestination(next, rawDestination)
        destinationConsumed.current = true
      }
      const queued = pendingDestinations.current.splice(0)
      for (const raw of queued) await enqueueDestination(next, raw)
      if (next.snapshot().status === 'connected') await environment.saveConnection(remember ? settings : null)
    } catch (error) { setError(error instanceof Error ? error.message : 'Connection failed') }
  }
  useEffect(() => {
    let live = true
    void environment.connection().then(async settings => {
      const selected = settings ?? await environment.local?.connection()
      if (live && selected) { setRemote(settings !== null); setConnection(selected); await connect(selected, settings !== null) }
    })
      .catch(error => { if (live) { setLocalFailure(!!environment.local); setError(error instanceof Error ? error.message : 'Saved connection could not be opened') } }).finally(() => { if (live) setReady(true) })
    return () => { live = false; current.current?.close() }
  }, [])
  const disconnect = () => {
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
      await connect(settings, false)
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
