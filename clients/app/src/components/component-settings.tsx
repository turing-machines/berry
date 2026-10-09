import {useState, type ReactNode} from 'react'
import {ActivityIndicator, Pressable, ScrollView, Text, TextInput, View} from 'react-native'
import {Ionicons} from '@expo/vector-icons'
import type {Api} from '../../../shared/api.ts'
import type {ComponentPackage, ComponentRecord, ComponentRequest, ComponentSnapshot, ComponentReview} from '../../../../machine/components.ts'
import {componentCapabilities} from '../../../../machine/component-capabilities.ts'
import type {InstalledComponentView} from '../../../../machine/ui/components.ts'
import type {Json} from '../../../../machine/memory/value.ts'
import {useResource} from '../resource.ts'
import {readComponents, readSecrets, readMachineLimits, type MachineLimitsView} from '../../../../server/observations.ts'
import {immutable} from '../../../../server/protocol.ts'
import {useTheme} from '../theme.tsx'
import {Button, type IconName} from './button.tsx'
import {BrowserPane} from './browser.tsx'
import {RetrievalPane} from './retrieval.tsx'
import {AuthorizationPane} from './authorization.tsx'
import type {Environment} from '../platform/contracts.ts'
import {ComponentCredentialField} from './secret-settings.tsx'
import {credentialName} from '../../../../machine/secret-names.ts'
import {ConfigurationForm} from './configuration-form.tsx'

