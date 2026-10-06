import {useEffect, useRef, useState} from 'react'
import {Text, TextInput, View} from 'react-native'
import type {Api} from '../../../shared/api.ts'
import type {MailSettings} from '../../../shared/mail.ts'
import type {Json} from '../../../../machine/memory/value.ts'
import type {Environment} from '../platform/contracts.ts'
import {useResource} from '../resource.ts'
import {useTheme} from '../theme.tsx'
import {Payment, supportsPayment, type PaymentDetails} from '../platform/payment'
import {Button} from './button.tsx'
import {AccountMail} from './account-mail.tsx'

type Purchase = {id: string; product: string; kind: string; offerRevision: string; phase: string; blocking: boolean; cancelRequested: boolean;
  fulfillment: {state: string} | null}
type Offer = {product: string; revision: string; offer: {kind: string; name: string; price: {amountMinor: string; currency: string; intervalMonths: number} | null;
  grants: {meter: string; amount: string}[]}}
type Account = {contract: 'berry-cloud-account-v1'; origin: string; phase: string; message: string; busy: boolean; email?: string | null;
  verifiedAt?: string | null; profile?: {name: string; email: string} | null;
  quotas?: {unit: string; available: string; reserved: string; charged: string}[];
  models?: {available: number; applied: number; reopenRequired: boolean};
  periods?: {offerRevision: string; startsAt: string; endsAt: string}[];
  catalog?: {offers: Offer[]; meters: Record<string, {unit: string}>; checkout: {offerRevision: string; priceId: string}[]; next: string | null} | null;
  billing?: {mode: string | null; embedded?: boolean; purchases: Purchase[]} | null;
  pendingPurchase?: {id: string; priceId: string} | null; mail?: MailSettings | null}

function price(offer: Offer['offer']) {
  if (!offer.price) return 'Free'
  const {amountMinor, currency, intervalMonths} = offer.price
  const digits = ['ISK', 'UGX'].includes(currency) ? 2 : new Intl.NumberFormat('en', {style: 'currency', currency}).resolvedOptions().maximumFractionDigits ?? 2
  const units = 10n ** BigInt(digits), amount = BigInt(amountMinor)
  return `${currency} ${amount / units}${digits ? '.' + (amount % units).toString().padStart(digits, '0') : ''} / ${intervalMonths === 1 ? 'month' : `${intervalMonths} months`}`
}

