import {useEffect, useState} from 'react'
import {Text, TextInput, View} from 'react-native'
import {setStringAsync} from '../platform/clipboard.ts'
import type {Mailbox, MailboxAccess} from '@berry/cloud-client/mailboxes'
import type {AccountController} from '../account.ts'
import {useTheme} from '../theme.tsx'
import {Button} from './button.tsx'
import {Checkbox} from '../platform/checkbox'

function Permission({mailbox, machine, permission, label, account, disabled}: {mailbox: string; machine: string;
  permission: MailboxAccess | undefined; label: string; account: AccountController; disabled: boolean}) {
  const {color} = useTheme(), current = permission?.mode ?? 'none', revision = permission?.revision ?? '0'
  const [draft, setDraft] = useState<{mode: MailboxAccess['mode']; revision: string} | null>(null)
  const mode = draft?.mode ?? current
  useEffect(() => {
    setDraft(held => held?.mode === current ? null : held)
  }, [current, revision])
  const stale = !!draft && draft.revision !== revision
  const read = mode === 'read' || mode === 'read-send', send = mode === 'send' || mode === 'read-send'
  const change = (read: boolean, send: boolean) => setDraft({revision: draft?.revision ?? revision,
    mode: read ? send ? 'read-send' : 'read' : send ? 'send' : 'none'})
  const saved = current === 'none' ? 'No access' : current === 'read-send' ? 'Read and send' : current === 'read' ? 'Read only' : 'Send only'
  return <View style={{gap: 6, borderTopWidth: 1, borderColor: color.border, paddingTop: 12}}>
    <Text style={{color: color.ink, fontWeight: '600'}}>{label}</Text>
    <Text style={{color: color.secondary}}>Saved: {saved}</Text>
    <View style={{flexDirection: 'row', flexWrap: 'wrap'}}>
      <Checkbox label="Read" accessibilityLabel={`Read: ${label}`} checked={read} disabled={disabled} change={() => change(!read, send)} />
      <Checkbox label="Send" accessibilityLabel={`Send: ${label}`} checked={send} disabled={disabled} change={() => change(read, !send)} />
    </View>
    {stale && <><Text accessibilityRole="alert" style={{color: color.danger}}>Permissions changed elsewhere. Review the saved access before editing again.</Text>
      <Button label={`Use saved access: ${label}`} disabled={disabled} onPress={() => setDraft(null)} /></>}
    <Button label="Save access" accessibilityLabel={`Save access: ${label}`} disabled={disabled || stale || mode === current}
      onPress={() => {void account.act({action: 'mail-access', id: mailbox, machineId: machine, expectedRevision: draft?.revision ?? revision, mode})}} />
  </View>
}