export function ComponentSettings({api, apply, onNavigate, initialComponent}: {api: Api; apply?(): Promise<void>; onNavigate(): void; initialComponent?: string | undefined}) {
  const {color} = useTheme(), snapshot = useResource(api, 'components', true, readComponents)
  const configuration = useResource(api, 'configuration', true, readMachineLimits)
  const [limitsReceipt, setLimitsReceipt] = useState<{api: Api; value: MachineLimitsView}>()
  const receipt = limitsReceipt?.api === api ? limitsReceipt.value : undefined
  const limits = receipt && (!configuration.value || receipt.version > configuration.value.version) ? receipt : configuration.value
  const [page, setPage] = useState<'installed' | 'add' | 'access' | 'limits'>('installed'), [selected, setSelected] = useState<string | undefined>(initialComponent)
  const [search, setSearch] = useState(''), [filter, setFilter] = useState<'All' | 'Needs attention' | 'Disabled'>('All')
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  // Keep acknowledged selections across navigation until subscription versions
  // catch up. The server's versioned receipts remain the source of these values.
  const [receipts, setReceipts] = useState<ReadonlyMap<string, ComponentRecord>>(new Map())
  const acknowledge = (record: ComponentRecord) => setReceipts(previous => new Map(previous).set(record.id, record))
  const data = snapshot.value, selections = new Map((data?.selections ?? []).map(record => [record.id, record]))
  for (const receipt of receipts.values()) if ((selections.get(receipt.id)?.version ?? -1) < receipt.version) selections.set(receipt.id, receipt)
  const records = [...selections.values()], installed = records.filter(record => record.selection)
  const observation = (record: ComponentRecord) => data?.activation.bindings.find(item => item.id === record.id)
  const pending = records.some(record => observation(record) ? observation(record)!.appliedVersion !== record.version : !!record.selection)
    || !!data && data.permissions.selected.version !== data.permissions.applied.version
    || limits?.reopenRequired === true
  const activationFailed = installed.some(record => record.selection!.enabled && ['failed', 'unavailable'].includes(observation(record)?.status ?? ''))
  const filtered = installed.filter(record => {
    const pkg = record.selection!.package, status = componentStatus(record, observation(record))
    return (filter === 'All' || (filter === 'Disabled' ? !record.selection!.enabled : status.tone === 'danger'))
      && [record.id, pkg.presentation?.name, pkg.presentation?.description, pkg.presentation?.family, pkg.presentation?.publisher]
        .some(value => value?.toLowerCase().includes(search.trim().toLowerCase()))
  }).sort((a, b) => (a.selection!.package.presentation?.name ?? a.id).localeCompare(b.selection!.package.presentation?.name ?? b.id))
  const record = records.find(item => item.id === selected)
  const navigate = (page: 'installed' | 'add' | 'access' | 'limits', id?: string) => {setSelected(id); setPage(page); onNavigate()}
  const back = () => navigate('installed')
  return <View style={{gap: 20}}>
    {pending && <View testID="component-changes-pending" style={{padding: 16, borderRadius: 14, backgroundColor: color.accentSoft, gap: 8}}>
      <Text style={{color: color.ink, fontWeight: '600'}}>Changes ready to apply</Text>
      <Text style={{color: color.secondary, lineHeight: 20}}>{apply
        ? 'Apply saved changes to restart this machine. Active connections will be interrupted; your history and saved work are kept.'
        : 'Saved changes will take effect when this machine is reopened. Your history and saved work are kept.'}</Text>
      {apply && <View style={{alignItems: 'flex-start'}}><Button label="Apply component changes" icon="refresh-outline" primary disabled={busy || !snapshot.connected} onPress={() => {
        setBusy(true); setError(''); void apply().catch(error => setError(error instanceof Error ? error.message : 'Reopening could not be confirmed')).finally(() => setBusy(false))
      }} /></View>}
    </View>}
    {!pending && activationFailed && <View testID="component-activation-retry" style={{padding: 16, borderRadius: 14, backgroundColor: color.notice, gap: 8}}>
      <Text style={{color: color.ink, fontWeight: '600'}}>Some connections could not start</Text>
      <Text style={{color: color.secondary, lineHeight: 20}}>Check the affected components below. Once their account or service is available, reopen this machine to try starting them again. Active connections will be interrupted; your history and saved work are kept.</Text>
      {apply && <View style={{alignItems: 'flex-start'}}><Button label="Retry component activation" icon="refresh-outline" disabled={busy || !snapshot.connected} onPress={() => {
        setBusy(true); setError(''); void apply().catch(error => setError(error instanceof Error ? error.message : 'Reopening could not be confirmed')).finally(() => setBusy(false))
      }} /></View>}
    </View>}
    {!snapshot.connected && <View style={{flexDirection: 'row', alignItems: 'center', gap: 10}}>
      <ActivityIndicator size="small" color={color.muted} /><Text style={{color: color.secondary}}>{data ? 'Reconnecting… Showing the last saved status.' : 'Loading components…'}</Text>
    </View>}
    {!!error && <Text accessibilityRole="alert" style={{color: color.danger}}>{error}</Text>}
    {selected && record && data ? <ComponentSetting key={record.id} api={api} record={record} packages={data.packages}
      connected={snapshot.connected} observation={observation(record)} close={back} acknowledge={acknowledge} />
      : page !== 'installed' ? <>
        <View style={{alignItems: 'flex-start'}}><Button label="Back to components" icon="arrow-back-outline" onPress={back} /></View>
        {page === 'add' && data && <ComponentCatalog api={api} snapshot={{...data, selections: records}} connected={snapshot.connected} onNavigate={onNavigate} acknowledge={acknowledge} installed={id => navigate('installed', id)} />}
        {page === 'access' && data && <ComponentPermissions api={api} snapshot={data} connected={snapshot.connected} />}
        {page === 'limits' && <MachineLimits api={api} limits={limits ?? null} connected={configuration.connected} error={configuration.error} acknowledge={value => setLimitsReceipt({api, value})} />}
      </> : <>
        <View style={{flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 14}}>
          <View style={{gap: 6, flex: 1, minWidth: 200}}>
            <Text accessibilityRole="header" style={{color: color.ink, fontSize: 24, fontWeight: '600'}}>Components</Text>
            <Text style={{color: color.secondary, lineHeight: 21}}>The tools and connections that power your agents.</Text>
          </View>
          <Button label="Add component" icon="add-outline" primary disabled={!data} onPress={() => navigate('add')} />
        </View>
        {!!installed.length && <>
          <View style={{flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, borderRadius: 12, backgroundColor: color.surface, borderWidth: 1, borderColor: color.border}}>
            <Ionicons name="search-outline" size={19} color={color.muted} />
            <TextInput accessibilityLabel="Search installed components" placeholder="Search components" placeholderTextColor={color.muted} value={search} onChangeText={setSearch}
              style={{flex: 1, minWidth: 0, color: color.ink, paddingVertical: 12, fontSize: 14}} />
            {!!search && <Button label="Clear component search" compact icon="close-outline" onPress={() => setSearch('')} />}
          </View>
          <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 4}}>{(['All', 'Needs attention', 'Disabled'] as const).map(value =>
            <Button key={value} label={value} selected={filter === value} onPress={() => setFilter(value)} />)}</View>
          <Text style={{color: color.secondary, fontSize: 12, fontWeight: '600'}}>{filtered.length} of {installed.length} installed</Text>
        </>}
        <View testID="installed-components" style={{gap: 10}}>
          {filtered.map(record => <ComponentRow key={record.id} pkg={record.selection!.package} subtitle={record.id} status={componentStatus(record, observation(record))}
            label={`Configure ${record.id}`} onPress={() => navigate('installed', record.id)} />)}
          {data && !filtered.length && <View style={{alignItems: 'center', padding: 32, gap: 12, borderRadius: 16, backgroundColor: color.surface}}>
            <Ionicons name={installed.length ? 'search-outline' : 'cube-outline'} size={32} color={color.muted} />
            <Text style={{color: color.ink, fontWeight: '600'}}>{installed.length ? 'No matching components' : 'Make room for new capabilities'}</Text>
            <Text style={{color: color.secondary, textAlign: 'center', lineHeight: 21}}>{installed.length ? 'Try another name or show all components.' : 'Add a component to connect tools and services to Berry.'}</Text>
            {!!installed.length && <Button label="Show all components" onPress={() => {setSearch(''); setFilter('All')}} />}
          </View>}
        </View>
        <View style={{gap: 10, paddingTop: 12, borderTopColor: color.border, borderTopWidth: 1}}>
          <Text style={{color: color.secondary, fontSize: 12, fontWeight: '600'}}>MANAGE</Text>
          <NavigationRow title="Agent access" description="Choose which tools agents can use." icon="shield-checkmark-outline" onPress={() => navigate('access')} />
          <NavigationRow title="Execution limits" description="Review the work and time allowed for each task." icon="options-outline" onPress={() => navigate('limits')} />
        </View>
      </>}
  </View>
}

