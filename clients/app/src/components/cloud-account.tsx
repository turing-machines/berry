import {useEffect, useRef, useState} from 'react'
import {ScrollView, Text, TextInput, View} from 'react-native'
import type {Environment} from '../platform/contracts.ts'
import type {AccountController, Offer} from '../account.ts'
import {useTheme} from '../theme.tsx'
import {Payment, supportsPayment, type PaymentDetails} from '../platform/payment'
import {Button} from './button.tsx'
import {Details} from './collection.tsx'
import {AccountMail} from './account-mail.tsx'
import {AccountSettings} from './cloud-server.tsx'
import {AccountMachines} from './account-machines.tsx'

function price(offer: Offer['offer']) {
  if (!offer.price) return 'Free'
  const {amountMinor, currency, intervalMonths} = offer.price
  const digits = ['ISK', 'UGX'].includes(currency) ? 2 : new Intl.NumberFormat('en', {style: 'currency', currency}).resolvedOptions().maximumFractionDigits ?? 2
  const units = 10n ** BigInt(digits), amount = BigInt(amountMinor)
  return `${currency} ${amount / units}${digits ? '.' + (amount % units).toString().padStart(digits, '0') : ''} / ${intervalMonths === 1 ? 'month' : `${intervalMonths} months`}`
}