/** One account screen for all clients. The authenticated transport owns sessions. */
export function CloudAccount({api, environment, apply}: {api: Api; environment: Pick<Environment, 'identity'>; apply?(): Promise<void>}) {
  const {color} = useTheme(), observation = useResource<Account>(api, 'account', true)
  const [mode, setMode] = useState<'signin' | 'signup' | 'reset'>('signin')
  const [email, setEmail] = useState(''), [password, setPassword] = useState(''), [name, setName] = useState('')
  const [working, setWorking] = useState(false), [error, setError] = useState(''), [payment, setPayment] = useState<PaymentDetails>()
  const value = observation.value, connected = value?.phase === 'connected', disabled = working || !observation.connected || !!value?.busy
  const alive = useRef(true)
  const polling = useRef({scope: '', attempts: 0})
  useEffect(() => {alive.current = true; return () => {alive.current = false}}, [])
  const act = async (input: Json) => {
    setWorking(true); setError('')
    try {return await api.resource('account', AbortSignal.timeout(60000), input)}
    catch {if (alive.current) setError('The action was not confirmed. Refresh to inspect the saved account before trying again.')}
    finally {if (alive.current) setWorking(false)}
  }
  useEffect(() => {if (value?.profile) setName(value.profile.name)}, [value?.profile?.name])
  useEffect(() => {if (value?.email) setEmail(value.email)}, [value?.email])
  useEffect(() => {
    if (!value || !['saved', 'connected'].includes(value.phase)) return
    if (value.phase === 'saved') {void act({action: 'refresh'}); return}
    const pending = value.billing?.purchases.some(item => ['prepared', 'uncertain'].includes(item.phase) || item.phase === 'complete' && item.fulfillment?.state === 'pending')
    if (!pending) return
    const scope = value.billing!.purchases.map(item => `${item.id}/${item.phase}/${item.fulfillment?.state ?? ''}`).join(',')
    if (polling.current.scope !== scope) polling.current = {scope, attempts: 0}
    if (polling.current.attempts >= 12) return
    const timer = setTimeout(() => {polling.current.attempts++; void act({action: 'refresh'})}, 5000)
    return () => clearTimeout(timer)
  }, [value?.phase, value?.verifiedAt])
  useEffect(() => {if (!connected || !observation.connected) setPayment(undefined)}, [connected, observation.connected])
  const field = (label: string, current: string, change: (value: string) => void, secret = false) => <View style={{gap: 6}}>
    <Text style={{color: color.secondary}}>{label}</Text>
    <TextInput accessibilityLabel={label} value={current} onChangeText={change} secureTextEntry={secret} autoCapitalize="none" autoCorrect={false}
      autoComplete={secret ? mode === 'signup' ? 'new-password' : 'current-password' : label === 'Email' ? 'email' : 'name'}
      style={{padding: 12, borderWidth: 1, borderColor: color.border, borderRadius: 10, color: color.ink, backgroundColor: color.surface}} />
  </View>
  return <View style={{gap: 16, maxWidth: 760, width: '100%'}}>
    <Text accessibilityRole="header" style={{color: color.ink, fontSize: 24, fontWeight: '600'}}>Berry Account</Text>
    <Text style={{color: color.secondary}}>Your account, plans and allowances for local and hosted machines.</Text>
    {!value ? <Text style={{color: color.secondary}}>Loading account…</Text> : <>
      <Text accessibilityLiveRegion="polite" style={{color: color.ink}}>{value.message}</Text>
      {!observation.connected && <Text style={{color: color.danger}}>Connection lost. These are the last received account details.</Text>}
      {!!value.verifiedAt && <Text style={{color: color.secondary}}>Last verified: {new Date(value.verifiedAt).toLocaleString()}</Text>}
      {['signed-out', 'expired'].includes(value.phase) && <>
        <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 8}}>
          <Button label="Sign in" selected={mode === 'signin'} onPress={() => setMode('signin')} />
          <Button label="Create account" selected={mode === 'signup'} onPress={() => setMode('signup')} />
        </View>
        {mode === 'signup' && field('Name', name, setName)}
        {field('Email', email, setEmail)}
        {mode !== 'reset' && field('Password', password, setPassword, true)}
        <Button label={mode === 'signup' ? 'Create Berry account' : mode === 'reset' ? 'Send reset email' : 'Sign in to Berry'} primary disabled={disabled}
          onPress={() => {const input = {action: mode, email, ...(mode !== 'reset' ? {password} : {}), ...(mode === 'signup' ? {name} : {})}; setPassword(''); void act(input)}} />
        <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 8}}>
          <Button label="Forgot password" disabled={disabled} onPress={() => setMode('reset')} />
          <Button label="Resend verification email" disabled={disabled || !email} onPress={() => {void act({action: 'verify', email})}} />
        </View>
        <Text style={{color: color.secondary}}>Signing in connects this local machine. It does not create a hosted machine.</Text>
      </>}
      {['saved', 'pending', 'disconnecting'].includes(value.phase) && <Button label={value.phase === 'disconnecting' ? 'Finish signing out' : 'Resume account connection'} disabled={disabled} onPress={() => {void act({action: 'resume'})}} />}
      {connected && <>
        <Text selectable style={{color: color.ink}}>{value.profile?.email ?? value.email}</Text>
        {field('Profile name', name, setName)}
        <Button label="Save profile" disabled={disabled || name === value.profile?.name} onPress={() => {void act({action: 'profile', name})}} />
        <AccountMail account={{value, act, disabled}} identity={environment.identity} />
        <Text accessibilityRole="header" style={{color: color.ink, fontSize: 20}}>Usage and allowances</Text>
        {value.quotas?.map((item, index) => <Text key={index} style={{color: color.ink}}>{item.available} {item.unit} available · {item.charged} used · {item.reserved} reserved</Text>)}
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
      </>}
      {!['signed-out', 'unavailable'].includes(value.phase) && <Button label="Sign out" disabled={disabled} onPress={() => {setPayment(undefined); void act({action: 'disconnect'})}} />}
    </>}
    {!!error && <Text accessibilityRole="alert" style={{color: color.danger}}>{error}</Text>}
  </View>
}
