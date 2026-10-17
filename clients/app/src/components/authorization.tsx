import {PanelHeader} from '../ui/panel-header.tsx'
import {Notice} from '../ui/notice.tsx'
import {useState} from 'react'
import {ScrollView, View} from 'react-native'
import {Text} from '../ui/text.tsx'
import {TextField} from '../ui/text-field.tsx'
import type {Api} from '../../../shared/api.ts'
import type {InstalledComponentView} from '../../../../machine/ui/components.ts'
import {readSecrets} from '../../../../server/observations.ts'
import {useResource} from '../resource.ts'
import {useStyle} from '../ui/style.tsx'
import {openExternalLink} from '../platform/external-link'
import {Button} from '../ui/button.tsx'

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
  const {color, scaled, radius, font} = useStyle(), observation = useResource(api, view.resource, view.available, read)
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
  return <ScrollView style={{flex: 1}} contentContainerStyle={{padding: scaled(24), gap: scaled(18)}}>
    <PanelHeader title={view.title} close={close} closeLabel="Close resource connections" />
    <Text style={{color: color.secondary}}>Connect your provider account. Credentials stay in the machine’s selected secret storage. Provider login does not change agent permissions.</Text>
    {stores.length > 1 && <View style={{gap: scaled(8)}}>
      <Text style={{color: color.ink}}>Credential storage for new connections</Text>
      {stores.map(item => <Button key={item.id} label={item.name} primary={selected === item.id} disabled={busy} onPress={() => setSelected(item.id)} />)}
    </View>}
    {observation.value?.connections.map(connection => <View key={connection.id} style={{padding: scaled(16), borderRadius: radius(14), backgroundColor: color.surface, gap: scaled(10)}}>
      <Text style={{color: color.ink, fontWeight: font.weight.semibold}}>{connection.id}</Text>
      <Text selectable style={{color: color.secondary}}>{connection.resource ?? connection.issuer}</Text>
      <Text style={{color: connection.status === 'reconnect' ? color.danger : color.secondary}}>{connection.status === 'ready' ? 'Connected'
        : connection.status === 'pending' ? 'Authorization in progress' : connection.status === 'reconnect' ? 'Reconnect required' : 'Not connected'}</Text>
      {connection.message && <Text style={{color: color.secondary}}>{connection.message}</Text>}
      {connection.import && <View style={{gap: scaled(8)}}>
        <Text style={{color: color.secondary}}>{connection.import.description}</Text>
        <TextField accessibilityLabel={connection.import.label} placeholder="Paste credential JSON"
          secureTextEntry autoComplete="off" autoCapitalize="none" autoCorrect={false} maxLength={16384} value={credentials[connection.id] ?? ''}
          onChangeText={value => setCredentials(values => ({...values, [connection.id]: value}))} editable={!busy && observation.connected} />
        <Button label={connection.import.label} disabled={busy || !observation.connected || !credentials[connection.id]}
          onPress={() => {void importCredential(connection)}} />
      </View>}
      {authorization?.connection === connection.id && connection.status !== 'ready' && <Button label="Continue in browser" icon="external" primary
        onPress={() => {void Promise.resolve(openExternalLink(authorization.url)).catch(() => setError('The authorization page could not be opened.'))}} />}
      <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: scaled(8)}}>
        {!connection.import && <Button label={connection.status === 'disconnected' ? 'Connect account' : 'Reconnect account'} disabled={busy || !observation.connected}
          onPress={() => {void act(connection.id, 'connect')}} />}
        {connection.status !== 'disconnected' && <Button label="Disconnect" disabled={busy || !observation.connected} onPress={() => {void act(connection.id, 'disconnect')}} />}
      </View>
    </View>)}
    {!!(error || observation.error) && <Notice>{error || observation.error}</Notice>}
  </ScrollView>
}
