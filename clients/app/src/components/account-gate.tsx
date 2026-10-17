import {Notice} from '../ui/notice.tsx'
import {ActivityIndicator, ScrollView, View} from 'react-native'
import {Text} from '../ui/text.tsx'
import type {AccountController} from '../account.ts'
import {useStyle} from '../ui/style.tsx'
import {AccountEntry, type AccountRecovery} from './account-entry.tsx'
import {Button} from '../ui/button.tsx'
import {AccountSettings} from './cloud-server.tsx'

/** This screen never mounts the machine workspace or its observations. */
export function AccountGate({account, disconnect, apply, recovery}: {account: AccountController; recovery?: AccountRecovery | undefined; disconnect(): void; apply?: (() => Promise<void>) | undefined}) {
  const {color, scaled, font} = useStyle(), {value, act, disabled} = account
  if (recovery || value && ['signed-out', 'expired'].includes(value.phase) && !account.signingOut) return <AccountSettings account={account} apply={apply} connect={disconnect}>
    <ScrollView testID="account-gate" style={{flex: 1}} keyboardShouldPersistTaps="handled"
      contentContainerStyle={{flexGrow: 1, justifyContent: 'center', paddingVertical: scaled(56)}}>
      <AccountEntry account={account} recovery={recovery} />
    </ScrollView>
  </AccountSettings>
  const signingOut = account.signingOut || value?.phase === 'disconnecting'
  return <AccountSettings account={account} apply={apply} connect={disconnect}><View testID="account-gate" style={{flex: 1, justifyContent: 'center', padding: scaled(28)}}>
    <View style={{width: '100%', maxWidth: scaled(440), alignSelf: 'center', gap: scaled(18)}}>
      <Text accessibilityRole="header" style={{color: color.ink, fontSize: scaled(28), fontWeight: font.weight.semibold}}>Berry</Text>
      <Text accessibilityLiveRegion="polite" style={{color: color.ink, fontSize: scaled(20)}}>
        {signingOut ? 'Signing out' : !value || value.busy || value.phase === 'saved' ? 'Checking your account…' : 'Reconnect your account'}
      </Text>
      <Text style={{color: color.secondary, lineHeight: scaled(22)}}>{signingOut
        ? 'Your machine is hidden. If signing out was interrupted, finish it here.'
        : value?.message ?? 'Waiting for your machine to verify account access. Your conversations will appear after you sign in.'}</Text>
      {(!value || account.working || value.busy) && <ActivityIndicator accessibilityLabel="Checking account access" color={color.accent} />}
      {!!value && !value.busy && value.phase !== 'server-changed' && <Button label={signingOut ? 'Finish signing out' : 'Retry account connection'} primary disabled={disabled}
        onPress={() => {void act({action: signingOut ? 'disconnect' : 'resume'})}} />}
      {!!value && !signingOut && !['signed-out', 'unavailable', 'server-changed'].includes(value.phase) && <Button label="Sign out" disabled={disabled}
        onPress={() => {void act({action: 'disconnect'})}} />}
      {!!account.error && <Notice>{account.error}</Notice>}
    </View>
  </View></AccountSettings>
}
