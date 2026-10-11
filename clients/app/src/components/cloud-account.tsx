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
import type {SubscriptionChange} from '../../../../server/account.ts'
import {openExternalLink} from '../platform/external-link'
import {Dialog} from '../platform/dialog'
import {AccountData} from './account-data.tsx'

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
  const [portal, setPortal] = useState<string>()
  const [confirmation, setConfirmation] = useState<{request: SubscriptionChange; message: string}>()
  const changing = !!value?.pendingSubscription || !!value?.billing?.changes?.some(change => ['prepared', 'uncertain', 'manual'].includes(change.phase))
  // Returning from the payment frame refreshes the session on focus. Opening
  // a local confirmation must survive that refresh; submitting still waits.
  const selectionDisabled = !account.connected || changing
  const base = value?.billing?.subscriptions?.find(sub => sub.kind === 'plan' && !['canceled', 'incomplete_expired'].includes(sub.status))
  const alive = useRef(true)
  useEffect(() => {alive.current = true; return () => {alive.current = false}}, [])
  useEffect(() => {if (value?.profile) setName(value.profile.name)}, [value?.profile?.name])
  useEffect(() => {if (!connected || !account.connected) {setPayment(undefined); setConfirmation(undefined); setPortal(undefined)}}, [connected, account.connected])
  useEffect(() => {setPayment(undefined); setConfirmation(undefined); setPortal(undefined)}, [value?.origin, value?.accountId])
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
        <Button label="Refresh billing" disabled={disabled} onPress={() => {void act({action: 'billing-refresh'})}} />
        {!!value.pendingSubscription && <Button label="Resume saved subscription change" disabled={disabled} onPress={() => {void act({action: 'subscription', ...value.pendingSubscription!})}} />}
        {value.billing?.subscriptions?.filter(sub => !['canceled', 'incomplete_expired'].includes(sub.status)).map(sub => {
          const next = value.catalog?.offers.find(offer => offer.revision === sub.offerRevision)
          return <View key={sub.id} style={{gap: 8}}>
            <Text style={{color: color.ink}}>{sub.status === 'past_due' || sub.status === 'unpaid' ? 'Payment needs attention. Update your payment method to renew your allowance.'
              : sub.cancelAtPeriodEnd ? `Subscription ends ${sub.periodEnd ? new Date(sub.periodEnd).toLocaleDateString() : 'at the end of this period'}. Your paid allowance remains valid until then.`
              : `${next?.offer.name ?? 'Subscription'} renews ${sub.periodEnd ? new Date(sub.periodEnd).toLocaleDateString() : 'at the next billing date'}.`}</Text>
            {sub.manageable && <Button label={sub.cancelAtPeriodEnd ? 'Keep subscription' : 'Cancel subscription'} disabled={selectionDisabled} onPress={() => setConfirmation({
              request: {id: environment.identity(), subscriptionId: sub.id, expected: sub.expected, change: sub.cancelAtPeriodEnd ? 'keep' : 'cancel'},
              message: sub.cancelAtPeriodEnd ? 'Keep this subscription and resume renewal at the displayed plan price?' : 'Stop renewal? Existing paid allowances keep their original expiry.'})} />}
          </View>
        })}
        {value.billing?.changes?.filter(change => ['prepared', 'uncertain', 'manual', 'refused'].includes(change.phase)).map(change => <Text key={change.id} accessibilityLiveRegion="polite" style={{color: change.phase === 'manual' || change.phase === 'refused' ? color.danger : color.secondary}}>
          {change.phase === 'manual' ? 'A subscription change needs support review. Its original request is retained.' : change.phase === 'refused' ? 'The subscription changed before this request could be applied. Refresh billing before choosing again.' : 'Updating your subscription… Your current allowance is unchanged.'}
        </Text>)}
        {!!confirmation && <Dialog title="Subscription change" close={() => setConfirmation(undefined)}>
          <Text style={{color: color.ink}}>{confirmation.message}</Text>
          <Button label="Confirm subscription change" primary disabled={disabled || changing} onPress={() => {const request = confirmation.request; setConfirmation(undefined); void act({action: 'subscription', ...request})}} />
          <Button label="Go back" onPress={() => setConfirmation(undefined)} />
        </Dialog>}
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
            {selected ? <Text style={{color: color.accent}}>Current plan</Text> : mapping && (offer.kind !== 'plan' || !base) && <Button label={offer.kind === 'addon' ? 'Add to plan' : 'Choose plan'}
              disabled={disabled || !!occupied || !!value.pendingPurchase || !supportsPayment || !value.billing?.embedded}
              onPress={() => {void act({action: 'checkout', id: environment.identity(), priceId: mapping.priceId})}} />}
            {offer.kind === 'plan' && base?.manageable && base.status === 'active' && !base.cancelAtPeriodEnd && mapping && base.offerRevision !== item.revision && <Button label={`Switch to ${offer.name} at renewal`}
              disabled={selectionDisabled} onPress={() => setConfirmation({request: {id: environment.identity(), subscriptionId: base.id, expected: base.expected, change: 'plan', priceId: mapping.priceId},
                message: `Switch to ${offer.name} (${price(offer)}) at the next renewal? Your current allowance stays unchanged; the new allowance is issued after that payment.`})} />}
            {offer.kind === 'plan' && base && base.offerRevision === item.revision && !selected && <Text style={{color: color.secondary}}>Selected for the next renewal</Text>}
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
        {!!payment && <><Payment details={payment} complete={() => {setPayment(undefined); void act({action: 'billing-refresh'})}} /><Button label="Close payment" onPress={() => setPayment(undefined)} /></>}
        {!!value.billing?.portal && supportsPayment && <Button label="Payment methods and invoices" disabled={disabled} onPress={() => {
          void act({action: 'billing-portal', id: environment.identity()}).then(result => {
            if (result && typeof result === 'object' && 'url' in result && typeof result.url === 'string') setPortal(result.url)
          }).catch(() => setError('Payment management could not be opened. Refresh billing before trying again.'))
        }} />}
        {!!portal && <Button label="Open secure payment management" disabled={disabled} onPress={() => {void (async () => {await openExternalLink(portal)})().catch(() => setError('Payment management could not be opened.'))}} />}
        <AccountData account={account} identity={environment.identity} />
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