function MachineLimits({api, limits, connected, error: observationError, acknowledge}: {api: Api; limits: MachineLimitsView | null; connected: boolean; error: string; acknowledge(value: MachineLimitsView): void}) {
  const {color} = useTheme(), [review, setDraft] = useState<{api: Api; version: number; value: Json}>(), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const draft = review?.api === api ? review : undefined
  if (!limits) return <Text style={{color: color.secondary}}>{observationError || (connected ? 'This host does not expose editable execution limits.' : 'Loading execution limits…')}</Text>
  return <Section title="Execution limits" description="These limits bound each new task. Increasing them permits more work and can increase resource use and model costs. Saved changes take effect after reopening this machine; existing tasks keep their original limits.">
    <Text style={{color: color.secondary}}>Currently applied: {limits.applied.calls} calls · {limits.applied.steps} steps · {limits.applied.concurrency} concurrent calls · {limits.applied.timeout} ms</Text>
    <ConfigurationForm label="Execution limits" disabled={busy || !connected} value={draft?.value ?? limits.selected} onChange={value => setDraft({api, version: draft?.version ?? limits.version, value})}
      schema={{type: 'object', additionalProperties: false, required: ['calls', 'steps', 'concurrency', 'timeout'], properties: {
        calls: {type: 'integer', minimum: 0, description: 'Maximum calls admitted by one task.'},
        steps: {type: 'integer', minimum: 1, description: 'Maximum execution steps in one task.'},
        concurrency: {type: 'integer', minimum: 1, description: 'Maximum simultaneous calls. Live audio needs capacity for capture, the model session and its control commands.'},
        timeout: {type: 'integer', minimum: 1, description: 'Task duration in milliseconds.'},
      }}} />
    {draft && draft.version !== limits.version && <Text accessibilityRole="alert" style={{color: color.danger}}>The saved configuration changed. Discard this draft and review the current values.</Text>}
    <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 8}}>
      <Button label="Save execution limits" primary disabled={busy || !connected || !draft || draft.version !== limits.version} onPress={() => {
        if (!draft) return
        setBusy(true); setError('')
        void api.resource('configuration', AbortSignal.timeout(30000), {action: 'limits', version: draft.version, limits: draft.value}).then(value => {
          const saved = readMachineLimits(value)
          if (!saved) throw new Error('Saved limits could not be confirmed. Review the current configuration before trying again.')
          acknowledge(saved); setDraft(undefined)
        }).catch(error => setError(error instanceof Error ? error.message : 'Saved limits are unconfirmed. Review the current configuration before trying again.')).finally(() => setBusy(false))
      }} />
      {draft && <Button label="Discard limit changes" disabled={busy} onPress={() => {setDraft(undefined); setError('')}} />}
    </View>
    {!!error && <Text accessibilityRole="alert" style={{color: color.danger}}>{error}</Text>}
  </Section>
}

type Status = {label: string; tone: 'neutral' | 'accent' | 'danger'; icon: IconName}
type Observation = ComponentSnapshot['activation']['bindings'][number]
function componentStatus(record: ComponentRecord, observation?: Observation): Status {
  if (observation ? observation.appliedVersion !== record.version : !!record.selection) return {label: 'Changes pending', tone: 'accent', icon: 'time-outline'}
  if (!record.selection) return {label: 'Removed', tone: 'neutral', icon: 'remove-circle-outline'}
  if (!record.selection.enabled) return {label: 'Disabled', tone: 'neutral', icon: 'pause-circle-outline'}
  if (observation?.status === 'failed' || observation?.status === 'unavailable') return {label: 'Needs attention', tone: 'danger', icon: 'alert-circle-outline'}
  if (observation?.status === 'ready') return {label: 'Enabled', tone: 'accent', icon: 'checkmark-circle-outline'}
  return {label: 'Starting', tone: 'neutral', icon: 'time-outline'}
}

function StatusBadge({status}: {status: Status}) {
  const {color} = useTheme(), ink = status.tone === 'danger' ? color.noticeInk : status.tone === 'accent' ? color.accent : color.secondary
  return <View style={{flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start', paddingHorizontal: 9, paddingVertical: 5, borderRadius: 20,
    backgroundColor: status.tone === 'danger' ? color.notice : status.tone === 'accent' ? color.accentSoft : color.fill}}>
    <Ionicons name={status.icon} size={14} color={ink} /><Text style={{color: ink, fontSize: 12, fontWeight: '500'}}>{status.label}</Text>
  </View>
}

function ComponentIcon({family}: {family?: string | undefined}) {
  const {color} = useTheme()
  const icons: Record<string, IconName> = {computer: 'desktop-outline', browser: 'globe-outline', mail: 'mail-outline', search: 'search-outline', web: 'earth-outline',
    'model-provider': 'sparkles-outline', 'model-service': 'hardware-chip-outline', sandbox: 'shield-outline', container: 'layers-outline', integration: 'extension-puzzle-outline', audio: 'mic-outline'}
  return <View style={{width: 44, height: 44, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: color.accentSoft}}>
    <Ionicons name={icons[family ?? ''] ?? 'cube-outline'} color={color.accent} size={23} />
  </View>
}