/** One account screen for all clients. The authenticated transport owns sessions. */
export function CloudAccount({account, environment, apply, openHosted, connect}: {account: AccountController; environment: Pick<Environment, 'identity'>;
  apply?(): Promise<void>; secrets?(): void; openHosted?(id: string): Promise<void>; connect?(): void}) {
  const {color} = useTheme(), {value, act, disabled} = account
  const connected = value?.phase === 'connected'
  const [name, setName] = useState(value?.profile?.name ?? ''), [error, setError] = useState(''), [payment, setPayment] = useState<PaymentDetails>()
  const alive = useRef(true)
  useEffect(() => {alive.current = true; return () => {alive.current = false}}, [])
  useEffect(() => {if (value?.profile) setName(value.profile.name)}, [value?.profile?.name])
  useEffect(() => {if (!connected || !account.connected) setPayment(undefined)}, [connected, account.connected])
  const field = (label: string, current: string, change: (value: string) => void, secret = false) => <View style={{gap: 6}}>
    <Text style={{color: color.secondary}}>{label}</Text>
    <TextInput accessibilityLabel={label} value={current} onChangeText={change} secureTextEntry={secret} autoCapitalize="none" autoCorrect={false}
      autoComplete="name" editable={!disabled} maxLength={128}
      style={{padding: 12, borderWidth: 1, borderColor: color.border, borderRadius: 10, color: color.ink, backgroundColor: color.surface}} />
  </View>
  return <AccountSettings account={account} apply={apply} connect={connect}
    advanced={connected ? <AccountMachines account={account} identity={environment.identity} {...(openHosted ? {openHosted} : {})} /> : undefined}><ScrollView style={{flex: 1}} keyboardShouldPersistTaps="handled" contentContainerStyle={{padding: 24, paddingTop: 56, alignItems: 'center'}}>
    <View style={{gap: 20, maxWidth: 680, width: '100%'}}>
    <Text accessibilityRole="header" style={{color: color.ink, fontSize: 24, fontWeight: '600'}}>Berry Account</Text>
    <Text style={{color: color.secondary}}>Your profile, plan and usage, in one place.</Text>
    {!value ? <Text style={{color: color.secondary}}>Loading account…</Text> : <>
      {(!connected || value.feedback === 'error') && <View style={{padding: 16, borderRadius: 14, gap: 12, backgroundColor: color.fill}}>
        <Text accessibilityLiveRegion="polite" style={{color: value.feedback === 'error' ? color.danger : color.ink}}>{value.message}</Text>
        {['saved', 'pending', 'disconnecting'].includes(value.phase) && <Button label={value.phase === 'disconnecting' ? 'Finish signing out' : 'Resume account connection'}
          primary disabled={disabled} onPress={() => {void act({action: 'resume'})}} />}
        {value.phase === 'unavailable' && <Button label="Retry connection" disabled={disabled} onPress={() => {void act({action: 'session'})}} />}
      </View>}
      {!account.connected && <Text accessibilityRole="alert" style={{color: color.danger}}>Connection lost. These are the last received account details.</Text>}
      {connected && <>
        <Text selectable style={{color: color.secondary}}>{value.profile?.email ?? value.email}</Text>
        {field('Profile name', name, setName)}
        <Button label="Save profile" disabled={disabled || name === value.profile?.name} onPress={() => {void act({action: 'profile', name})}} />
        {account.scope === 'machine' && <AccountMail account={account} identity={environment.identity} />}
        <Text accessibilityRole="header" style={{color: color.ink, fontSize: 20, fontWeight: '600'}}>Usage</Text>
        {!value.quotas?.length && <Text style={{color: color.secondary}}>No active allowance yet. Refresh or check your plan below.</Text>}
        {value.quotas?.map((item, index) => <Text key={index} style={{color: color.ink}}>{BigInt(item.available).toLocaleString()} {item.unit} available · {BigInt(item.charged).toLocaleString()} used · {BigInt(item.reserved).toLocaleString()} reserved</Text>)}
        <Button label="Refresh account" disabled={disabled} onPress={() => {void act({action: 'refresh'})}} />
        <Text accessibilityRole="header" style={{color: color.ink, fontSize: 20}}>Plans and add-ons</Text>
        {value.billing?.mode === 'test' && <Text style={{color: color.secondary}}>Test payments. No real payment is collected.</Text>}
        {!!value.pendingPurchase && <Button label="Resume saved purchase" disabled={disabled} onPress={() => {void act({action: 'checkout', ...value.pendingPurchase!})}} />}
        {value.catalog?.offers.map(item => {
          const offer = item.offer, selected = value.periods?.some(period => period.offerRevision === item.revision && Date.parse(period.startsAt) <= Date.now() && Date.parse(period.endsAt) > Date.now())
          const occupied = value.billing?.purchases.some(purchase => purchase.blocking && (offer.kind === 'plan' ? purchase.kind === 'plan' : purchase.product === item.product))
          const mapping = value.catalog?.checkout.find(price => price.offerRevision === item.revision)
          return <View key={item.revision} style={{gap: 8, padding: 16, borderWidth: 1, borderColor: color.border, borderRadius: 12}}>
            <Text style={{color: color.secondary}}>{offer.kind === 'addon' ? 'ADD-ON' : 'PLAN'}</Text>
            <Text style={{color: color.ink, fontSize: 18, fontWeight: '600'}}>{offer.name}</Text>
            <Text style={{color: color.ink}}>{price(offer)}</Text>
            {offer.grants.map(grant => <Text key={grant.meter} style={{color: color.secondary}}>{BigInt(grant.amount).toLocaleString()} {value.catalog?.meters[grant.meter]?.unit ?? 'units'} included</Text>)}
            {selected ? <Text style={{color: color.accent}}>Current plan</Text> : mapping && <Button label={offer.kind === 'addon' ? 'Add to plan' : 'Choose plan'}
              disabled={disabled || !!occupied || !!value.pendingPurchase || !supportsPayment || !value.billing?.embedded}
              onPress={() => {void act({action: 'checkout', id: environment.identity(), priceId: mapping.priceId})}} />}
          </View>
        })}
        {value.catalog?.next && <Button label="More plans and add-ons" disabled={disabled} onPress={() => {void act({action: 'catalog', after: value.catalog!.next})}} />}
        {!supportsPayment && <Text style={{color: color.secondary}}>Purchases are not available in this mobile build. Your existing allowances remain available.</Text>}
        {supportsPayment && !value.billing?.embedded && <Text style={{color: color.secondary}}>In-app payment is not yet enabled by the account service.</Text>}
        {value.billing?.purchases.map(purchase => <View key={purchase.id} style={{gap: 8}}>
          <Text style={{color: color.ink}}>Purchase: {purchase.phase}{purchase.fulfillment ? ` · Allowances: ${purchase.fulfillment.state}` : ''}</Text>
          {purchase.phase === 'open' && !purchase.cancelRequested && supportsPayment && value.billing?.embedded && <Button label="Continue payment" disabled={disabled} onPress={() => {
            void act({action: 'payment', id: purchase.id}).then(value => {if (alive.current && value) setPayment(value as PaymentDetails)})
          }} />}
          {purchase.blocking && !['complete', 'manual'].includes(purchase.phase) && !purchase.cancelRequested && <Button label="Cancel purchase" disabled={disabled} onPress={() => {setPayment(undefined); void act({action: 'cancel-checkout', id: purchase.id})}} />}
        </View>)}
        {!!payment && <><Payment details={payment} complete={() => {setPayment(undefined); void act({action: 'refresh'})}} /><Button label="Close payment" onPress={() => setPayment(undefined)} /></>}
        {account.scope === 'machine' && <Details label="Connection details">
        {!!value.verifiedAt && <Text style={{color: color.secondary}}>Last verified: {new Date(value.verifiedAt).toLocaleString()}</Text>}
        {!!value.models?.reopenRequired && !!apply && <>
          <Text style={{color: color.secondary}}>Allow this machine to use the {value.models.available} available Berry Cloud models for new work using your account allowance. Existing conversations keep their original connections.</Text>
          <Button label="Apply Cloud models" disabled={disabled} onPress={() => {void (async () => {
            if ('review' in value.models! && typeof value.models.review === 'string') {
              const result = await act({action: 'apply-models', review: value.models.review})
              if (!result || typeof result !== 'object' || !('applied' in result) || result.applied !== value.models.review) throw new Error('Model selection was not confirmed')
            }
            await apply()
          })().catch(() => setError('Model activation was not confirmed. Your saved account remains available.'))}} />
        </>}
        <Button label="Refresh available models" disabled={disabled} onPress={() => {void act({action: 'models'})}} />
        <Button label="Renew machine access" disabled={disabled} onPress={() => {void act({action: 'rotate'})}} />
        </Details>}
      </>}
      {value.phase !== 'signed-out' && <Button label="Sign out" disabled={disabled} onPress={() => {setPayment(undefined); void act({action: 'disconnect'})}} />}
    </>}
    {!!(error || account.error) && <Text accessibilityRole="alert" style={{color: color.danger}}>{error || account.error}</Text>}
    </View>
  </ScrollView></AccountSettings>
}
