import {importBundle, exportBundle} from '../../machine/memory/bundle.ts'
import {Memory, reference} from '../../machine/memory/memory.ts'
import {packageBundle} from '../../machine/package.ts'
import {readDirectory} from '../../adapters/workspace/directory.ts'
import {TranscriptionProfile} from './profile.ts'

// This is a pure package encoder. Acquisition, installation and process start
// remain the same operations used by every supported component package.
export function modelServerPackage(program: Uint8Array | Readonly<{image: string}>, models: readonly Readonly<{capability: string; model: string; revision: string}>[]): Uint8Array {
  if (program instanceof Uint8Array) readDirectory(program)
  else if (!/^(?:sha256:|[^\s@]+@sha256:)[a-f0-9]{64}$/.test(program.image)) throw new Error('Select an immutable model-server image')
  if (!models.length || models.length > 64 || new Set(models.map(model => model.capability)).size !== models.length
    || models.some(model => !/^[a-zA-Z][a-zA-Z0-9._-]{0,95}$/.test(model.capability) || !model.model || !model.revision)) throw new Error('Declare one to 64 uniquely named transcription capabilities with exact model revisions')
  const captured = program instanceof Uint8Array ? importBundle(program) : undefined
  const memory = captured?.memory ?? new Memory()
  const service = captured ? {driver: 'process', configuration: {name: 'Model server', program: {root: reference(captured.root), entry: 'server.py'}}}
    : {driver: 'container', configuration: {image: (program as {image: string}).image}}
  const definition = memory.put({implementation: 'component-v1',
    presentation: {name: 'Berry Local Model Server', description: 'A managed model service providing exact local transcription models.', publisher: 'Berry', version: '1', family: 'model-service'}, dependencies: [captured ? 'computer' : 'container'],
    services: {server: service},
    views: [{id: 'status', title: 'Model server', profile: 'json'}],
    configuration: {type: 'object', description: captured
      ? 'Configure an existing Python 3.12 environment, server process settings and a credential-referenced connection. Use a container package to acquire a self-contained stack.'
      : 'Configure container resource limits, environment and loopback port mapping, plus a credential-referenced connection. The selected immutable image supplies its runtime and model artifacts; repository digests are acquired by the container driver when absent.',
      properties: {services: {type: 'object', properties: {server: {type: 'object'}}, required: ['server'], additionalProperties: false},
        connections: {type: 'object', properties: {server: {type: 'object', properties: {url: {type: 'string'}, secret: {type: 'string'}},
          required: ['url', 'secret'], additionalProperties: false}}, required: ['server'], additionalProperties: false}},
      required: ['services', 'connections'], additionalProperties: false},
    capabilities: Object.fromEntries(models.map(model => [model.capability, {profile: TranscriptionProfile.id,
      definition: {connection: 'server', model: model.model, revision: model.revision}, service: 'server'}]))})
  return packageBundle(exportBundle(memory, definition), {name: 'berry/model-server', version: '1', description: 'Local model server with exact transcription connections'})
}