function MailboxCard({box, account}: {box: Mailbox; account: AccountController}) {
  const {color} = useTheme(), mail = account.value!.mail!, data = mail.data!
  const [draft, setDraft] = useState<{name: string; revision: string} | null>(null)
  const name = draft?.name ?? box.handle
  const [copy, setCopy] = useState('')
  const normalized = name.trim().toLowerCase(), valid = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(normalized)
  useEffect(() => {
    setDraft(held => held?.name.trim().toLowerCase() === box.handle ? null : held)
  }, [box.handle, box.revision])
  useEffect(() => {setCopy('')}, [box.address])
  const changed = normalized !== box.handle, stale = !!draft && draft.revision !== box.revision
  const disabled = account.disabled || !mail.fresh || !!mail.pending
  return <View style={{gap: 12, padding: 16, borderWidth: 1, borderColor: color.border, borderRadius: 12}}>
    <Text style={{color: color.secondary}}>{box.isDefault ? 'Default mailbox' : 'Mailbox'}</Text>
    <Text selectable accessibilityLabel={`Email address: ${box.address}`} style={{color: color.ink, fontSize: 18, fontWeight: '600'}}>{box.address}</Text>
    <Button label="Copy address" accessibilityLabel={`Copy ${box.address}`} onPress={() => {
      void setStringAsync(box.address).then(ok => setCopy(ok ? 'Address copied.' : 'Copy was unavailable. Select the address to copy it.'))
        .catch(() => setCopy('Copy was unavailable. Select the address to copy it.'))
    }} />
    {!!copy && <Text accessibilityLiveRegion="polite" style={{color: color.secondary}}>{copy}</Text>}
    {!!box.aliases.length && <View style={{gap: 4}}><Text style={{color: color.secondary}}>Previous addresses for this mailbox</Text>
      {box.aliases.map(alias => <Text selectable key={alias} style={{color: color.ink}}>{alias}</Text>)}
    </View>}
    <Text style={{color: color.ink}}>Address name</Text>
    <TextInput accessibilityLabel={`Address name: ${box.address}`} value={name} onChangeText={name => setDraft({name, revision: draft?.revision ?? box.revision})} autoCapitalize="none" autoCorrect={false}
      editable={!disabled} maxLength={32} style={{padding: 12, borderRadius: 8, borderWidth: 1, borderColor: color.border, color: color.ink, backgroundColor: color.surface}} />
    <Text style={{color: color.secondary}}>3–32 letters, digits or internal hyphens. Previous names stay attached to this mailbox.</Text>
    {changed && <Text style={{color: valid ? color.ink : color.danger}}>New address: {normalized}@{box.domain}</Text>}
    {stale && <><Text accessibilityRole="alert" style={{color: color.danger}}>The address changed elsewhere. Your edited name is still here.</Text>
      <Button label="Review current address" disabled={disabled} onPress={() => setDraft(null)} /></>}
    <Button label="Save address" accessibilityLabel={`Save address: ${box.address}`} disabled={disabled || stale || !valid || !changed}
      onPress={() => {void account.act({action: 'mail-rename', id: box.id, expectedRevision: draft?.revision ?? box.revision, handle: normalized})}} />
    <Text accessibilityRole="header" style={{color: color.ink, fontWeight: '600'}}>Machine access</Text>
    <Text style={{color: color.secondary}}>Choose which machines may read or send. Agents also need permission within their machine.</Text>
    {!data.machines.length && <Text style={{color: color.secondary}}>No machines are connected to this account.</Text>}
    {data.machines.map(machine => <Permission key={machine.id} mailbox={box.id} machine={machine.id} account={account} disabled={disabled}
      permission={data.directory.access.find(item => item.mailboxId === box.id && item.machineId === machine.id)}
      label={machine.id === data.thisMachineId ? 'This machine' : `${machine.kind === 'hosted' ? 'Cloud' : 'Local'} machine · ${machine.id.slice(-8)}`} />)}
    <Button label="Check delivery activity" disabled={account.disabled || !mail.fresh}
      onPress={() => {void account.act({action: 'mail-activity', id: box.id})}} />
    {data.activity?.mailboxId === box.id && <View style={{gap: 8}}>
      <Text style={{color: color.secondary}}>Recent received letters and outgoing submissions. Provider acceptance is not delivery. Feedback does not prove that a person read a letter.</Text>
      {!data.activity.incoming.length && !data.activity.outgoing.length && <Text style={{color: color.secondary}}>No recent activity observed.</Text>}
      {data.activity.incoming.map(item => <Text key={item.eventId} style={{color: item.phase === 'refused' ? color.danger : color.ink}}>
        Incoming · {item.phase === 'ready' ? 'Available to authorized machines' : item.phase === 'refused' ? 'Content retrieval failed' : 'Waiting for content'} · {item.receivedAt}
        {item.failure ? ` · ${item.failure}` : ''}
      </Text>)}
      {data.activity.outgoing.map(item => <View key={item.operationId} style={{gap: 4}}>
        <Text style={{color: color.ink}}>Outgoing · {item.submission === 'accepted' ? 'Accepted by provider' : item.submission === 'unknown' ? 'Submission outcome unknown' : 'Not dispatched'} · {item.createdAt}</Text>
        {!item.feedback.length && <Text style={{color: color.secondary}}>Delivery unconfirmed. Do not resend to resolve an unknown outcome.</Text>}
        {item.feedback.map(event => <Text key={event.eventId} style={{color: ['email.bounced','email.failed','email.complained','email.suppressed'].includes(event.eventType) ? color.danger : color.secondary}}>
          {event.eventType.replace('email.', '').replaceAll('_', ' ')} · {event.recipients.join(', ')} · observed {event.observedAt}
        </Text>)}
      </View>)}
      <Text style={{color: color.secondary}}>Up to 50 incoming letters, 10 outgoing submissions and 8 recent feedback events per submission.</Text>
    </View>}
  </View>
}

