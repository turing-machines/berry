import {Notice} from '../ui/notice.tsx'
import {useEffect, useState, type ReactNode} from 'react'
import {View} from 'react-native'
import {Text} from '../ui/text.tsx'
import {SettingsField, SettingsSection, SettingsActions} from '../ui/settings.tsx'
import type {Account, AccountController} from '../account.ts'
import {useStyle} from '../ui/style.tsx'
import {Button} from '../ui/button.tsx'
import {Dialog} from '../platform/dialog'

/** The same secondary settings surface on web, desktop and native clients. */
export function AccountSettings({account, apply, connect, advanced, children}: {account: AccountController; apply?: (() => Promise<void>) | undefined; connect?: (() => void) | undefined; advanced?: ReactNode; children: ReactNode}) {
  const [open, setOpen] = useState(false)
  const {color, scaled} = useStyle()
  return <View style={{flex: 1}}>
    {children}
    <View pointerEvents="box-none" style={{position: 'absolute', top: scaled(32), width: '100%', maxWidth: scaled(808), alignSelf: 'center', alignItems: 'flex-end', paddingHorizontal: scaled(18)}}>
      <Button label="Developer settings" icon="settings" compact onPress={() => setOpen(true)} />
    </View>
    {open && <Dialog title="Developer settings" close={() => setOpen(false)}>
      <Text style={{color: color.secondary, lineHeight: scaled(21)}}>Connection settings for development and testing.</Text>
      <CloudServer account={account} apply={apply ? async () => {await apply(); setOpen(false)} : undefined} />
      {advanced}
      {connect && <Button label="Connect to a machine" onPress={() => {setOpen(false); connect()}} />}
    </Dialog>}
  </View>
}

/** A form over the machine's account selection; it never stores credentials. */
export function CloudServer({account, apply}: {account: AccountController; apply?: (() => Promise<void>) | undefined}) {
  const {color, scaled} = useStyle(), server = account.value?.server
  const [origin, setOrigin] = useState(server?.origin ?? ''), [error, setError] = useState(''), [reopening, setReopening] = useState(false)
  useEffect(() => {if (server) setOrigin(server.origin)}, [server?.origin])
  if (!server) return <Text style={{color: color.secondary}}>Waiting for connection settings…</Text>
  const selected = server.choices.find(choice => choice.origin === server.origin)
  const signedOut = account.canSelectServer ?? account.value?.phase === 'signed-out', disabled = account.disabled || reopening
  const reopen = async () => {
    if (!apply) return
    setReopening(true); setError('')
    try {await apply()} catch {setError('The server is saved, but reopening was not confirmed. Try again.')} finally {setReopening(false)}
  }
  const select = async () => {
    setError('')
    const result = await account.act({action: 'select-server', origin: origin.trim(), version: server.version}) as Account | undefined
    if (result?.server?.reopenRequired && apply) await reopen()
  }
  return <View testID="cloud-server"><SettingsSection title="Cloud server" description={selected?.label ?? server.origin}>
    {server.reopenRequired ? <>
      <Text style={{color: color.secondary, lineHeight: scaled(21)}}>Selected server: {server.origin}</Text>
      {apply ? <Button label={reopening ? 'Reopening…' : 'Reopen to connect'} primary disabled={disabled} onPress={() => {void reopen()}} />
        : <Text style={{color: color.secondary, lineHeight: scaled(21)}}>Reopen this machine on its host to apply the saved server. Then reconnect here.</Text>}
    </> : <>
      <Text selectable style={{color: color.secondary, fontSize: scaled(13)}}>{server.origin}</Text>
      <Text style={{color: color.secondary, lineHeight: scaled(21)}}>{account.scope === 'browser' ? 'Choose the account service for this browser. Each server keeps its own sign-in and allowance.' : 'Choose the account service for this machine. Each server keeps its own sign-in and allowance. Your conversations and installed agents stay here.'}</Text>
      {!signedOut && <Text style={{color: color.secondary, lineHeight: scaled(21)}}>Sign out before changing servers.</Text>}
      <SettingsActions>{server.choices.map(choice => <Button key={choice.origin} label={choice.label} disabled={disabled || !signedOut}
        selected={origin === choice.origin} onPress={() => setOrigin(choice.origin)} />)}</SettingsActions>
      <SettingsField label="Server address" accessibilityLabel="Cloud server address" value={origin} onChangeText={setOrigin} editable={!disabled && signedOut}
        autoCapitalize="none" autoCorrect={false} keyboardType="url" maxLength={256}
        description={account.scope === 'browser' ? 'Use an HTTPS address. The server must allow this web application. Loopback development addresses refer to this device.' : "Use an HTTPS address. Dev Cloud at 127.0.0.1 runs on the machine's host."} />
      <Button label={apply ? 'Save and reconnect' : 'Save server'} primary disabled={disabled || !signedOut || !origin.trim() || origin.trim() === server.origin}
        onPress={() => {void select()}} />
    </>}
    {!!error && <Notice>{error}</Notice>}
  </SettingsSection></View>
}
