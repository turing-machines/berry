import type {Api, Connection} from '../../../shared/api.ts'
import type {Destination, Placement, PresentationResult} from '../../../shared/destination.ts'
import type {Storage} from '../client-storage.ts'
import type {Part, RetainedPart} from '../../../../machine/ports/content.ts'

export type PickedFile = Readonly<{file: Blob; filename: string; release?(): void}>
export type MediaSource = Readonly<{part: Exclude<Part, {text: string} | RetainedPart>; release(): void}>

export type Startup = Readonly<{status: string; phase: string; startedAt?: number; error?: string}>
export type Presentation = Readonly<{
  viewId: string
  dedicated: boolean
  initial: Destination | undefined
  error?: string
  placements: readonly Placement[]
  open(target: Destination, placement: Placement): Promise<PresentationResult>
  onDestination(listener: (target: Destination) => void): () => void
  close?(): Promise<void>
  share(target: Destination): Promise<void>
  title?(value: string): void
  shortcut?(target: Destination): Promise<PresentationResult>
}>

export interface Environment {
  browserAccount?: Readonly<{origin: string; returnOrigin: string; recovery?: {token: string | null; finished?: true}}>
  ready?(): Promise<void>
  request: typeof fetch
  identity(): string
  storage: Storage
  presentation: Presentation
  connection(): Promise<Connection | null>
  saveConnection(connection: Connection | null, identity?: {machineId: string; generation: number}): Promise<void>
  onResume(listener: () => void): () => void
  pick(maximum: number): Promise<readonly PickedFile[]>
  pickBundle?(maximum: number): Promise<{name: string; bytes: Uint8Array} | null>
  media(part: RetainedPart, api: Api, signal: AbortSignal): Promise<MediaSource>
  download(part: Exclude<Part, {text: string}>, api: Api): Promise<void>
  notify?(notice: {title: string; text: string}): Promise<boolean>
  local?: Readonly<{connection(): Promise<Connection | null>; reopen(machineId: string): Promise<Connection>
    onStartup(listener: (state: Startup) => void): () => void}>
}
