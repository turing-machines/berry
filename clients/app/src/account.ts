import {useCallback, useEffect, useRef, useState} from 'react'
import type {Api} from '../../shared/api.ts'
import type {Json} from '../../../machine/memory/value.ts'
import {useResource} from './resource.ts'
import {readAccount} from '../../../server/account.ts'
export type {Account, Purchase, Offer} from '../../../server/account.ts'

/** One observation for the shell and account screen. Credentials stay on the machine. */
export function useAccount(api: Api, enabled: boolean) {
  const observation = useResource(api, 'account', enabled, readAccount)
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
  return {...observation, scope: 'machine' as const, act, error: error || observation.error, working, signingOut,
    authenticated: enabled && !signingOut && !!value?.access && value.access.until > Date.now(),
    disabled: working || !observation.connected || !!value?.busy}
}
export type AccountController = Omit<ReturnType<typeof useAccount>, 'scope'> & {scope: 'machine' | 'browser'; canSelectServer?: boolean}
