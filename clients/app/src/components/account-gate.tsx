import {ActivityIndicator, ScrollView, Text, View} from 'react-native'
import type {AccountController} from '../account.ts'
import {useTheme} from '../theme.tsx'
import {AccountEntry, type AccountRecovery} from './account-entry.tsx'
import {Button} from './button.tsx'
import {AccountSettings} from './cloud-server.tsx'

/** This screen never mounts the machine workspace or its observations. */
export function AccountGate({account, disconnect, apply, recovery}: {account: AccountController; recovery?: AccountRecovery | undefined; disconnect(): void; apply?: (() => Promise<void>) | undefined}) {
  const {color} = useTheme(), {value, act, disabled} = account
  if (recovery || value && ['signed-out', 'expired'].includes(value.phase) && !account.signingOut) return <AccountSettings account={account} apply={apply} connect={account.scope === 'browser' ? disconnect : undefined}>
    <ScrollView testID="account-gate" style={{flex: 1}} keyboardShouldPersistTaps="handled"
      contentContainerStyle={{flexGrow: 1, justifyContent: 'center', paddingVertical: 56}}>
      <AccountEntry account={account} recovery={recovery} />
      <View style={{alignItems: 'center', gap: 12, padding: 20}}>
        {!!value?.hosted && <Text style={{color: color.secondary}}>Sign in to this hosted machine with its owner's account. Your other machines keep their own sign-in.</Text>}
        {account.scope === 'machine' && <Button label="Connect to another machine" onPress={disconnect} />}
      </View>
    </ScrollView>
  </AccountSettings>
  const signingOut = account.signingOut || value?.phase === 'disconnecting'
  return <AccountSettings account={account} apply={apply} connect={account.scope === 'browser' ? disconnect : undefined}><View testID="account-gate" style={{flex: 1, justifyContent: 'center', padding: 28}}>
    <View style={{width: '100%', maxWidth: 440, alignSelf: 'center', gap: 18}}>
      <Text accessibilityRole="header" style={{color: color.ink, fontSize: 28, fontWeight: '600'}}>Berry</Text>
      <Text accessibilityLiveRegion="polite" style={{color: color.ink, fontSize: 20}}>
        {signingOut ? 'Signing out' : !value || value.busy || value.phase === 'saved' ? 'Checking your account…' : 'Reconnect your account'}
      </Text>
      <Text style={{color: color.secondary, lineHeight: 22}}>{signingOut
        ? 'Your machine is hidden. If signing out was interrupted, finish it here.'
        : value?.message ?? 'Waiting for your machine to verify account access. Your conversations will appear after you sign in.'}</Text>
      {(!value || account.working || value.busy) && <ActivityIndicator accessibilityLabel="Checking account access" color={color.accent} />}
      {!!value && !value.busy && value.phase !== 'server-changed' && <Button label={signingOut ? 'Finish signing out' : 'Retry account connection'} primary disabled={disabled}
        onPress={() => {void act({action: signingOut ? 'disconnect' : 'resume'})}} />}
      {!!value && !signingOut && !['signed-out', 'unavailable', 'server-changed'].includes(value.phase) && <Button label="Sign out" disabled={disabled}
        onPress={() => {void act({action: 'disconnect'})}} />}
      {!!account.error && <Text accessibilityRole="alert" style={{color: color.danger}}>{account.error}</Text>}
      {account.scope === 'machine' && <Button label="Connect to another machine" onPress={disconnect} />}
    </View>
  </View></AccountSettings>
}
