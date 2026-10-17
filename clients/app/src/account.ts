import {useCallback, useEffect, useRef, useState} from 'react'
import type {Api} from '../../shared/api.ts'
import type {Json} from '../../../machine/memory/value.ts'
import {useResource} from './resource.ts'
import {readAccount, type Account} from '../../../server/account.ts'
export type {Account, Purchase, Offer} from '../../../server/account.ts'

/** One observation for the shell and account screen. Credentials stay on the machine. */
export function useAccount(api: Api | undefined, enabled: boolean) {
  const observation = useResource(api, 'account', enabled, readAccount)
  const [billingRefresh, setBillingRefresh] = useState(0)
  const [working, setWorking] = useState(false), [error, setError] = useState('')
  const [signingOut, setSigningOut] = useState(false), [, tick] = useState(0)
  const alive = useRef(true), operation = useRef<{api: Api; controller: AbortController} | undefined>(undefined)
  const selected = useRef(api); selected.current = api
  const savedRefresh = useRef<{api: Api; until: number} | undefined>(undefined)
  useEffect(() => {alive.current = true; return () => {alive.current = false}}, [])
  useEffect(() => {
    setWorking(false); setSigningOut(false); setError('')
    return () => {if (api && operation.current?.api === api) operation.current.controller.abort()}
  }, [api])
  const act = useCallback(async (input: Json) => {
    // Public sign-in choices are an optional observation, as for a browser
    // account: their delay or failure neither occupies account mutation nor
    // reports a failed action.
    if (api && input && typeof input === 'object' && 'action' in input && input.action === 'providers')
      return api.resource('account', AbortSignal.timeout(60000), input).catch(() => undefined)
    if (!api || selected.current !== api || operation.current?.api === api && !operation.current.controller.signal.aborted) return
    if (input && typeof input === 'object' && 'action' in input && input.action === 'billing-refresh') setBillingRefresh(value => value + 1)
    if (input && typeof input === 'object' && 'action' in input && input.action === 'disconnect') setSigningOut(true)
    const active = {api, controller: new AbortController()}; operation.current = active
    setWorking(true); setError('')
    try {return await api.resource('account', AbortSignal.any([active.controller.signal, AbortSignal.timeout(60000)]), input)}
    catch {if (alive.current && selected.current === api && !active.controller.signal.aborted) setError('The action was not confirmed. Check your connection and refresh your account before trying again.')}
    finally {if (operation.current === active) {operation.current = undefined; if (alive.current && selected.current === api) setWorking(false)}}
  }, [api])
  const value = observation.value
  useEffect(() => {if (value && !value.access && !working) setSigningOut(false)}, [value, working])
  useEffect(() => {
    if (!value?.access) return
    const timer = setTimeout(() => tick(value => value + 1), Math.max(0, value.access.until - Date.now()) + 1)
    return () => clearTimeout(timer)
  }, [value?.access?.until])
  useEffect(() => {
    if (!api || !enabled || !observation.connected || !value || !['saved', 'connected'].includes(value.phase)) {
      savedRefresh.current = undefined
      return
    }
    // A fast Reset can replace the host between polls without an observed
    // disconnected/connected transition. Its newly verified session lease must
    // refresh even when this Api and the observed phase are unchanged. Wait for
    // any previous action; admit once per lease so stale polls cannot loop.
    const until = value.access?.until
    if (!until || until <= Date.now() || working || value.busy || operation.current?.api === api
      || savedRefresh.current?.api === api && savedRefresh.current.until === until) return
    const refresh = () => {
      savedRefresh.current = {api, until}
      void act({action: value.phase === 'saved' ? 'refresh' : 'session'})
    }
    if (value.phase === 'saved') {refresh(); return}
    const timer = setTimeout(refresh, Math.max(0, until - Date.now() - 15000))
    return () => clearTimeout(timer)
  }, [api, enabled, observation.connected, value?.phase, value?.busy, value?.access?.until, working, act])
  useBillingRefresh(value, enabled && observation.connected, act, billingRefresh)
  return {...observation, scope: 'machine' as const, act, error: error || observation.error, working, signingOut,
    authenticated: enabled && !signingOut && (!!value?.access && value.access.until > Date.now() || value?.verifying === true),
    disabled: working || !observation.connected || !!value?.busy}
}
export type AccountController = Omit<ReturnType<typeof useAccount>, 'scope'> & {scope: 'machine' | 'browser'; canSelectServer?: boolean;
  loadingDetails?: boolean; detailsError?: string}

/** Bounded observation of already accepted work; refreshing never submits a payment. */
export function useBillingRefresh(value: Account | undefined, enabled: boolean, act: (input: Json) => Promise<unknown>, refreshVersion = 0) {
  const polling = useRef({scope: '', attempts: 0})
  const pending = value?.billing?.purchases.some(item => ['prepared', 'uncertain', 'open'].includes(item.phase) || item.phase === 'complete' && item.fulfillment?.state === 'pending')
    || value?.billing?.changes?.some(item => ['prepared', 'uncertain'].includes(item.phase))
  // Billing can arrive after the session timestamp in the same refresh. Watch
  // its semantic state, without restarting the timer on every unchanged read.
  const scope = `${value?.origin}/${value?.accountId}/${refreshVersion}/` + (value?.billing?.purchases ?? []).map(item => `${item.id}/${item.phase}/${item.fulfillment?.state ?? ''}`).join(',') +
    (value?.billing?.changes ?? []).map(item => `${item.id}/${item.phase}`).join(',')
  useEffect(() => {
    if (!enabled || value?.phase !== 'connected' || !value.billing) return
    // An explicit refresh can be observing a change made in the secure portal.
    if (!pending && refreshVersion === 0) return
    if (polling.current.scope !== scope) polling.current = {scope, attempts: 0}
    if (polling.current.attempts >= 12) return
    const timer = setTimeout(() => {polling.current.attempts++; void act({action: 'refresh'})}, 5000)
    return () => clearTimeout(timer)
  }, [enabled, value?.phase, value?.verifiedAt, act, refreshVersion, scope, pending])
}
