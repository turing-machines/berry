import {PanelHeader} from '../ui/panel-header.tsx'
import {Notice} from '../ui/notice.tsx'
import {useEffect, useRef, useState} from 'react'
import {ScrollView, View} from 'react-native'
import {Text, TextInput} from '../ui/text.tsx'
import type {Api, Preparation, ExecutionStatus} from '../../../shared/api.ts'
import type {Environment} from '../platform/contracts.ts'
import type {InstalledComponentView} from '../../../../machine/ui/components.ts'
import type {Json} from '../../../../machine/memory/value.ts'
import type {Schema} from '../../../../machine/control/tool-definition.ts'
import {readComponents, readCorpus, type CorpusPage, type RetrievalResult} from '../../../../server/observations.ts'
import {immutable} from '../../../../server/protocol.ts'
import {useResource} from '../resource.ts'
import {useStyle} from '../ui/style.tsx'
import {Button} from '../ui/button.tsx'
import {Details} from '../ui/collection.tsx'
import {ConfigurationForm, initialConfiguration} from './configuration-form.tsx'
import {uiStorage} from '../platform/ui-storage'
import {isObject} from '../../../../utils/object.ts'

type Operation = {root: string; entry: string; requestId: string; input: Json; executionId?: string}
type Choice = {preparation: Preparation; entry: string; schema: Schema; title: string; description: string}

function SearchResults({result}: {result: RetrievalResult}) {
  const {color, scaled, radius} = useStyle()
  return <View style={{gap: scaled(10)}}>
    <Text style={{color: color.secondary}}>{result.hits.length} results · {result.omitted} omitted · corpus version {result.corpus.version}</Text>
    {result.mode === 'semantic' && <Text style={{color: color.secondary}}>Ranked candidates may not answer your question. Compare the original sources.</Text>}
    {result.hits.map(hit => <View key={hit.id} style={{padding: scaled(12), borderWidth: 1, borderColor: color.border, borderRadius: radius(10), gap: scaled(8)}}>
      <Text selectable style={{color: color.ink}}>{hit.text}</Text>
      <Text selectable style={{color: color.secondary}}>{hit.origin ?? hit.id}</Text>
      <Details><Text selectable style={{color: color.muted}}>Source: {hit.source}{'\n'}Declared revision: {hit.provenance?.revision ?? 'Not supplied'}</Text></Details>
    </View>)}
  </View>
}

function OperationResult({value}: {value: Json}) {
  const {color} = useStyle()
  if (isObject(value)) {
    if (['lexical', 'semantic'].includes(String(value.mode)) && isObject(value.corpus)
      && Number.isSafeInteger(value.corpus.version) && Number.isSafeInteger(value.omitted)
      && Array.isArray(value.hits) && value.hits.every(hit => isObject(hit)
        && typeof hit.id === 'string' && typeof hit.text === 'string' && typeof hit.source === 'string'
        && (hit.origin === undefined || typeof hit.origin === 'string')
        && (hit.provenance === undefined || isObject(hit.provenance)
          && typeof hit.provenance.revision === 'string')))
      return <SearchResults result={value as RetrievalResult} />
    if (Number.isSafeInteger(value.passages) && Number.isSafeInteger(value.indexed) && Number.isSafeInteger(value.missing))
      return <Text style={{color: color.secondary}}>Saved: {String(value.passages)} passages, {String(value.indexed)} indexed, {String(value.missing)} awaiting indexing.</Text>
  }
  return <Text selectable style={{color: color.secondary}}>{JSON.stringify(value, null, 2)}</Text>
}

