import {useCallback, useEffect, useRef, useState, type ReactNode} from 'react'
import type {Json} from '../../../../machine/memory/value.ts'
import {isObject} from '../../../../utils/object.ts'
import type {Connection} from '../../../shared/api.ts'
import type {Destination} from '../../../shared/destination.ts'
import {hostedConnection} from '../../../shared/connection.ts'
import {BrowserAccount, type BrowserAccountSnapshot} from '../browser-account.ts'
import {useBillingRefresh, type AccountController} from '../account.ts'
import type {Environment} from '../platform/contracts.ts'
import {AccountGate} from './account-gate.tsx'
import {AccountSettings} from './cloud-server.tsx'
import {CloudAccount} from './cloud-account.tsx'
import {AccountMachines} from './account-machines.tsx'
import {Startup} from './startup.tsx'
import {Button} from '../ui/button.tsx'
import {Text, View} from 'react-native'
import {openAccountAuthorization} from '../platform/external-link'
import {useTheme} from '../ui/theme.tsx'

/** The client's human session outlives connection selection. Hosted machines
 * retain independent custody; signing out this client must not sign them out. */
export function BrowserAccountView({environment, connect, open, forget, connection, destination, render}: {environment: Environment; connect(): void;
  open(settings: Connection): Promise<void>; forget(): void; connection?: Connection | undefined; destination?: Destination | undefined; render(account: AccountController): ReactNode}) {
  const owner = useRef<BrowserAccount | undefined>(undefined)
  const controls = useRef({open, forget}); controls.current = {open, forget}
  const [admitted, setAdmitted] = useState<Connection>()
  const [billingRefresh, setBillingRefresh] = useState(0)
  const [state, setState] = useState<BrowserAccountSnapshot>()
  const [entryError, setEntryError] = useState(''), [attempt, setAttempt] = useState(0), [profile, setProfile] = useState(false)
  const entering = useRef<string | undefined>(undefined), entryGeneration = useRef(0)
  const selected = environment.browserAccount!
  const [signInError, setSignInError] = useState(selected.authorizationError ? 'Sign-in was cancelled or could not be confirmed. Try again.' : '')
  const {color} = useTheme()
  const [recovery, setRecovery] = useState(selected.recovery?.finished ? undefined : selected.recovery)
  const finishRecovery = () => {if (recovery) {recovery.token = null; recovery.finished = true} setRecovery(undefined)}
  useEffect(() => {
    let account: BrowserAccount
    try {account = new BrowserAccount(selected.origin, selected.returnOrigin, environment.storage, selected.request ?? environment.request,
      {url: selected.authorizationURL, ...(selected.social ? {social: selected.social} : {})})}
    catch {setEntryError('This sign-in connection is invalid. Start again in Berry.'); return}
    owner.current = account; setState(account.snapshot())
    const remove = account.subscribe(() => setState(account.snapshot()))
    const refresh = () => {void account.act({action: 'session'})}
    refresh()
    const timer = setInterval(refresh, 30000), resume = environment.onResume(refresh)
    return () => {entryGeneration.current++; remove(); resume(); clearInterval(timer); account.close(); if (owner.current === account) owner.current = undefined}
  }, [selected, environment])
  const act = useCallback(async (input: Json) => {
    if (isObject(input) && ['social', 'signin', 'signup'].includes(String(input.action))) setSignInError('')
    if (isObject(input) && input.action === 'billing-refresh') setBillingRefresh(value => value + 1)
    if (isObject(input) && input.action === 'disconnect') {
      entryGeneration.current++; entering.current = undefined; setAdmitted(undefined); controls.current.forget()
    }
    const account = owner.current, result = await account?.act(input)
    return owner.current === account ? result : undefined
  }, [])
  const account: AccountController = {value: state?.value, scope: 'browser', canSelectServer: owner.current?.canSelectServer() ?? false, connected: state?.connected ?? false, error: state?.error || signInError,
    working: state?.working ?? false, signingOut: state?.signingOut ?? false, authenticated: state?.authenticated ?? false,
    disabled: !state || state.working, act}
  useBillingRefresh(state?.value, !!state?.connected, act, billingRefresh)
  const openHosted = async (id: string) => {
    const scope = account.value
    if (!scope?.accountId) throw new Error('Sign in before opening a machine')
    await act({action: 'application-select', id})
    const result = await act({action: 'machine-access', id})
    if (!result) throw new Error('Opening was not confirmed')
    const next = hostedConnection(result, {origin: scope.origin, accountId: scope.accountId, machineId: id})
    entryGeneration.current++; setAdmitted(next); await controls.current.open(next)
  }
  useEffect(() => {
    if (!account.authenticated || recovery || selected.authorizationURL) {entering.current = undefined; entryGeneration.current++; setAdmitted(undefined); setProfile(false); return}
    if (account.disabled || !account.value?.accountId || connection && connection === admitted) return
    if (destination && !connection) {setEntryError('This view needs its original machine. Open the conversation from Berry again.'); return}
    const scope = {origin: account.value.origin, accountId: account.value.accountId}
    if (connection && (!connection.hosted || connection.hosted.accountId !== scope.accountId || new URL(connection.url).origin !== scope.origin)) {
      // A restored transport preference is not account authority. Another
      // signed-in person opens their own destination without adopting this one.
      entering.current = undefined; entryGeneration.current++; setAdmitted(undefined); controls.current.forget(); return
    }
    const key = `${scope.origin}/${scope.accountId}/${connection?.url ?? 'default'}/${attempt}`
    if (entering.current === key) return
    entering.current = key
    const generation = ++entryGeneration.current
    const current = () => {
      const value = owner.current?.snapshot()
      return entryGeneration.current === generation && value?.authenticated && value.value.origin === scope.origin && value.value.accountId === scope.accountId
    }
    setEntryError('')
    void (async () => {
      let next: Connection
      if (connection) {
        const value = await act({action: 'machine-access', id: connection.hosted!.machineId})
        if (!current()) return
        next = hostedConnection(value, {...scope, machineId: connection.hosted!.machineId})
      } else {
        let result = await act({action: 'open'})
        const deadline = performance.now() + 90000
        while (current() && isObject(result) && result.status === 'starting' && typeof result.machineId === 'string') {
          if (performance.now() >= deadline) throw new Error('Application opening timed out')
          const id = result.machineId
          await new Promise(resolve => setTimeout(resolve, 1000))
          if (!current()) return
          // Once accepted, only observe that original destination. Polling never
          // provisions again or substitutes a different account machine.
          if (owner.current?.snapshot().working) continue
          result = await act({action: 'open-status', id})
        }
        if (!current()) return
        if (!isObject(result) || result.status !== 'ready' || !isObject(result.connection) || typeof result.connection.machineId !== 'string')
          throw new Error('Application hosting is unavailable')
        next = hostedConnection(result.connection, {...scope, machineId: result.connection.machineId})
      }
      if (!current()) return
      setAdmitted(next); await controls.current.open(next)
    })().catch(() => {if (current()) setEntryError('Berry could not finish opening. Your account and saved work are retained. Try again in a moment.')})
  }, [account.authenticated, account.disabled, account.value?.origin, account.value?.accountId, recovery, connection, destination, admitted, attempt, act])
  if (selected.authorizationURL && entryError) return <Text accessibilityRole="alert" style={{color: color.ink, padding: 32}}>{entryError}</Text>
  if (!account.authenticated || recovery) return <AccountGate account={account} disconnect={connect} recovery={recovery ? {...recovery, finish: finishRecovery} : undefined} />
  if (selected.authorizationURL) return <View style={{flex: 1, alignItems: 'center', justifyContent: 'center', gap: 20, padding: 32}}>
    <Text accessibilityRole="header" style={{color: color.ink, fontSize: 24}}>Continue in Berry</Text>
    <Text style={{color: color.secondary}}>Connect the Berry app you just opened as {account.value?.email}.</Text>
    <Button label="Continue in Berry" primary disabled={account.disabled} onPress={() => {void (async () => {
      const result = await act({action: 'authorize-native'})
      if (isObject(result) && typeof result.url === 'string') await openAccountAuthorization(result.url)
    })().catch(() => setEntryError('The app could not be opened. Start sign-in again in Berry.'))}} />
    <Button label="Use another account" disabled={account.disabled} onPress={() => {void act({action: 'disconnect'})}} />
    {!!account.error && <Text accessibilityRole="alert" style={{color: color.ink}}>{account.error}</Text>}
  </View>
  if (connection && admitted === connection) return render(account)
  if (profile) return <View style={{flex: 1}}>
    <Button label="Back" icon="arrow-back-outline" onPress={() => setProfile(false)} />
    <CloudAccount account={account} environment={environment} connect={connect} openHosted={openHosted} />
  </View>
  return <AccountSettings account={account} connect={connect}
    advanced={<AccountMachines account={account} identity={environment.identity} openHosted={openHosted} />}>
    <Startup error={entryError} retry={() => setAttempt(value => value + 1)} remote={connect} />
    <View style={{alignItems: 'center', padding: 16}}><Button label="Your account" icon="person-circle-outline" onPress={() => setProfile(true)} /></View>
  </AccountSettings>
}
