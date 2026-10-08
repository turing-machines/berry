import {importBundle, exportBundle} from '../../machine/memory/bundle.ts'
import {Memory, reference} from '../../machine/memory/memory.ts'
import {packageBundle} from '../../machine/package.ts'
import {readDirectory} from '../../adapters/workspace/directory.ts'
import {TranscriptionProfile} from './profile.ts'
import {hasKeys, isObject} from '../../utils/object.ts'

// Hosting is package data, not another component family or service supervisor.
// An external connection may point to an independently managed local server.
export type ModelServerDeployment = Readonly<{kind: 'external'}>
  | Readonly<{kind: 'process'; program: Uint8Array}>
  | Readonly<{kind: 'container'; image: string}>

// This is a pure package encoder. Acquisition, installation and process start
// remain the same operations used by every supported component package.
export function modelServerPackage(deployment: ModelServerDeployment, models: readonly Readonly<{capability: string; model: string; revision: string}>[]): Uint8Array {
  if (!isObject(deployment)
    || !(deployment.kind === 'external' && hasKeys(deployment, ['kind'])
      || deployment.kind === 'process' && hasKeys(deployment, ['kind', 'program']) && deployment.program instanceof Uint8Array
      || deployment.kind === 'container' && hasKeys(deployment, ['kind', 'image']) && typeof deployment.image === 'string'))
    throw new Error('Select external, process with captured program, or container with immutable image')
  if (deployment.kind === 'process') readDirectory(deployment.program)
  if (deployment.kind === 'container' && !/^(?:sha256:|[^\s@]+@sha256:)[a-f0-9]{64}$/.test(deployment.image)) throw new Error('Select an immutable model-server image')
  if (!Array.isArray(models) || !models.length || models.length > 64
    || models.some(model => !isObject(model) || !hasKeys(model, ['capability', 'model', 'revision'])
      || typeof model.capability !== 'string' || !/^[a-zA-Z][a-zA-Z0-9._-]{0,95}$/.test(model.capability)
      || typeof model.model !== 'string' || !model.model.trim() || typeof model.revision !== 'string' || !model.revision.trim())
    || new Set(models.map(model => model.capability)).size !== models.length) throw new Error('Declare one to 64 uniquely named transcription capabilities with exact model revisions')
  const captured = deployment.kind === 'process' ? importBundle(deployment.program) : undefined
  const memory = captured?.memory ?? new Memory()
  const service = captured ? {driver: 'process', configuration: {name: 'Model server', program: {root: reference(captured.root), entry: 'server.py'}}}
    : deployment.kind === 'container' ? {driver: 'container', configuration: {image: deployment.image}} : undefined
  const external = deployment.kind === 'external'
  const definition = memory.put({implementation: 'component-v1',
    presentation: {name: external ? 'Berry Model Server Connection' : 'Berry Local Model Server',
      description: external ? 'Connect to exact transcription models on an independently managed server. Removing this component closes its connections without stopping the server.'
        : 'A managed model service providing exact local transcription models.', publisher: 'Berry', version: '1', family: 'model-service'},
    dependencies: service ? [captured ? 'computer' : 'container'] : [],
    services: service ? {server: service} : {},
    views: [{id: 'status', title: 'Model server', profile: 'json'}],
    configuration: {type: 'object', description: external
      ? 'Configure the server base URL and a credential reference. The server is managed independently; no process, container, model download or deployment is created by this component. HTTPS supports private networks and external providers; HTTP is restricted to loopback.'
      : captured
      ? 'Configure an existing Python 3.12 environment, server process settings and a credential-referenced connection. Use a container package to acquire a self-contained stack.'
      : 'Configure container resource limits, environment and loopback port mapping, plus a credential-referenced connection. The selected immutable image supplies its runtime and model artifacts; repository digests are acquired by the container driver when absent.',
      properties: {...(service ? {services: {type: 'object', properties: {server: {type: 'object'}}, required: ['server'], additionalProperties: false}} : {}),
        connections: {type: 'object', properties: {server: {type: 'object', properties: {
          url: {type: 'string', description: 'Exact base URL of the selected model server, including an optional gateway mount path. Plain HTTP is restricted to loopback; redirects are refused. Location grants no deployment authority.'},
          secret: {type: 'string', description: 'Secret custody reference with explicit permission for this exact origin; never the key value.'}},
          required: ['url', 'secret'], additionalProperties: false}}, required: ['server'], additionalProperties: false}},
      required: service ? ['services', 'connections'] : ['connections'], additionalProperties: false},
    capabilities: Object.fromEntries(models.map(model => [model.capability, {profile: TranscriptionProfile.id,
      definition: {connection: 'server', model: model.model, revision: model.revision}, ...(service ? {service: 'server'} : {})}]))})
  return packageBundle(exportBundle(memory, definition), {name: 'berry/model-server', version: '1', description: external
    ? 'Connection to independently managed exact transcription models' : 'Local model server with exact transcription connections'})
}