// A component view projects its supplier's current corpus. Model work remains
// an explicit invocation of an independently prepared library through Control.
export function RetrievalPane({api, view, environment, close}: {
  api: Api; view: InstalledComponentView; environment: Environment; close(): void
}) {
  const {color, scaled, radius, font} = useStyle(), observed = useResource(api, view.resource, view.available, readCorpus)
  const components = useResource(api, 'components', view.available, readComponents)
  const [page, setPage] = useState<CorpusPage>(), [result, setResult] = useState<RetrievalResult>()
  const [query, setQuery] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [choices, setChoices] = useState<Choice[]>([]), [choice, setChoice] = useState<Choice>()
  const [input, setInput] = useState<Json>({}), [savedKey, setSavedKey] = useState<string>()
  const [operation, setOperation] = useState<Operation>(), [status, setStatus] = useState<ExecutionStatus>()
  const [loaded, setLoaded] = useState(false)
  const lifetime = useRef<AbortController | undefined>(undefined), working = useRef(false)
  const corpus = observed.value
  const models = components.value?.activation.bindings.flatMap(binding => binding.resources ?? [])
    .flatMap(resource => 'model' in resource && resource.model.operation === 'embedding' && !resource.unavailable
      ? [resource.model] : []) ?? []
  const style = {color: color.ink, backgroundColor: color.panel, borderColor: color.border, borderWidth: 1, borderRadius: radius(10), padding: scaled(12)}
  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    setLoaded(false); setOperation(undefined); setStatus(undefined)
    void (async () => {
      const info = await api.info(controller.signal)
      controller.signal.throwIfAborted()
      const key = JSON.stringify([info.machineId, info.generation, environment.presentation.viewId, 'retrieval', view.owner])
      const bytes = await uiStorage.change(key, saved => {controller.signal.throwIfAborted(); return saved ?? 'null'})
      controller.signal.throwIfAborted()
      if (bytes && bytes !== 'null') {
        const pending = JSON.parse(bytes) as Operation
        if (typeof pending.root !== 'string' || typeof pending.entry !== 'string' || typeof pending.requestId !== 'string'
          || !Object.hasOwn(pending, 'input')) throw new Error('The saved operation is unreadable; original data was retained')
        setOperation({root: pending.root, entry: pending.entry, requestId: pending.requestId, input: pending.input})
      }
      setSavedKey(key); setLoaded(true)
    })().catch(error => {if (!controller.signal.aborted) setError(String(error))})
    return () => {controller.abort(); if (lifetime.current === controller) lifetime.current = undefined}
  }, [api, view.owner, environment])
  useEffect(() => {
    if (!operation?.executionId) return
    const lifetime = new AbortController(), id = operation.executionId
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = async () => {
      try {
        const next = await api.status(id, lifetime.signal)
        if (lifetime.signal.aborted) return
        setStatus(next)
        if (next.outcome) return
      } catch (error) {if (!lifetime.signal.aborted) setError(String(error))}
      if (!lifetime.signal.aborted) timer = setTimeout(() => {void read()}, 1000)
    }
    void read()
    return () => {lifetime.abort(); clearTimeout(timer)}
  }, [api, operation?.executionId])
  const run = async (work: (signal: AbortSignal) => Promise<void>) => {
    const signal = lifetime.current?.signal
    if (working.current || !signal || signal.aborted) return
    working.current = true
    setBusy(true); setError('')
    try {await work(signal)} catch (error) {if (!signal.aborted) setError(error instanceof Error ? error.message : 'The operation could not be confirmed. Inspect current state before another change.')}
    finally {working.current = false; if (!signal.aborted) setBusy(false)}
  }
  const command = (input: Json, signal: AbortSignal) => api.resource(view.resource, AbortSignal.any([signal, AbortSignal.timeout(30000)]), input)
  const readPage = async (after: number, signal: AbortSignal) => {
    if (!corpus) return
    const next = await command({action: 'page', version: corpus.version, after}, signal) as CorpusPage
    signal.throwIfAborted(); setPage(next)
  }
  const refreshChoices = async (lifetime: AbortSignal) => {
    const signal = AbortSignal.any([lifetime, AbortSignal.timeout(30000)]), [prepared, selected] = await Promise.all([api.preparations(signal), api.installations(signal)])
    signal.throwIfAborted()
    const selectedRoots = new Set(selected.map(item => item.preparation))
    const next: Choice[] = []
    for (const preparation of prepared) {
      if (!preparation.available || !selectedRoots.has(preparation.root)) continue
      if (!preparation.installation.permissions.some(id => [view.owner + '.inspect', view.owner + '.page', view.owner + '.search', view.owner + '.update'].includes(id))) continue
      for (const entry of preparation.installation.exports) {
        if (entry.conversation) continue
        const target = preparation.installation.bindings.find(target => target.id === entry.target)
        if (target) next.push({preparation, entry: entry.name, schema: target.definition.input ?? {},
          title: `${preparation.package?.name ?? 'Library'} · ${entry.name}`, description: target.definition.description})
      }
    }
    setChoices(next)
  }
  const dispatch = async (pending: Operation, signal: AbortSignal) => {
    // Persist the original request before dispatch. A missing HTTP receipt can
    // only be resolved with this same idempotent opening, never a fresh ID.
    const original = immutable({root: pending.root, entry: pending.entry, requestId: pending.requestId, input: pending.input})
    const bytes = JSON.stringify(original)
    await uiStorage.change(savedKey!, saved => {
      signal.throwIfAborted()
      if (saved !== null && saved !== 'null' && saved !== bytes) throw new Error('Another original request is retained. Reopen this view before starting work.')
      return bytes
    })
    signal.throwIfAborted(); setOperation(original); setStatus(undefined)
    const {executionId} = await api.invoke(original.root, original.entry, original.requestId, AbortSignal.any([signal, AbortSignal.timeout(30000)]), original.input)
    signal.throwIfAborted()
    // The immutable opening is the only saved record. Late transport receipts
    // cannot overwrite a newer draft; reopening explicitly resolves the same ID.
    setOperation({...original, executionId})
  }
  const selectedEmbedding = (model: (typeof models)[number]) => choice?.preparation.installation.permissions.includes(model.connection)
  return <ScrollView style={{flex: 1}} contentContainerStyle={{padding: scaled(24), gap: scaled(16), maxWidth: scaled(900), width: '100%'}}>
    <PanelHeader title={view.title} close={close} closeLabel="Close corpus" />
    {!observed.connected && <Text style={{color: color.secondary}}>Reconnecting. The displayed corpus may have changed.</Text>}
    {corpus && <Text style={{color: color.secondary}}>{corpus.passages} passages · {corpus.indexed} indexed · {corpus.missing} awaiting indexing</Text>}
    <Text style={{color: color.secondary, lineHeight: scaled(21)}}>Only explicitly saved sources are searched. Saving copies text into this corpus. Removing a passage removes current membership; retained history and the original source remain.</Text>
    <TextInput accessibilityLabel="Search corpus" placeholder="Search saved words" value={query} onChangeText={setQuery} style={style} />
    <Button label="Search by words" disabled={busy || !observed.connected || !query.trim()} onPress={() => {void run(async signal => {
      const next = await command({action: 'search', version: corpus!.version, mode: 'lexical', query}, signal) as RetrievalResult
      signal.throwIfAborted(); setResult(next)
    })}} />
    {result && <SearchResults result={result} />}
    <Button label="Browse saved passages" disabled={busy || !observed.connected} onPress={() => {void run(signal => readPage(0, signal))}} />
    {page && <View style={{gap: scaled(12)}}>
      {page.corpus.version !== corpus?.version && <Text style={{color: color.noticeInk}}>This page is from an earlier version. Browse again before changing membership.</Text>}
      {page.items.map(({passage, source, indexed}) => <View key={passage.id} style={{...style, gap: scaled(8)}}>
        <Text selectable style={{color: color.ink}}>{passage.text}</Text>
        <Text style={{color: color.secondary}}>{passage.origin ?? passage.provenance?.document ?? passage.id} · {indexed ? 'Indexed' : 'Awaiting indexing'}</Text>
        <Details><Text selectable style={{color: color.muted}}>Source: {source}{'\n'}Revision: {passage.provenance?.revision ?? 'Not supplied'}</Text></Details>
        <Button label="Remove from current corpus" accessibilityLabel={`Remove passage ${passage.id}`} disabled={busy || !observed.connected || page.corpus.version !== corpus?.version}
          onPress={() => {void run(async signal => {await command({action: 'update', version: page.corpus.version, remove: [passage.id]}, signal); signal.throwIfAborted(); setPage(undefined); setResult(undefined)})}} />
      </View>)}
      {page.next !== null && <Button label="Next passages" disabled={busy || page.corpus.version !== corpus?.version} onPress={() => {void run(signal => readPage(page.next!, signal))}} />}
    </View>}
    <Text accessibilityRole="header" style={{color: color.ink, fontSize: scaled(18), fontWeight: font.weight.semibold}}>Save sources and use semantic search</Text>
    <Text style={{color: color.secondary, lineHeight: scaled(21)}}>Install a publication, indexing or search library from All agents → Add agent. Connect it to this corpus and the chosen embedding provider, then review its access. These operations run only when you start them below.</Text>
    <Button label="Load installed operations" disabled={busy} onPress={() => {void run(refreshChoices)}} />
    {choices.map(item => <Button key={`${item.preparation.root}/${item.entry}`} label={item.title} selected={choice === item} disabled={busy || !!operation}
      onPress={() => {setChoice(item); setInput(initialConfiguration(item.schema))}} />)}
    {choice && !operation && <View style={{gap: scaled(12)}}>
      <Text style={{color: color.secondary, lineHeight: scaled(21)}}>{choice.description}</Text>
      {choice.schema.properties?.space && models.filter(selectedEmbedding).map(model => <View key={model.connection} style={{gap: scaled(8)}}>
        <Button label={`Use ${model.provider} / ${model.id} space`} disabled={busy} onPress={() => setInput(previous => ({...(previous as Record<string, Json>),
          space: model.embedding.space, dimensions: model.embedding.dimensions, normalization: model.embedding.normalization}))} />
        <Text style={{color: color.secondary}}>Text is sent to this configured provider. Indexing and semantic queries may incur usage costs.</Text>
      </View>)}
      <ConfigurationForm label="Operation" schema={choice.schema} value={input} onChange={setInput} disabled={busy || !loaded} />
      <Button label="Run selected operation" primary disabled={busy || !loaded || !observed.connected} onPress={() => {void run(signal => dispatch({root: choice.preparation.root,
        entry: choice.entry, input, requestId: environment.identity()}, signal))}} />
    </View>}
    {operation && <View style={{gap: scaled(10)}}>
      <Text style={{color: color.ink}}>{operation.entry}: {status?.outcome?.status ?? (operation.executionId ? 'Accepted — waiting for result' : 'Acceptance not yet confirmed')}</Text>
      {!operation.executionId && <Button label="Resolve original request" disabled={busy} onPress={() => {void run(signal => dispatch(operation, signal))}} />}
      {status?.outcome && <>
        <OperationResult value={status.outcome.content} />
        <Button label="Done with this result" disabled={busy} onPress={() => {void run(async signal => {
          const bytes = JSON.stringify(immutable({root: operation.root, entry: operation.entry, requestId: operation.requestId, input: operation.input}))
          await uiStorage.change(savedKey!, saved => {
            signal.throwIfAborted()
            if (saved !== bytes) throw new Error('The saved request changed. Reopen this view to inspect it.')
            return 'null'
          })
          signal.throwIfAborted(); setOperation(undefined); setStatus(undefined)
        })}} />
      </>}
      <Details><Text selectable style={{color: color.muted}}>Request: {operation.requestId}{'\n'}Execution: {operation.executionId ?? 'Unconfirmed'}</Text></Details>
      <Text style={{color: color.secondary}}>Closing this view does not cancel accepted work. An uncertain outcome is not a reason to repeat inference.</Text>
    </View>}
    {!!(error || observed.error) && <Notice>{error || observed.error}</Notice>}
  </ScrollView>
}
