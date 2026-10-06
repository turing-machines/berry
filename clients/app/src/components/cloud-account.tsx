import {useState} from 'react'
import {ScrollView, Text, View} from 'react-native'
import type {Api} from '../../../shared/api.ts'
import type {Json} from '../../../../machine/memory/value.ts'
import type {SecretsSnapshot} from '../../../../machine/secrets.ts'
import type {Environment} from '../platform/contracts.ts'
import {useResource} from '../resource.ts'
import {useTheme} from '../theme.tsx'
import {Button} from './button.tsx'

type Account = {contract: 'berry-cloud-account-v1'; origin: string; secret: string; machineId: string; phase: string; message: string;
  busy: boolean; email: string | null; accountId: string | null; enrollmentId: string; expiresAt: string | null; revision: string | null;
  verifiedAt: string | null; browserURL: string | null; quotas: {unit: string; available: string; reserved: string; charged: string}[];
  models?: {observedAt: string | null; available: number; applied: number; reopenRequired: boolean}}

export function CloudAccount({api, resource, environment, close}: {api: Api; resource: string; environment: Environment; close(): void}) {
  const {color} = useTheme(), observation = useResource<Account>(api, resource, true), secrets = useResource<SecretsSnapshot>(api, 'secrets', true)
  const [store, setStore] = useState(''), [working, setWorking] = useState(false), [error, setError] = useState('')
  const value = observation.value, entry = secrets.value?.entries.find(entry => entry.id === value?.secret)
  const stores = secrets.value?.stores.filter(item => item.available && item.writable && (!entry || entry.store === item.id && entry.identity === item.identity)) ?? []
  const selected = stores.find(item => item.id === store) ?? (stores.length === 1 ? stores[0] : undefined)
  const disabled = working || !observation.connected || !!value?.busy
  const act = (input: Json) => {
    setWorking(true); setError('')
    void api.resource(resource, AbortSignal.timeout(60000), input).catch(() => setError('The action was not confirmed. Read the current connection before resuming.')).finally(() => setWorking(false))
  }
  const open = (url: string) => {
    if (!value || !environment.openAccount) return
    setError('')
    void environment.openAccount(url, value.machineId).catch(() => setError('Open this connection from the local machine in Berry Desktop on this computer.'))
  }
  return <ScrollView style={{flex: 1}} contentContainerStyle={{padding: 24, gap: 14, maxWidth: 760}}>
    <Text style={{color: color.ink, fontSize: 24}}>Berry Cloud</Text>
    <Text style={{color: color.secondary}}>Connect your local machine to an account with shared plans and add-ons. Signing in does not create a hosted machine.</Text>
    <Button label="Close component view" onPress={close} />
    {!value ? <Text style={{color: color.secondary}}>Waiting for the connection…</Text> : <>
      <Text selectable style={{color: color.secondary}}>{value.origin}</Text>
      {!!value.email && <Text selectable style={{color: color.ink}}>{value.email}</Text>}
      <Text accessibilityLiveRegion="polite" style={{color: color.ink}}>{value.message}</Text>
      {!observation.connected && <Text style={{color: color.danger}}>Machine connection lost. This is the last observation.</Text>}
      {!!value.verifiedAt && <Text style={{color: color.secondary}}>Last verified: {new Date(value.verifiedAt).toLocaleString()}</Text>}
      {!environment.openAccount && <Text style={{color: color.secondary}}>Use Berry Desktop on the computer running this local machine to sign in.</Text>}
      {['signed-out', 'expired'].includes(value.phase) && !!environment.openAccount && <>
        <Text style={{color: color.secondary}}>Store this connection in Secrets. Credentials stay on this machine and can be managed in Settings → Secrets.</Text>
        {stores.map(item => <Button key={item.id} label={`${selected?.id === item.id ? 'Selected: ' : ''}${item.name}`} disabled={disabled} onPress={() => setStore(item.id)} />)}
        {!stores.length && <Text style={{color: color.secondary}}>Restore the original writable store in Secrets before signing in.</Text>}
        <Button label="Sign in or create account" disabled={disabled || !selected || !secrets.connected} onPress={() => selected && act({action: 'begin', store: selected.id, identity: selected.identity, revision: selected.revision})} />
      </>}
      {!!value.browserURL && <View style={{gap: 8}}>
        <Button label="Open browser to sign in" disabled={!environment.openAccount || !observation.connected} onPress={() => open(value.browserURL!)} />
        <Button label="Cancel sign-in" disabled={working || !observation.connected} onPress={() => act({action: 'cancel'})} />
      </View>}
      {['saved', 'pending', 'disconnecting'].includes(value.phase) && <Button label={value.phase === 'disconnecting' ? 'Resume disconnect' : 'Resume connection'} disabled={disabled} onPress={() => act({action: 'resume'})} />}
      <Button label="Refresh account" disabled={disabled} onPress={() => act({action: 'refresh'})} />
      {value.phase === 'connected' && <>
        {value.quotas.map(item => <Text key={item.unit} style={{color: color.ink}}>{item.unit}: {item.available} available · {item.reserved} reserved · {item.charged} used</Text>)}
        {!!value.expiresAt && <Text style={{color: color.secondary}}>Machine access expires: {new Date(value.expiresAt).toLocaleString()}</Text>}
        <Button label="Renew machine access" disabled={disabled} onPress={() => act({action: 'rotate'})} />
        <Button label="Refresh Cloud models" disabled={disabled} onPress={() => act({action: 'models'})} />
      </>}
      {!!value.models?.observedAt && <Text style={{color: color.secondary}}>{value.models.available} Cloud models available at the last refresh · {value.models.applied} applied.
        {value.models.reopenRequired ? ' Reopen the machine to apply changed model availability.' : ''}</Text>}
      {!!environment.openAccount && <Button label="Plans and billing" disabled={disabled} onPress={() => open(value.origin + '/billing')} />}
      {!['signed-out', 'signing-in', 'unavailable'].includes(value.phase) && <Button label="Disconnect account" disabled={disabled} onPress={() => act({action: 'disconnect'})} />}
      <Text style={{color: color.secondary}}>Disconnect confirms remote logout before clearing this connection. Removing a local secret alone cannot confirm remote logout. Your local history stays on this machine.</Text>
    </>}
    {!!error && <Text accessibilityRole="alert" style={{color: color.danger}}>{error}</Text>}
  </ScrollView>
}