function ComponentRow({pkg, subtitle, label, status, onPress}: {pkg: ComponentPackage; subtitle: string; label: string; status?: Status; onPress(): void}) {
  const {color} = useTheme()
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
    style={({pressed, hovered}: {pressed: boolean; hovered?: boolean}) => ({padding: 18, gap: 14, flexDirection: 'row', alignItems: 'flex-start', borderWidth: 1,
      borderColor: hovered ? color.accent : color.border, borderRadius: 16, backgroundColor: pressed || hovered ? color.panel : color.surface})}>
    <ComponentIcon family={pkg.presentation?.family} />
    <View style={{flex: 1, minWidth: 0, gap: 7}}>
      <View style={{flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, justifyContent: 'space-between'}}>
        <Text style={{color: color.ink, fontSize: 15, fontWeight: '600', flexShrink: 1}}>{pkg.presentation?.name ?? pkg.id}</Text>
        {status && <StatusBadge status={status} />}
      </View>
      {!!pkg.presentation?.description && <Text numberOfLines={2} style={{color: color.secondary, fontSize: 13, lineHeight: 20}}>{pkg.presentation.description}</Text>}
      <Text numberOfLines={1} style={{color: color.muted, fontSize: 12}}>{pkg.presentation?.publisher ?? pkg.id} · {subtitle}</Text>
    </View>
    <Ionicons name="chevron-forward" color={color.muted} size={17} style={{marginTop: 13}} />
  </Pressable>
}

function NavigationRow({title, description, icon, onPress}: {title: string; description: string; icon: IconName; onPress(): void}) {
  const {color} = useTheme()
  return <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={onPress}
    style={({pressed}) => ({flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 12, backgroundColor: pressed ? color.fill : color.surface})}>
    <Ionicons name={icon} color={color.secondary} size={21} />
    <View style={{flex: 1, gap: 4}}><Text style={{color: color.ink, fontWeight: '500'}}>{title}</Text><Text style={{color: color.secondary, fontSize: 12}}>{description}</Text></View>
    <Ionicons name="chevron-forward" color={color.muted} size={16} />
  </Pressable>
}