/** Account observations and local drafts; the machine owns admission and retained requests. */
export function AccountMail({account, identity}: {account: AccountController; identity(): string}) {
  const {color} = useTheme(), [open, setOpen] = useState(false), mail = account.value?.mail
  const pending = mail?.pending, data = mail?.data
  const disabled = account.disabled || !mail?.fresh || !!pending
  return <View style={{gap: 12}}>
    <Text accessibilityRole="header" style={{color: color.ink, fontSize: 20, fontWeight: '600'}}>Email</Text>
    <Text style={{color: color.secondary}}>Addresses belong to your account and can be shared with your machines.</Text>
    <Button label={open ? 'Hide email settings' : 'Manage email'} disabled={account.disabled} onPress={() => {
      setOpen(!open); if (!open) void account.act({action: 'mail-refresh'})
    }} />
    <View style={{gap: 12, display: open ? 'flex' : 'none'}}>
      <Text style={{color: color.secondary}}>{data?.directory.delivery === 'connected'
        ? 'Receiving is connected. Sending also requires an available mail allowance. Install Berry Account Mail, save this machine’s access, then reopen the machine to apply it. Agents use their own machine permissions.'
        : 'Delivery not connected. Reserved addresses cannot send or receive messages yet.'}</Text>
      {!!mail?.message && <Text accessibilityLiveRegion="polite" accessibilityRole={account.value?.feedback === 'error' ? 'alert' : 'text'}
        style={{color: account.value?.feedback === 'error' ? color.danger : color.ink}}>{mail.message}</Text>}
      {!!pending && <View style={{gap: 10, padding: 12, backgroundColor: color.fill, borderRadius: 10}}>
        <Text accessibilityRole="alert" style={{color: color.ink}}>A saved email change has not been confirmed.</Text>
        <Text style={{color: color.secondary}}>{pending.input.action === 'mail-rename' ? `Requested address name: ${String(pending.input.handle)}`
          : pending.input.action === 'mail-access' ? `Requested machine access: ${String(pending.input.mode)}`
          : pending.input.action === 'mail-default' ? 'Reserve the default address.' : 'Add another address.'}</Text>
        <Text style={{color: color.secondary}}>Refresh to inspect the current settings, or resume the same request. Dismissing this request does not undo a change already accepted by Cloud.</Text>
        <Button label="Resume saved email change" disabled={account.disabled} onPress={() => {void account.act({action: 'mail-resume', requestId: pending.requestId})}} />
        <Button label="Dismiss saved email request" disabled={account.disabled} onPress={() => {void account.act({action: 'mail-dismiss', requestId: pending.requestId})}} />
      </View>}
      {!!data && !mail?.fresh && <Text style={{color: color.secondary}}>Showing the last received settings. Refresh before making another change.</Text>}
      {data?.directory.mailboxes.map(box => <MailboxCard key={box.id} box={box} account={account} />)}
      {data && !data.directory.mailboxes.length && <Text style={{color: color.secondary}}>No reserved addresses yet.</Text>}
      {data && !data.directory.domain && <Text style={{color: color.secondary}}>New addresses are not available from this account service yet.</Text>}
      {!!data?.directory.domain && !data.directory.mailboxes.some(box => box.isDefault) && <Button label="Reserve default address" disabled={disabled}
        onPress={() => {void account.act({action: 'mail-default'})}} />}
      {!!data?.directory.domain && data.directory.mailboxes.length > 0 && data.directory.mailboxes.length < 16 && <Button label="Add another address" disabled={disabled}
        onPress={() => {void account.act({action: 'mail-create', id: identity()})}} />}
      <Button label="Refresh email" disabled={account.disabled} onPress={() => {void account.act({action: 'mail-refresh'})}} />
    </View>
  </View>
}
