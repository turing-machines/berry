import {Notice} from '../ui/notice.tsx'
import type {PaymentDetails} from '../platform/contracts.ts'
import {useEffect, useRef, useState} from 'react'
import {View} from 'react-native'
import {Text} from '../ui/text.tsx'
import {SettingsPage, SettingsSection, SettingRow, SettingsField, SettingsActions} from '../ui/settings.tsx'
import type {Environment} from '../platform/contracts.ts'
import type {AccountController, Offer} from '../account.ts'
import {useStyle} from '../ui/style.tsx'
import {Payment, supportsPayment} from '../platform/payment'
import {Button} from '../ui/button.tsx'
import {Details} from '../ui/collection.tsx'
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
  const total = `${currency} ${amount / units}${digits ? '.' + (amount % units).toString().padStart(digits, '0') : ''}`
  return offer.kind === 'credits' ? `${total} once` : `${total} / ${intervalMonths === 1 ? 'month' : `${intervalMonths} months`}`
}

// Credits are retail nano-USD; one displayed credit is one US cent.
function credits(nano: string) {
  const hundredths = BigInt(nano) / 100_000n
  return `${(hundredths / 100n).toLocaleString()}.${(hundredths % 100n).toString().padStart(2, '0')}`
}

/** One account screen for all clients. The authenticated transport owns sessions. */
export function CloudAccount({account, environment, apply, openHosted, connect}: {account: AccountController; environment: Pick<Environment, 'identity'>;
  apply?(): Promise<void>; secrets?(): void; openHosted?(id: string): Promise<void>; connect?(): void}) {
  const {color, scaled, radius, font} = useStyle(), {value, act, disabled} = account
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
  return <AccountSettings account={account} apply={apply} connect={connect}
    advanced={connected ? <AccountMachines account={account} identity={environment.identity} {...(openHosted ? {openHosted} : {})} /> : undefined}><SettingsPage title="Berry Account" icon="person" description="Manage your profile, plan and usage.">
    {!value ? <Text style={{color: color.secondary}}>Loading account…</Text> : <>
      {(!connected || value.feedback === 'error') && <View style={{padding: scaled(16), borderRadius: radius(14), gap: scaled(12), backgroundColor: color.fill}}>
        <Text accessibilityLiveRegion="polite" style={{color: value.feedback === 'error' ? color.danger : color.ink}}>{value.message}</Text>
        {['saved', 'pending', 'disconnecting'].includes(value.phase) && <Button label={value.phase === 'disconnecting' ? 'Finish signing out' : 'Resume account connection'}
          primary disabled={disabled} onPress={() => {void act({action: 'resume'})}} />}
        {value.phase === 'unavailable' && <Button label="Retry connection" disabled={disabled} onPress={() => {void act({action: 'session'})}} />}
      </View>}
      {!account.connected && <Notice>Connection lost. These are the last received account details.</Notice>}
      {connected && <>
        <SettingsSection title="Profile" description="Your identity across Berry and your connected machines.">
        <SettingRow label="Email"><Text selectable style={{color: color.ink, fontSize: scaled(14), lineHeight: scaled(22)}}>{value.profile?.email ?? value.email}</Text></SettingRow>
        <SettingsField label="Profile name" accessibilityLabel="Profile name" value={name} onChangeText={setName}
          autoCapitalize="none" autoCorrect={false} autoComplete="name" editable={!disabled} maxLength={128} />
        <SettingsActions><Button label="Save profile" primary disabled={disabled || name === value.profile?.name} onPress={() => {void act({action: 'profile', name})}} /></SettingsActions>
        </SettingsSection>
        {account.scope === 'machine' && <AccountMail account={account} identity={environment.identity} />}
        <SettingsSection title="Credits" description="One balance for every model and service Berry Cloud runs for you. One credit is one US cent of usage."
          actions={<Button label="Refresh account" icon="refresh" compact disabled={disabled} onPress={() => {void act({action: 'refresh'})}} />}>
        {!value.credits && <Text style={{color: color.secondary}}>No credits yet. Refresh or check your plan below.</Text>}
        {!!value.credits && <SettingRow label="Available credits">
          <Text style={{color: color.ink, fontSize: scaled(25), letterSpacing: scaled(-0.6), fontWeight: font.weight.semibold}}>{credits(value.credits.available)}</Text>
          <Text style={{color: color.secondary, fontSize: scaled(13)}}>{credits(value.credits.charged)} used · {credits(value.credits.reserved)} held for work in progress</Text>
        </SettingRow>}

        </SettingsSection>
        <SettingsSection title="Plans and credits" description="Manage your plan, buy credits and see billing."
          actions={<Button label="Refresh billing" icon="refresh" compact disabled={disabled} onPress={() => {void act({action: 'billing-refresh'})}} />}>
        {account.loadingDetails && <Text accessibilityLiveRegion="polite" style={{color: color.secondary}}>Loading plans and billing…</Text>}
        {!!account.detailsError && <Notice>{account.detailsError}</Notice>}
        {value.billing?.mode === 'test' && <Text style={{color: color.secondary}}>Test payments. No real payment is collected.</Text>}

        {!!value.pendingSubscription && <Button label="Resume saved subscription change" disabled={disabled} onPress={() => {void act({action: 'subscription', ...value.pendingSubscription!})}} />}
        {value.billing?.subscriptions?.filter(sub => !['canceled', 'incomplete_expired'].includes(sub.status)).map(sub => {
          const next = value.catalog?.offers.find(offer => offer.revision === sub.offerRevision)
          return <View key={sub.id} style={{gap: scaled(8)}}>
            <Text style={{color: color.ink}}>{sub.status === 'past_due' || sub.status === 'unpaid' ? 'Payment needs attention. Update your payment method to renew your plan credits.'
              : sub.cancelAtPeriodEnd ? `Subscription ends ${sub.periodEnd ? new Date(sub.periodEnd).toLocaleDateString() : 'at the end of this period'}. Your plan credits stay usable until then.`
              : `${next?.offer.name ?? 'Subscription'} renews ${sub.periodEnd ? new Date(sub.periodEnd).toLocaleDateString() : 'at the next billing date'}.`}</Text>
            {sub.manageable && <Button label={sub.cancelAtPeriodEnd ? 'Keep subscription' : 'Cancel subscription'} disabled={selectionDisabled} onPress={() => setConfirmation({
              request: {id: environment.identity(), subscriptionId: sub.id, expected: sub.expected, change: sub.cancelAtPeriodEnd ? 'keep' : 'cancel'},
              message: sub.cancelAtPeriodEnd ? 'Keep this subscription and resume renewal at the displayed plan price?' : 'Stop renewal? Existing credits keep their original expiry.'})} />}
          </View>
        })}
        {value.billing?.changes?.filter(change => ['prepared', 'uncertain', 'manual', 'refused'].includes(change.phase)).map(change => <Text key={change.id} accessibilityLiveRegion="polite" style={{color: change.phase === 'manual' || change.phase === 'refused' ? color.danger : color.secondary}}>
          {change.phase === 'manual' ? 'A subscription change needs support review. Its original request is retained.' : change.phase === 'refused' ? 'The subscription changed before this request could be applied. Refresh billing before choosing again.' : 'Updating your subscription… Your current credits are unchanged.'}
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
          return <View key={item.revision} style={{gap: scaled(8), padding: scaled(16), borderWidth: 1, borderColor: color.border, borderRadius: radius(12)}}>
            <Text style={{color: color.secondary}}>{offer.kind === 'addon' ? 'ADD-ON' : offer.kind === 'credits' ? 'CREDITS' : 'PLAN'}</Text>
            <Text style={{color: color.ink, fontSize: scaled(18), fontWeight: font.weight.semibold}}>{offer.name}</Text>
            <Text style={{color: color.ink}}>{price(offer)}</Text>
            {offer.credits !== '0' && <Text style={{color: color.secondary}}>{credits(offer.credits)} credits{offer.kind === 'credits'
              ? `, usable for ${offer.price?.intervalMonths ?? 12} months` : ' each period'}</Text>}
            {!!offer.services.length && <Text style={{color: color.secondary}}>Includes {offer.services.join(', ')}</Text>}
            {selected && offer.kind !== 'credits' ? <Text style={{color: color.accent}}>Current plan</Text> : mapping && (offer.kind !== 'plan' || !base) && <Button label={offer.kind === 'addon' ? 'Add to plan' : offer.kind === 'credits' ? 'Buy credits' : 'Choose plan'}
              disabled={disabled || !!occupied || !!value.pendingPurchase || !supportsPayment || !value.billing?.embedded}
              onPress={() => {void act({action: 'checkout', id: environment.identity(), priceId: mapping.priceId})}} />}
            {offer.kind === 'plan' && base?.manageable && base.status === 'active' && !base.cancelAtPeriodEnd && mapping && base.offerRevision !== item.revision && <Button label={`Switch to ${offer.name} at renewal`}
              disabled={selectionDisabled} onPress={() => setConfirmation({request: {id: environment.identity(), subscriptionId: base.id, expected: base.expected, change: 'plan', priceId: mapping.priceId},
                message: `Switch to ${offer.name} (${price(offer)}) at the next renewal? Your current credits stay unchanged; the new plan's credits are issued after that payment.`})} />}
            {offer.kind === 'plan' && base && base.offerRevision === item.revision && !selected && <Text style={{color: color.secondary}}>Selected for the next renewal</Text>}
          </View>
        })}
        {value.catalog?.next && <Button label="More plans and credits" disabled={disabled} onPress={() => {void act({action: 'catalog', after: value.catalog!.next})}} />}
        {!supportsPayment && <Text style={{color: color.secondary}}>Purchases are not available in this mobile build. Your existing credits remain available.</Text>}
        {supportsPayment && value.billing && !value.billing.embedded && <Text style={{color: color.secondary, fontSize: scaled(13), lineHeight: scaled(20), paddingVertical: scaled(16)}}>In-app payment is not yet enabled by the account service.</Text>}
        {value.billing?.purchases.map(purchase => <View key={purchase.id} style={{gap: scaled(8)}}>
          <Text style={{color: color.ink}}>Purchase: {purchase.phase}{purchase.fulfillment ? ` · Credits: ${purchase.fulfillment.state}` : ''}</Text>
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
        </SettingsSection>
        <AccountData account={account} identity={environment.identity} />
        {account.scope === 'machine' && <Details label="Connection details">
        {!!value.verifiedAt && <Text style={{color: color.secondary}}>Last verified: {new Date(value.verifiedAt).toLocaleString()}</Text>}
        {!!value.models?.failure && <Text style={{color: color.secondary}}>{value.models.failure}</Text>}
        {!!value.models?.reopenRequired && !!apply && <>
          <Text style={{color: color.secondary}}>Berry Cloud models changed. Reopen this machine to use them; existing conversations keep their current connections.</Text>
          <Button label="Reopen with current Cloud models" disabled={disabled} onPress={() => {void apply().catch(() => setError('The machine could not reopen. Your saved account remains available.'))}} />
        </>}
        <Button label="Refresh available models" disabled={disabled} onPress={() => {void act({action: 'models'})}} />
        <Button label="Renew machine access" disabled={disabled} onPress={() => {void act({action: 'rotate'})}} />
        </Details>}
      </>}
      {value.phase !== 'signed-out' && <SettingsActions><Button label="Sign out" disabled={disabled} onPress={() => {setPayment(undefined); void act({action: 'disconnect'})}} /></SettingsActions>}
    </>}
    {!!(error || account.error) && <Notice>{error || account.error}</Notice>}
  </SettingsPage></AccountSettings>
}