function Section({title, description, children, collapsible = false}: {title: string; description?: string; children: ReactNode; collapsible?: boolean}) {
  const {color} = useTheme(), [open, setOpen] = useState(false)
  return <View style={{padding: 20, gap: 16, borderRadius: 16, borderWidth: 1, borderColor: color.border, backgroundColor: color.surface}}>
    {collapsible ? <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{expanded: open}} onPress={() => setOpen(!open)}
      style={{flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', minHeight: 30, gap: 12}}>
      <Text style={{color: color.ink, fontSize: 15, fontWeight: '600'}}>{title}</Text><Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color={color.muted} />
    </Pressable> : <Text style={{color: color.ink, fontSize: 15, fontWeight: '600'}}>{title}</Text>}
    {(!collapsible || open) && <>{description && <Text style={{color: color.secondary, lineHeight: 21}}>{description}</Text>}{children}</>}
  </View>
}

function ComponentCatalog({api, snapshot, connected, installed, onNavigate, acknowledge}: {api: Api; snapshot: ComponentSnapshot; connected: boolean; installed(id: string): void; onNavigate(): void; acknowledge(record: ComponentRecord): void}) {
  const {color} = useTheme(), [selected, setSelected] = useState<ComponentPackage>()
  const [source, setSource] = useState(''), [integrity, setIntegrity] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const available = snapshot.packages.filter(pkg => pkg.release || !snapshot.selections.some(record => record.id === pkg.id && record.selection))
  const open = (pkg?: ComponentPackage) => {setSelected(pkg); onNavigate()}
  return <View style={{gap: 18}}>
    <Text accessibilityRole="header" style={{color: color.ink, fontSize: 24, fontWeight: '600'}}>Add a component</Text>
    <Text style={{color: color.secondary, lineHeight: 21}}>Choose an available component, or import a package from its publisher.</Text>
    {selected ? <>
      <Button label="Back to available components" icon="arrow-back-outline" onPress={() => open()} />
      <PackageInstaller key={`${selected.id}/${selected.revision}`} api={api} pkg={selected} records={snapshot.selections} connected={connected} installed={installed} acknowledge={acknowledge} />
    </> : <>
      {available.map(pkg => <ComponentRow key={`${pkg.id}/${pkg.revision}`} pkg={pkg} subtitle={pkg.presentation?.version ?? pkg.revision}
        label={`Set up ${pkg.id} ${pkg.revision}`} onPress={() => open(pkg)} />)}
      {!available.length && <Text style={{color: color.secondary}}>All included components are installed. You can import another package below.</Text>}
      <Section title="Import a package" description="Use the package file or HTTPS link and the SHA-256 checksum supplied by its publisher. Importing makes it available to install.">
        <Text style={{color: color.ink}}>Package location</Text>
        <TextInput accessibilityLabel="Component package source" placeholder="File path or HTTPS address" placeholderTextColor={color.muted} value={source} onChangeText={setSource} editable={!busy && connected}
          style={{color: color.ink, borderColor: color.border, backgroundColor: color.panel, borderWidth: 1, borderRadius: 10, padding: 12}} />
        <Text style={{color: color.ink}}>Publisher checksum</Text>
        <TextInput accessibilityLabel="Component package integrity" placeholder="sha256:…" placeholderTextColor={color.muted} value={integrity} onChangeText={setIntegrity} editable={!busy && connected}
          style={{color: color.ink, borderColor: color.border, backgroundColor: color.panel, borderWidth: 1, borderRadius: 10, padding: 12}} />
        <View style={{alignItems: 'flex-start'}}><Button label={busy ? 'Importing package…' : 'Import package'} icon="download-outline" primary disabled={busy || !connected || !source.trim() || !integrity.trim()} onPress={() => {
          setBusy(true); setError('')
          void api.resource('components', AbortSignal.timeout(60000), {action: 'acquire', source: source.trim(), integrity: integrity.trim()})
            .then(result => {open((result as unknown as {package: ComponentPackage}).package); setSource(''); setIntegrity('')})
            .catch(error => setError(error instanceof Error ? error.message : 'Package import is unconfirmed. Check the available components before trying again.'))
            .finally(() => setBusy(false))
        }} /></View>
        {!!error && <Text accessibilityRole="alert" style={{color: color.danger}}>{error}</Text>}
      </Section>
    </>}
  </View>
}

function PackageInstaller({api, pkg, records, connected, installed, acknowledge}: {api: Api; pkg: ComponentPackage; records: readonly ComponentRecord[]; connected: boolean; installed(id: string): void; acknowledge(record: ComponentRecord): void}) {
  const {color} = useTheme(), [id, setId] = useState(pkg.release ? pkg.id.split('/').at(-1)! : pkg.id)
  const existing = records.find(record => record.id === id)
  return <View style={{gap: 10}}>
    {!!pkg.release && <><Text style={{color: color.ink}}>Instance name</Text>
    <Text style={{color: color.secondary}}>A unique name for this installation. Each instance has its own settings.</Text>
    <TextInput accessibilityLabel={`${pkg.id} instance name`} value={id} onChangeText={setId}
      style={{color: color.ink, borderColor: color.border, borderWidth: 1, borderRadius: 10, padding: 12}} /></>}
    {existing?.selection ? <Text style={{color: color.secondary}}>This name is already installed. Choose another name or open it from your installed components.</Text>
      : !!id && <ComponentSetting key={id} api={api} packages={[pkg]} candidate={pkg} connected={connected}
        record={existing ?? {id, version: 0, selection: null}} installed={() => installed(id)} acknowledge={acknowledge} />}
  </View>
}

function ComponentSetting({api, record, packages, candidate, connected, observation, close, installed, acknowledge}: {api: Api; record: ComponentRecord; packages: readonly ComponentPackage[]; candidate?: ComponentPackage; connected: boolean;
  observation?: Observation | undefined; close?(): void; installed?(): void; acknowledge(record: ComponentRecord): void}) {
  const {color} = useTheme()
  const [draft, setDraft] = useState<string>(), [editing, setEditing] = useState<ComponentRecord>(), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [saved, setSaved] = useState(false), [confirmRemove, setConfirmRemove] = useState(false), [confirmLeave, setConfirmLeave] = useState(false)
  const [review, setReview] = useState<{request: ComponentRequest | null; result: ComponentReview}>()
  const current = editing ?? record, pkg = current.selection?.package ?? candidate ?? packages.find(item => item.id === current.id)
  const [trusted, setTrusted] = useState<boolean>()
  const [revision, setRevision] = useState<string>(), [dependencies, setDependencies] = useState<Record<string, string>>()
  const selectedPackage = packages.find(item => item.id === pkg?.id && item.revision === (revision ?? pkg?.revision)) ?? pkg
  const secrets = useResource(api, 'secrets', !!selectedPackage?.credentials?.length, readSecrets)
  const devices = observation?.resources?.filter(resource => 'device' in resource) ?? []
  const exactTrust = trusted ?? (current.selection?.package.revision === selectedPackage?.revision && current.selection?.trusted === true)
  const dependencySelection = Object.fromEntries([...selectedPackage?.dependencies ?? [], ...selectedPackage?.optionalDependencies ?? []].map(role => [role, dependencies?.[role] ?? current.selection?.dependencies[role] ?? (selectedPackage?.dependencies.includes(role) ? role : '')]))
  const request = (configuration?: Json): ComponentRequest => ({package: selectedPackage!.id, revision: selectedPackage!.revision,
    enabled: current.selection?.enabled ?? true,
    dependencies: Object.fromEntries(Object.entries(dependencySelection).filter(([, id]) => id)),
    ...(selectedPackage?.execution ? {trusted: exactTrust} : {}),
    ...(configuration === undefined ? current.selection?.configuration === undefined ? {} : {configuration: current.selection.configuration} : {configuration})})
  const select = async (selection: ComponentRequest | null, confirmed?: ComponentReview) => {
    setBusy(true); setError('')
    try {
      const id = confirmed?.selection.id ?? current.id, version = confirmed?.selection.version ?? current.version
      const checked = confirmed ?? await api.resource('components', AbortSignal.timeout(30000), {id, version, selection, dryRun: true} as Json) as unknown as ComponentReview
      if (!confirmed && (checked.retainedPreparations || checked.affected.length > 1
        || selection?.enabled && checked.affected.some(item => !item.available))) {
        setReview({request: selection, result: checked}); return
      }
      const result = await api.resource('components', AbortSignal.timeout(30000), {id, version, selection, review: checked.review} as Json)
      acknowledge((result as unknown as {selection: ComponentRecord}).selection)
      setDraft(undefined); setEditing(undefined); setRevision(undefined); setDependencies(undefined); setTrusted(undefined)
      setSaved(true); setConfirmRemove(false); setReview(undefined)
      if (selection === null) close?.()
      else if (!record.selection) installed?.()
    } catch (error) {setError(error instanceof Error ? error.message : 'Selection acknowledgement is missing. Refresh before choosing again.')}
    finally {setBusy(false)}
  }
  const update = (value: string) => {setSaved(false); setEditing(current); setDraft(value)}
  const initial = current.selection?.configuration
  const configuration = draft === undefined ? initial : JSON.parse(draft) as Json
  const save = () => {void select(request(draft !== undefined && (selectedPackage?.configuration || selectedPackage?.release) ? configuration : undefined))}
  if (review) return <View testID={`component-${record.id}`} style={{gap: 18}}>
    <Text accessibilityRole="header" style={{color: color.ink, fontSize: 23, fontWeight: '600'}}>Review component change</Text>
    <Text style={{color: color.secondary, lineHeight: 21}}>Changing {selectedPackage?.presentation?.name ?? record.id} may affect the work below after the machine reopens. Existing results and history are retained. Compatibility with the new running implementation still needs to be checked.</Text>
    {review.result.applications.map(item => <Text key={item.id} style={{color: color.ink}}>{item.id}: {item.uncertain ? 'may depend on this component' : item.capabilities.join(', ')}</Text>)}
    {!!review.result.retainedPreparations && <Text style={{color: color.secondary}}>{review.result.retainedPreparations} retained preparation(s) may depend on these resources, including earlier installed versions.</Text>}
    {review.result.affected.filter(item => item.id !== record.id || !item.available).map(item =>
      <Text key={item.id} style={{color: item.available ? color.secondary : color.danger}}>{item.id}: {item.reason ?? 'dependent component will reopen with the new configuration'}</Text>)}
    <Text style={{color: color.secondary, lineHeight: 21}}>This check did not run the component or contact a provider. Saving changes the next startup configuration; it does not cancel current work or repeat previous actions.</Text>
    <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 8}}>
      <Button label="Confirm component change" primary disabled={busy || !connected} onPress={() => {void select(review.request, review.result)}} />
      <Button label="Back to component settings" disabled={busy} onPress={() => {setReview(undefined); setError('')}} />
    </View>
    {!!error && <Text accessibilityRole="alert" style={{color: color.danger}}>{error}</Text>}
  </View>
  return <View testID={`component-${record.id}`} style={{gap: 18}}>
    {close && <View style={{alignItems: 'flex-start'}}><Button label="Back to components" icon="arrow-back-outline" disabled={busy} onPress={() => editing ? setConfirmLeave(true) : close()} /></View>}
    {confirmLeave && <Section title="Discard unsaved changes?" description="Your saved settings will stay as they are.">
      <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 8}}><Button label="Keep editing" primary onPress={() => setConfirmLeave(false)} /><Button label="Discard changes" onPress={() => close?.()} /></View>
    </Section>}
    <View style={{flexDirection: 'row', alignItems: 'flex-start', gap: 14}}>
      <ComponentIcon family={selectedPackage?.presentation?.family} />
      <View style={{flex: 1, gap: 8}}>
        <Text accessibilityRole="header" style={{color: color.ink, fontSize: 23, fontWeight: '600'}}>{selectedPackage?.presentation?.name ?? record.id}</Text>
        {!!selectedPackage?.presentation && <Text style={{color: color.secondary, lineHeight: 21}}>{selectedPackage.presentation.description}</Text>}
        <StatusBadge status={record.selection || record.version ? componentStatus(record, observation) : {label: 'Available to install', tone: 'neutral', icon: 'add-circle-outline'}} />
      </View>
    </View>
    {!!observation?.reason && record.selection?.enabled && <View style={{padding: 16, gap: 6, borderRadius: 12, backgroundColor: color.notice}}>
      <Text style={{color: color.noticeInk, fontWeight: '600'}}>This component needs attention</Text>
      <Text selectable style={{color: color.noticeInk, lineHeight: 21}}>{observation.reason}</Text>
    </View>}
    {editing && editing.version !== record.version && <Text style={{color: color.danger}}>The saved selection changed while you were editing. Your draft is preserved; cancel and reload before saving.</Text>}
    {pkg && <>
      {(devices.length > 0 || observation?.refreshableResources) && <Section title="Supplied resources" description="Observations from this installed component. Availability can change; refreshing grants no access and starts no recording.">
        {devices.map(({id, device, interfaces}) => <View key={id} style={{gap: 4}}>
          <Text style={{color: color.ink, fontWeight: '600'}}>{device.observation.name}</Text>
          <Text style={{color: color.secondary}}>{device.environment.kind}: {device.environment.description}</Text>
          <Text style={{color: device.withdrawn || device.observation.presence !== 'present' ? color.noticeInk : color.secondary}}>
            Observed {device.observation.presence} · Permission: {device.observation.permission}{device.withdrawn ? ' · Access withdrawn' : ''}
          </Text>
          <Text style={{color: color.secondary}}>Observed at {new Date(device.observation.at).toLocaleString()}</Text>
          <Text selectable style={{color: color.secondary}}>{interfaces.map(contract => `${contract.name}@${contract.version}`).join(', ')}</Text>
          {device.observation.locator && <Text selectable style={{color: color.secondary}}>Endpoint: {device.observation.locator}</Text>}
          <Text style={{color: color.secondary}}>{device.observation.detail}</Text>
        </View>)}
        {!observation?.resources?.length && <Text style={{color: color.secondary}}>No resources are currently observed. Refresh to check this component.</Text>}
        {observation?.refreshableResources && <Button label="Refresh resources" disabled={busy || !connected} onPress={() => {
          setBusy(true); setError('')
          void api.resource('components', AbortSignal.timeout(15000), {action: 'refresh-resources', id: record.id})
            .catch(error => setError(error instanceof Error ? error.message : 'Resource refresh failed; earlier observations may be stale.'))
            .finally(() => setBusy(false))
        }} />}
      </Section>}
      <Section title="Settings" description="Changes take effect after you apply them or reopen the machine.">
        {selectedPackage?.defaults !== undefined && <Text style={{color: color.secondary}}>Unset settings inherit this package's defaults.</Text>}
        {(selectedPackage?.configuration || pkg.release) ? <ConfigurationForm key={selectedPackage!.revision} schema={selectedPackage?.configuration ?? {type: 'object'}} value={configuration} defaults={selectedPackage?.defaults}
          credential={(path, value, onChange) => {
            const field = selectedPackage?.credentials?.find(field => field.path.length === path.length && field.path.every((key, index) => key === '*' || key === path[index]))
            return field ? <ComponentCredentialField api={api} snapshot={secrets.value} connected={connected && secrets.connected} value={typeof value === 'string' ? value : ''}
              destination={field.destination.replaceAll('{id}', record.id)} suggestedName={credentialName(field.environment, record.id, selectedPackage!.id)} managed={field.managed} onChange={onChange} /> : undefined
          }}
          label={`${record.id} configuration`} disabled={busy || !connected} onChange={value => update(JSON.stringify(value))} />
          : <Text style={{color: color.secondary}}>This component uses its default settings. No configuration is needed.</Text>}
      </Section>
      {selectedPackage?.execution && <View style={{gap: 6}}>
        <Text style={{color: color.secondary}}>This release runs host code with the machine account's permissions. Its publisher label is not authentication. Enable only code you trust; updates require a new explicit choice.</Text>
        <Button label={`${exactTrust ? 'Trusted' : 'Not trusted'}: this exact host-code release`} disabled={busy || !connected}
          onPress={() => {setEditing(current); setTrusted(!exactTrust)}} />
      </View>}
      <Section title="Advanced" description="Connection dependencies and exact package versions." collapsible>
      <Text selectable style={{color: color.secondary, lineHeight: 22}}>Instance: {record.id}{'\n'}Package: {pkg.id}{'\n'}Revision: {selectedPackage!.revision}</Text>
      {!!selectedPackage?.presentation && <Text style={{color: color.secondary}}>{selectedPackage.presentation.publisher} · {selectedPackage.presentation.version} · {selectedPackage.presentation.family}</Text>}
      {observation && <Text selectable style={{color: color.secondary, lineHeight: 21}}>Binding: {observation.status}{'\n'}Saved version: {record.version} · Applied version: {observation.appliedVersion}{'\n'}An enabled binding does not verify the external service or model.</Text>}
      {!!observation?.resources?.length && <View style={{gap: 6}}>
        <Text style={{color: color.secondary}}>Supplied resources</Text>
        {observation.resources.map(resource => <Text key={resource.id} selectable style={{color: color.secondary, lineHeight: 21}}>
          {resource.id}{'\n'}{resource.interfaces.map(contract => `${contract.name}@${contract.version}`).join(', ')}{'\n'}Scope: {resource.identity}
        </Text>)}
      </View>}
      {observation?.resourceError && <Text style={{color: color.danger}}>Resource observation unavailable: {observation.resourceError}</Text>}
      {packages.filter(item => item.id === pkg.id && item.revision !== selectedPackage!.revision).map(item =>
        <Button key={item.revision} label={`Choose revision ${item.revision}`} disabled={busy || !connected} onPress={() => {setSaved(false); setEditing(current); setRevision(item.revision); setTrusted(undefined)}} />)}
      <Text selectable style={{color: color.secondary, lineHeight: 21}}>Capabilities: {selectedPackage && componentCapabilities(selectedPackage, record.id).join(', ') || 'No callable tools declared'}</Text>
      {Object.entries(dependencySelection).map(([role, id]) => <View key={role} style={{gap: 4}}>
        <Text style={{color: color.secondary}}>{selectedPackage?.dependencies.includes(role) ? 'Required' : 'Optional'}: {role}</Text>
        <TextInput accessibilityLabel={`${record.id} dependency ${role}`} value={id} editable={!busy && connected}
          onChangeText={value => {setSaved(false); setEditing(current); setDependencies({...dependencySelection, [role]: value})}}
          style={{color: color.ink, borderColor: color.border, borderWidth: 1, borderRadius: 10, padding: 12}} />
      </View>)}
      </Section>
      <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 8}}>
        {record.selection?.configuration !== undefined && selectedPackage?.defaults !== undefined && <Button label={`Use ${record.id} package defaults`} disabled={busy || !connected}
          onPress={() => {const {configuration: _configuration, ...selection} = request(); void select(selection)}} />}
        <Button label={record.selection ? revision && revision !== record.selection.package.revision ? 'Update component' : 'Save settings' : 'Install component'}
          accessibilityLabel={record.selection ? revision && revision !== record.selection.package.revision ? `Update ${record.id}` : `Save ${record.id} settings` : `Install ${record.id}`} primary icon="checkmark-outline"
          disabled={busy || !connected || !!record.selection && !editing || !!editing && editing.version !== record.version} onPress={save} />
        {editing && <Button label={`Cancel ${record.id} changes`} disabled={busy} onPress={() => {setDraft(undefined); setEditing(undefined); setRevision(undefined); setDependencies(undefined); setTrusted(undefined); setError(''); setSaved(false); setConfirmLeave(false)}} />}
      </View>
      {saved && !editing && <Text accessibilityLiveRegion="polite" style={{color: color.accent}}>Saved. Apply changes or reopen the machine to use these settings.</Text>}
      {record.selection && <Section title="Manage component" description="Disabling or removing a component keeps its saved data and history.">
        <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 8}}>
        <Button label={record.selection.enabled ? 'Disable' : 'Enable'} accessibilityLabel={`${record.selection.enabled ? 'Disable' : 'Enable'} ${record.id}`} icon={record.selection.enabled ? 'pause-outline' : 'play-outline'} disabled={busy || !connected || !!editing}
          onPress={() => {void select({package: record.selection!.package.id, revision: record.selection!.package.revision, dependencies: record.selection!.dependencies,
            ...(record.selection!.trusted === undefined ? {} : {trusted: record.selection!.trusted}),
            ...(record.selection!.configuration === undefined ? {} : {configuration: record.selection!.configuration}), enabled: !record.selection!.enabled})}} />
        <Button label="Remove component" accessibilityLabel={`Remove component ${record.id}`} icon="trash-outline" disabled={busy || !connected || !!editing} onPress={() => setConfirmRemove(true)} />
        </View>
        {confirmRemove && <View style={{gap: 10, padding: 14, borderRadius: 12, backgroundColor: color.notice}}>
          <Text style={{color: color.noticeInk, lineHeight: 21}}>Remove {pkg.presentation?.name ?? record.id}? Agents that need this component may be unavailable after you apply changes.</Text>
          <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 8}}><Button label="Confirm removal" disabled={busy || !connected} onPress={() => {void select(null)}} /><Button label="Keep component" disabled={busy} onPress={() => setConfirmRemove(false)} /></View>
        </View>}
      </Section>}
    </>}
    {!!error && <Text accessibilityRole="alert" style={{color: color.danger}}>{error}</Text>}
  </View>
}

