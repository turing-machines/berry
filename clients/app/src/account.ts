import {useCallback, useEffect, useRef, useState} from 'react'
import type {Api} from '../../shared/api.ts'
import type {Json} from '../../../machine/memory/value.ts'
import {useResource} from './resource.ts'
import type {HostingSettings} from '../../shared/hosting.ts'
import type {MailSettings} from '../../shared/mail.ts'

export type Purchase = {id: string; product: string; kind: string; offerRevision: string; phase: string; blocking: boolean; cancelRequested: boolean;
  fulfillment: {state: string} | null}
export type Offer = {product: string; revision: string; offer: {kind: string; name: string; price: {amountMinor: string; currency: string; intervalMonths: number} | null;
  grants: {meter: string; amount: string}[]}}
export type Account = {contract: 'berry-cloud-account-v1'; origin: string; phase: string; message: string; busy: boolean;
  machineId?: string; server?: {version: number; origin: string; reopenRequired: boolean; choices: {label: string; origin: string}[]};
  access: {until: number} | null;
  feedback?: 'info' | 'success' | 'error'; email?: string | null; verifiedAt?: string | null; profile?: {name: string; email: string} | null;
  quotas?: {unit: string; available: string; reserved: string; charged: string}[];
  models?: {available: number; applied: number; reopenRequired: boolean};
  periods?: {offerRevision: string; startsAt: string; endsAt: string}[];
  catalog?: {offers: Offer[]; meters: Record<string, {unit: string}>; checkout: {offerRevision: string; priceId: string}[]; next: string | null} | null;
  billing?: {mode: string | null; embedded?: boolean; purchases: Purchase[]} | null;
  pendingPurchase?: {id: string; priceId: string} | null;
  mail?: MailSettings | null
  hosting?: HostingSettings | null}

/** One observation for the shell and account screen. Credentials stay on the machine. */
export function useAccount(api: Api, enabled: boolean) {
  const observation = useResource<Account>(api, 'account', enabled)
  const [working, setWorking] = useState(false), [error, setError] = useState('')
  const [signingOut, setSigningOut] = useState(false), [, tick] = useState(0)
  const alive = useRef(true), lock = useRef(false), polling = useRef({scope: '', attempts: 0})
  useEffect(() => {alive.current = true; return () => {alive.current = false}}, [])
  const act = useCallback(async (input: Json) => {
    if (lock.current) return
    if (input && typeof input === 'object' && 'action' in input && input.action === 'disconnect') setSigningOut(true)
    lock.current = true; setWorking(true); setError('')
    try {return await api.resource('account', AbortSignal.timeout(60000), input)}
    catch {if (alive.current) setError('The action was not confirmed. Check your connection and refresh your account before trying again.')}
    finally {lock.current = false; if (alive.current) setWorking(false)}
  }, [api])
  const value = observation.value
  useEffect(() => {if (value && !value.access && !working) setSigningOut(false)}, [value, working])
  useEffect(() => {
    if (!value?.access) return
    const timer = setTimeout(() => tick(value => value + 1), Math.max(0, value.access.until - Date.now()) + 1)
    return () => clearTimeout(timer)
  }, [value?.access?.until])
  useEffect(() => {
    if (!enabled || !observation.connected || !value) return
    if (value.phase === 'saved') {void act({action: 'refresh'}); return}
    if (value.phase !== 'connected') return
    const pending = value.billing?.purchases.some(item => ['prepared', 'uncertain'].includes(item.phase) || item.phase === 'complete' && item.fulfillment?.state === 'pending')
    if (!pending) return
    const scope = value.billing!.purchases.map(item => `${item.id}/${item.phase}/${item.fulfillment?.state ?? ''}`).join(',')
    if (polling.current.scope !== scope) polling.current = {scope, attempts: 0}
    if (polling.current.attempts >= 12) return
    const timer = setTimeout(() => {polling.current.attempts++; void act({action: 'refresh'})}, 5000)
    return () => clearTimeout(timer)
  }, [enabled, observation.connected, value?.phase, value?.verifiedAt, act])
  return {...observation, act, error, working, signingOut,
    authenticated: enabled && !signingOut && !!value?.access && value.access.until > Date.now(),
    disabled: working || !observation.connected || !!value?.busy}
}
export type AccountController = ReturnType<typeof useAccount>
