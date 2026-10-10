import {useState} from 'react'
import {ScrollView, Text, TextInput, View} from 'react-native'
import type {Api} from '../../../shared/api.ts'
import type {InstalledComponentView} from '../../../../machine/ui/components.ts'
import {readSecrets} from '../../../../server/observations.ts'
import {useResource} from '../resource.ts'
import {useTheme} from '../theme.tsx'
import {openExternalLink} from '../platform/external-link'
import {Button} from './button.tsx'

type Connections = {contract: 'oauth-connections-v1'; connections: {id: string; status: 'disconnected' | 'pending' | 'ready' | 'reconnect';
  issuer?: string; resource?: string; scopes?: string[]; message?: string;
  import?: {label: string; description: string; version: string | null}}[]}
function read(value: unknown): Connections {
  const v = value as Connections | undefined
  if (!v || v.contract !== 'oauth-connections-v1' || !Array.isArray(v.connections) || v.connections.length > 16
    || v.connections.some(c => !c || typeof c.id !== 'string' || !['disconnected', 'pending', 'ready', 'reconnect'].includes(c.status)
      || [c.issuer, c.resource, c.message].some(s => s !== undefined && typeof s !== 'string')
      || c.scopes !== undefined && (!Array.isArray(c.scopes) || c.scopes.some(s => typeof s !== 'string'))
      || c.import !== undefined && (!c.import || typeof c.import.label !== 'string' || typeof c.import.description !== 'string'
        || c.import.version !== null && typeof c.import.version !== 'string'))) throw new Error('Unsupported resource connection observation')
  return v
}

export function AuthorizationPane({api, view, close}: {api: Api; view: InstalledComponentView; close(): void}) {
  const {color} = useTheme(), observation = useResource(api, view.resource, view.available, read)
  const custody = useResource(api, 'secrets', view.available, readSecrets)
  const stores = custody.value?.stores.filter(store => store.available && store.writable) ?? []
  const [selected, setSelected] = useState<string>(), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [authorization, setAuthorization] = useState<{connection: string; url: string}>()
  const [credentials, setCredentials] = useState<Record<string, string>>({})
  const store = stores.find(item => item.id === selected) ?? (stores.length === 1 ? stores[0] : undefined)
  const act = async (connection: string, action: 'connect' | 'disconnect') => {
    setBusy(true); setError(''); setAuthorization(undefined)
    try {
      const result = await api.resource(view.resource, AbortSignal.timeout(30000), {action, connection,
        ...(action === 'connect' ? {redirectUri: api.url.replace(/\/$/, '') + `/resources/${view.resource}/callback`,
          ...(store ? {store: {store: store.id, identity: store.identity, revision: store.revision}} : {})} : {})})
      if (action === 'connect') {
        const url = (result as {url?: unknown} | null)?.url
        if (typeof url !== 'string' || !['https:', 'http:'].includes(new URL(url).protocol)) throw new Error('Connection did not return a supported authorization link')
        setAuthorization({connection, url})
      }
    } catch (error) {setError(error instanceof Error ? error.message : 'Connection could not be confirmed. Inspect its current state before reconnecting.')}
    finally {setBusy(false)}
  }
  const importCredential = async (connection: Connections['connections'][number]) => {
    const credential = credentials[connection.id]
    if (!connection.import || !credential || credential.length > 16384) return
    setBusy(true); setError(''); setAuthorization(undefined)
    // Credentials are transient form input, never a saved draft or agent message.
    setCredentials(values => {const next = {...values}; delete next[connection.id]; return next})
    try {
      await api.resource(view.resource, AbortSignal.timeout(30000), {action: 'import', connection: connection.id,
        credential, version: connection.import.version,
        ...(store ? {store: {store: store.id, identity: store.identity, revision: store.revision}} : {})})
    } catch {setError('Credential import was not confirmed. Inspect the connection before importing again; an updated credential must not be replaced with an old export.')}
    finally {setBusy(false)}
  }
  return <ScrollView style={{flex: 1}} contentContainerStyle={{padding: 24, gap: 18}}>
    <Text accessibilityRole="header" style={{color: color.ink, fontSize: 22, fontWeight: '600'}}>{view.title}</Text>
    <Text style={{color: color.secondary}}>Connect your provider account. Credentials stay in the machine’s selected secret storage. Provider login does not change agent permissions.</Text>
    {stores.length > 1 && <View style={{gap: 8}}>
      <Text style={{color: color.ink}}>Credential storage for new connections</Text>
      {stores.map(item => <Button key={item.id} label={item.name} primary={selected === item.id} disabled={busy} onPress={() => setSelected(item.id)} />)}
    </View>}
    {observation.value?.connections.map(connection => <View key={connection.id} style={{padding: 16, borderRadius: 14, backgroundColor: color.surface, gap: 10}}>
      <Text style={{color: color.ink, fontWeight: '600'}}>{connection.id}</Text>
      <Text selectable style={{color: color.secondary}}>{connection.resource ?? connection.issuer}</Text>
      <Text style={{color: connection.status === 'reconnect' ? color.danger : color.secondary}}>{connection.status === 'ready' ? 'Connected'
        : connection.status === 'pending' ? 'Authorization in progress' : connection.status === 'reconnect' ? 'Reconnect required' : 'Not connected'}</Text>
      {connection.message && <Text style={{color: color.secondary}}>{connection.message}</Text>}
      {connection.import && <View style={{gap: 8}}>
        <Text style={{color: color.secondary}}>{connection.import.description}</Text>
        <TextInput accessibilityLabel={connection.import.label} placeholder="Paste credential JSON" placeholderTextColor={color.muted}
          secureTextEntry autoComplete="off" autoCapitalize="none" autoCorrect={false} maxLength={16384} value={credentials[connection.id] ?? ''}
          onChangeText={value => setCredentials(values => ({...values, [connection.id]: value}))} editable={!busy && observation.connected}
          style={{color: color.ink, backgroundColor: color.panel, borderColor: color.border, borderWidth: 1, borderRadius: 10, padding: 12}} />
        <Button label={connection.import.label} disabled={busy || !observation.connected || !credentials[connection.id]}
          onPress={() => {void importCredential(connection)}} />
      </View>}
      {authorization?.connection === connection.id && connection.status !== 'ready' && <Button label="Continue in browser" icon="open-outline" primary
        onPress={() => {void Promise.resolve(openExternalLink(authorization.url)).catch(() => setError('The authorization page could not be opened.'))}} />}
      <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 8}}>
        {!connection.import && <Button label={connection.status === 'disconnected' ? 'Connect account' : 'Reconnect account'} disabled={busy || !observation.connected}
          onPress={() => {void act(connection.id, 'connect')}} />}
        {connection.status !== 'disconnected' && <Button label="Disconnect" disabled={busy || !observation.connected} onPress={() => {void act(connection.id, 'disconnect')}} />}
      </View>
    </View>)}
    {!!(error || observation.error) && <Text accessibilityRole="alert" style={{color: color.danger}}>{error || observation.error}</Text>}
    <Button label="Close resource connections" onPress={close} />
  </ScrollView>
}
