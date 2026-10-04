import type {Clock} from '../control/clock.ts'
import type {ModelConnection, ModelDescriptor} from './catalog.ts'

// Provider construction belongs to the host. Normalization is pure and connect
// performs no inference or IO. Credentials never enter a retained descriptor.
export type ModelProvider = Readonly<{
  id: string
  normalize?(value: unknown): unknown
  connect(descriptor: ModelDescriptor, credential: string | undefined, send: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>, clock: Clock): ModelConnection | undefined
}>
