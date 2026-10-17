import {Notice} from '../ui/notice.tsx'
import {useEffect, useRef, useState} from 'react'
import {Text} from '../ui/text.tsx'
import {TextField} from '../ui/text-field.tsx'
import type {AccountController} from '../account.ts'
import {useStyle} from '../ui/style.tsx'
import {readAccountClosure, type AccountClosure} from '../../../../server/account.ts'
import {SettingsSection, SettingRow, SettingsActions} from '../ui/settings.tsx'
import {Button} from '../ui/button.tsx'
import {Dialog} from '../platform/dialog'
import {saveAccountExport} from '../platform/account-export'

export function AccountData({account, identity}: {account: AccountController; identity(): string}) {
  const {color} = useStyle(), [error, setError] = useState(''), [working, setWorking] = useState(false)
  const [password, setPassword] = useState(''), [request, setRequest] = useState<string>()
  const [accepted, setAccepted] = useState<AccountClosure | null | undefined>()
  const current = useRef(''), busy = useRef(false)
  const scope = `${account.value?.origin}/${account.value?.accountId}`
  current.current = scope
  useEffect(() => {current.current = scope; setAccepted(undefined); setPassword(''); setRequest(undefined); setError(''); return () => {current.current = ''}}, [scope])
  useEffect(() => {setAccepted(undefined)}, [account.value?.billing?.closure])
  const closure = accepted === undefined ? account.value?.billing?.closure : accepted
  const run = async (work: () => Promise<void>) => {
    if (busy.current) return
    busy.current = true; setWorking(true); setError('')
    try {await work()}
    catch {if (current.current === scope) setError('The action was not confirmed. Refresh your account before continuing.')}
    finally {busy.current = false; if (current.current === scope) setWorking(false)}
  }
  const exported = async () => {
    const pages: unknown[] = []
    let bytes = 0
    for (const section of ['profile','machines','enrollments','periods','usage']) {
      let after = ''
      for (;;) {
        if (current.current !== scope) throw new Error('Account changed')
        const value = await account.act({action: 'account-export', section, after})
        if (!value || typeof value !== 'object' || Array.isArray(value) || !('contract' in value) || value.contract !== 'berry-account-export-v1'
          || !('accountId' in value) || value.accountId !== account.value?.accountId || !('section' in value) || value.section !== section
          || !('items' in value) || !Array.isArray(value.items) || value.items.length > 100 || !('next' in value)
          || value.next !== null && (typeof value.next !== 'string' || value.next <= after)) throw new Error('Invalid account export page')
        const text = JSON.stringify(value)
        bytes += new TextEncoder().encode(text).byteLength
        if (bytes > 64 * 1024 * 1024 || pages.length >= 10000) throw new Error('Use support for a larger account export')
        pages.push(value)
        if (value.next === null) break
        after = value.next as string
      }
    }
    if (current.current !== scope) throw new Error('Account changed')
    await saveAccountExport(JSON.stringify({format: 'berry-account-export-v1', pages}, null, 2))
  }
  const disabled = account.disabled || working
  return <SettingsSection title="Account data" description="Conversations and files stay on your machines.">
    <SettingRow label="Export account records" description="Download your profile, connected machines, plans and usage.">
      <SettingsActions><Button label="Export account records" disabled={disabled} onPress={() => {void run(exported)}} /></SettingsActions>
    </SettingRow>
    {closure ? <>
      <Text style={{color: color.ink}}>Account closes on {new Date(closure.effectiveAt).toLocaleString()}. Your paid access continues until then.</Text>
      {closure.phase === 'review' && <Notice>Subscription cancellation needs review. Contact support.</Notice>}
      {closure.phase === 'cancelling' && <Text style={{color: color.secondary}}>Cancelling subscription renewals…</Text>}
      <Text style={{color: color.secondary}}>Keeping your account does not restart subscription renewals. You can choose that separately under your plan.</Text>
      <Button label="Keep my account" disabled={disabled || Date.parse(closure.effectiveAt) <= Date.now()} onPress={() => {void run(async () => {
        const result = await account.act({action: 'withdraw-closure', id: closure.id})
        if (!result || typeof result !== 'object' || !('closure' in result) || result.closure !== null) throw new Error('Closure withdrawal unconfirmed')
        if (current.current === scope) setAccepted(null)
        await account.act({action: 'refresh'})
      })}} />
    </> : <SettingRow label="Close account" description="Cancel renewals and close your Berry account when paid access ends.">
      <SettingsActions><Button label="Close account" disabled={disabled} onPress={() => {setPassword(''); setRequest(identity())}} /></SettingsActions>
    </SettingRow>}
    {!!request && <Dialog title="Close your account" close={() => {if (!working) {setRequest(undefined); setPassword('')}}}>
      <Text style={{color: color.ink}}>Renewals for your plan and add-ons will be cancelled. Your account closes when your paid access ends; a Free account closes immediately. Your local conversations and files are kept.</Text>
      <Text style={{color: color.secondary}}>Export your account records before closing. Financial records are retained.</Text>
      <TextField label="Current password" accessibilityLabel="Current password" secureTextEntry value={password} onChangeText={setPassword} autoCapitalize="none" autoCorrect={false}
        editable={!disabled} maxLength={128} placeholder="Current password" />
      <Button label="Confirm account closure" disabled={disabled || password.length < 12} onPress={() => {void run(async () => {
        const id = request, result = await account.act({action: 'close-account', id, password})
        if (!result || typeof result !== 'object' || !('closure' in result)) throw new Error('Closure unconfirmed')
        const value = readAccountClosure(result.closure)
        if (!value || value.id !== id || current.current !== scope) throw new Error('Account closure changed')
        setAccepted(value); setPassword(''); setRequest(undefined)
        await account.act({action: 'refresh'})
      })}} />
    </Dialog>}
    {!!error && <Notice>{error}</Notice>}
  </SettingsSection>
}