function ComponentPermissions({api, snapshot, connected}: {api: Api; snapshot: ComponentSnapshot; connected: boolean}) {
  const {color} = useTheme(), selected = snapshot.permissions.selected
  const [draft, setDraft] = useState<{version: number; permissions: readonly string[]}>(), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const current = draft ?? selected
  const candidates = [...new Set([...selected.permissions, ...snapshot.selections.flatMap(record => record.selection
    ? componentCapabilities(record.selection.package, record.id) : []),
    ...snapshot.activation.bindings.flatMap(observation => [...observation.capabilities ?? [],
      ...observation.resources?.flatMap(resource => 'model' in resource ? [resource.model.connection] : []) ?? []])])].sort()
  return <View style={{gap: 18}}>
    <Text accessibilityRole="header" style={{color: color.ink, fontSize: 24, fontWeight: '600'}}>Agent access</Text>
    <Text style={{color: color.secondary, lineHeight: 21}}>Choose the tools available to newly prepared agents. Installing a component does not grant access. Apply changes to use these permissions; existing work keeps its original access.</Text>
    {selected.version !== snapshot.permissions.applied.version && <Text style={{color: color.secondary}}>Permission changes pending</Text>}
    <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 8}}>{candidates.map(id => <Button key={id}
      label={`${current.permissions.includes(id) ? 'Allowed' : 'Blocked'}: ${id}`} selected={current.permissions.includes(id)} disabled={busy || !connected}
      onPress={() => setDraft({version: current.version, permissions: current.permissions.includes(id)
        ? current.permissions.filter(item => item !== id) : [...current.permissions, id]})} />)}</View>
    {draft && <>
      {draft.version !== selected.version && <Text style={{color: color.danger}}>Permissions changed while you were editing. Cancel to reload; your draft has not been saved.</Text>}
      <Button label="Save agent access" disabled={busy || !connected || draft.version !== selected.version} onPress={() => {
        setBusy(true); setError('')
        void api.resource('components', AbortSignal.timeout(30000), {action: 'permissions', ...draft})
          .then(() => setDraft(undefined)).catch(error => setError(error instanceof Error ? error.message : 'Authorization acknowledgement is missing. Read the saved permissions before trying again.'))
          .finally(() => setBusy(false))
      }} />
      <Button label="Cancel access changes" disabled={busy} onPress={() => {setDraft(undefined); setError('')}} />
    </>}
    {!!error && <Text accessibilityRole="alert" style={{color: color.danger}}>{error}</Text>}
  </View>
}

export function ComponentViewPane({api, view, environment, close, resizing = false}: {api: Api; view: InstalledComponentView; environment: Environment; close(): void; resizing?: boolean}) {
  const {color} = useTheme(), observation = useResource(api, view.resource, view.available && view.profile === 'json', immutable)
  if (view.available && view.profile === 'browser') return <BrowserPane api={api} resource={view.resource} resizing={resizing} close={close} />
  if (view.available && view.profile === 'retrieval-v2') return <RetrievalPane api={api} view={view} environment={environment} close={close} />
  if (view.available && view.profile === 'oauth-connections-v1') return <AuthorizationPane api={api} view={view} close={close} />
  return <ScrollView style={{flex: 1}} contentContainerStyle={{padding: 24, gap: 12}}>
    <Text style={{color: color.ink, fontSize: 20}}>{view.title}</Text><Button label="Close component view" onPress={close} />
    <Text selectable style={{color: color.secondary}}>{view.available && view.profile === 'json'
      ? observation.value === undefined ? 'Waiting for an observation…' : JSON.stringify(observation.value, null, 2)
      : view.reason ?? 'This client does not support the component view.'}</Text>
  </ScrollView>
}
