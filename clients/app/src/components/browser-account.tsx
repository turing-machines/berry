import {useCallback, useEffect, useRef, useState} from 'react'
import type {Json} from '../../../../machine/memory/value.ts'
import type {Connection} from '../../../shared/api.ts'
import {hostedConnection} from '../../../shared/connection.ts'
import {BrowserAccount, type BrowserAccountSnapshot} from '../browser-account.ts'
import type {AccountController} from '../account.ts'
import type {Environment} from '../platform/contracts.ts'
import {AccountGate} from './account-gate.tsx'
import {CloudAccount} from './cloud-account.tsx'

/** The shared account screens with browser cookie custody, before a machine is
 * selected. Machine entry still requires its own ordinary account admission. */
export function BrowserAccountView({environment, connect, open}: {environment: Environment; connect(): void; open(settings: Connection): Promise<void>}) {
  const owner = useRef<BrowserAccount | undefined>(undefined)
  const [state, setState] = useState<BrowserAccountSnapshot>()
  const selected = environment.browserAccount!
  const [recovery, setRecovery] = useState(selected.recovery?.finished ? undefined : selected.recovery)
  const finishRecovery = () => {if (recovery) {recovery.token = null; recovery.finished = true} setRecovery(undefined)}
  useEffect(() => {
    const account = new BrowserAccount(selected.origin, selected.returnOrigin, environment.storage, environment.request)
    owner.current = account; setState(account.snapshot())
    const remove = account.subscribe(() => setState(account.snapshot()))
    const refresh = () => {void account.act({action: 'session'})}
    refresh()
    const timer = setInterval(refresh, 30000), resume = environment.onResume(refresh)
    return () => {remove(); resume(); clearInterval(timer); account.close(); if (owner.current === account) owner.current = undefined}
  }, [selected, environment])
  const act = useCallback(async (input: Json) => {
    const account = owner.current, result = await account?.act(input)
    return owner.current === account ? result : undefined
  }, [])
  const account: AccountController = {value: state?.value, scope: 'browser', canSelectServer: owner.current?.canSelectServer() ?? false, connected: state?.connected ?? false, error: state?.error ?? '',
    working: state?.working ?? false, signingOut: state?.signingOut ?? false, authenticated: state?.authenticated ?? false,
    disabled: !state || state.working, act}
  return account.authenticated && !recovery ? <CloudAccount account={account} environment={environment} connect={connect} openHosted={async id => {
    const scope = account.value
    if (!scope?.accountId) throw new Error('Sign in before opening a machine')
    const result = await act({action: 'machine-access', id})
    if (!result) throw new Error('Opening was not confirmed')
    await open(hostedConnection(result, {origin: scope.origin, accountId: scope.accountId, machineId: id}))
  }} /> : <AccountGate account={account} disconnect={connect} recovery={recovery ? {...recovery, finish: finishRecovery} : undefined} />
}
