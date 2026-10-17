import {Notice} from '../ui/notice.tsx'
import {useState} from 'react'
import {View} from 'react-native'
import {Text} from '../ui/text.tsx'
import type {AccountController} from '../account.ts'
import {useStyle} from '../ui/style.tsx'
import {Button} from '../ui/button.tsx'

export function AccountMachines({account, identity, openHosted}: {account: AccountController; identity(): string; openHosted?(id: string): Promise<void>}) {
  const {color, scaled, font, radius} = useStyle(), {value, act, disabled} = account
  const [open, setOpen] = useState(false), hosting = value?.hosting, data = hosting?.data
  const [opening, setOpening] = useState(false), [error, setError] = useState('')
  const selected = data?.selected, observed = selected?.hosting.observed
  return <View style={{gap: scaled(12)}}>
    <Text accessibilityRole="header" style={{color: color.ink, fontSize: scaled(20), fontWeight: font.weight.semibold}}>Machines</Text>
    <Button label={open ? 'Hide machines' : 'Manage machines'} disabled={disabled} onPress={() => {
      setOpen(!open); if (!open) void act({action: 'machines-refresh'})
    }} />
    <View style={{gap: scaled(12), display: open ? 'flex' : 'none'}}>
    <Button label="Refresh machines" disabled={disabled} onPress={() => {void act({action: 'machines-refresh'})}} />
    {!!hosting?.message && <Text accessibilityLiveRegion="polite" style={{color: color.secondary}}>{hosting.message}</Text>}
    {data && !hosting?.fresh && <Text style={{color: color.secondary}}>These are the last received machine details. Refresh before making a new change.</Text>}
    {data?.machines.map(machine => <View key={machine.id} style={{gap: scaled(6), padding: scaled(12), borderWidth: 1, borderColor: color.border, borderRadius: radius(10)}}>
      <Text selectable style={{color: color.ink}}>{machine.kind === 'hosted' ? 'Hosted machine' : 'Local machine'} · {machine.region}</Text>
      <Text selectable style={{color: color.secondary}}>{machine.id}</Text>
      {machine.kind === 'hosted' && <Button label="View machine status" disabled={disabled} onPress={() => {void act({action: 'machines-refresh', id: machine.id})}} />}
    </View>)}
    {data?.next && <Button label="Next machines" disabled={disabled} onPress={() => {void act({action: 'machines-refresh', after: data.next!})}} />}
    {selected && <View style={{gap: scaled(8), padding: scaled(12), backgroundColor: color.fill, borderRadius: radius(10)}}>
      <Text selectable style={{color: color.ink}}>Hosted machine {selected.id}</Text>
      <Text style={{color: color.secondary}}>Requested: {selected.desired}. Last observed process: {observed?.phase ?? 'no active allocation'}.</Text>
      {!!selected.refusal && <Text style={{color: color.secondary}}>Waiting: {selected.refusal.replaceAll('_', ' ')}</Text>}
      <Text style={{color: color.secondary}}>Stopping retains your disk and waits for the process to finish stopping.</Text>
      {openHosted && <Button label={opening ? 'Opening machine…' : 'Open machine'} primary
        disabled={disabled || opening || !hosting?.fresh || selected.desired !== 'running' || observed?.phase !== 'running'} onPress={() => {
          setOpening(true); setError('')
          void openHosted(selected.id).catch(() => setError('The machine could not be opened. Refresh its status and account access before trying again.')).finally(() => setOpening(false))
        }} />}
      {!!error && <Notice>{error}</Notice>}
      <Button label={selected.desired === 'running' ? 'Stop machine' : 'Start machine'} disabled={disabled || !hosting?.fresh || !!hosting.pending}
        onPress={() => {void act({action: 'machines-desire', id: selected.id, expectedRevision: selected.revision, desired: selected.desired === 'running' ? 'stopped' : 'running'})}} />
    </View>}
    {data?.profile ? <>
      <Text style={{color: color.secondary}}>New hosted machine: {data.profile.region} · {data.profile.resources.memoryMiB} MiB memory · {data.profile.storageMiB} MiB storage.</Text>
      <Text style={{color: color.secondary}}>Open the machine once it is running. Its first account sign-in is separate from this device.</Text>
      <Button label="Create hosted machine" disabled={disabled || !hosting?.fresh || !!hosting.pending}
        onPress={() => {void act({action: 'machines-create', id: identity(), profileRevision: data.profile!.revision})}} />
    </> : data && <Text style={{color: color.secondary}}>New hosted machines are not currently available on this Cloud server.</Text>}
    {hosting?.pending && <View style={{gap: scaled(8)}}>
      <Text style={{color: color.secondary}}>A machine request is saved. Resume it to check the same request. Forgetting it does not cancel or stop any machine.</Text>
      <Button label="Resume saved machine request" disabled={disabled} onPress={() => {void act({action: 'machines-resume'})}} />
      <Button label="Forget saved machine request" disabled={disabled} onPress={() => {void act({action: 'machines-dismiss', requestId: hosting.pending!.requestId})}} />
    </View>}
    </View>
  </View>
}
