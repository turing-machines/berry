import type {Storage} from '../../../shared/storage.ts'
import type {Api, Connection} from '../../../shared/api.ts'
import type {Destination, Placement, PresentationResult} from '../../../../machine/ports/destination.ts'
import type {ClientLogging} from '../../../shared/logging.ts'

import type {MediaPart, RetainedPart, TextPart} from '../../../../machine/ports/content.ts'
import type {Provenance} from '../../../../machine/ports/annotation.ts'
import type {Json} from '../../../../machine/memory/value.ts'
import type {ReactNode} from 'react'
import type {Conversation} from '../conversation.ts'
import type {Machine, Served} from '../annotation.ts'

// A file to attach, with where it came from when that is known.
export type PickedFile = Readonly<{file: Blob; filename: string; provenance?: Provenance; release?(): void}>
export type MediaSource = Readonly<{part: Exclude<MediaPart, RetainedPart>; release(): void}>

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
  title?(value: string): void
  shortcut?(target: Destination): Promise<PresentationResult>
  /** Shows the machine's working folder in the system's file browser, where it is on this device. */
  showFiles?(): Promise<void>
}>

export interface Environment {
  diagnostics?: ClientLogging
  browserAccount?: Readonly<{origin: string; returnOrigin: string; authorizationURL?: string; authorizationError?: true; recovery?: {token: string | null; finished?: true};
    request?: typeof fetch; social?: (origin: string, provider: 'google' | 'apple', signal: AbortSignal) => Promise<void>}>
  ready?(): Promise<void>
  request: typeof fetch
  identity(): string
  storage: Storage
  presentation: Presentation
  connection(): Promise<Connection | null>
  saveConnection(connection: Connection | null, identity?: {machineId: string; generation: number}): Promise<void>
  onResume(listener: () => void): () => void
  pick(): Promise<readonly PickedFile[]>
  pickBundle?(maximum: number): Promise<{name: string; bytes: Uint8Array} | null>
  media(part: RetainedPart, api: Api, signal: AbortSignal): Promise<MediaSource>
  download(part: MediaPart, api: Api): Promise<void>
  notify?(notice: {title: string; text: string}): Promise<boolean>
  // The OS login item, where the system supports one; it is the only record.
  startAtLogin?(enabled?: boolean): Promise<boolean>
  local?: Readonly<{connection(): Promise<Connection | null>; reopen(machineId: string): Promise<Connection>
    onStartup(listener: (state: Startup) => void): () => void
    /** Carries held event streams outside the request transport's per-host connections: the local machine's through the desktop, any other directly. */
    stream?: typeof fetch}>
}

// Embedded presentations carry data and explicit callbacks across the platform
// boundary. Their native implementations must not import DOM implementations.
export type BrowserFrame = Readonly<{pageId: string; data: string; width: number; height: number}>
export type BrowserSurfaceProps = {
  frame: BrowserFrame | undefined
  embedded: boolean
  visible: boolean
  // A still of the page stands in for a native page while an area is selected over it.
  still: boolean
  disabled: boolean
  send(command: Record<string, string | number>): void
  resize(width: number, height: number): void
}
export type PaymentDetails = Readonly<{origin: string; publishableKey: string; clientSecret: string}>
export type SiteViewProps = Readonly<{
  url: string; name: string; format?: string | undefined; inline?: boolean; initial?: Json | undefined
  onResize?: ((height: number) => void) | undefined
  onReady?: (() => void) | undefined
  inert?: boolean
  bridge?: ((command: unknown) => Promise<Json>) | undefined
}>
export type PreviewProps = Readonly<{api: Api; spec: Json; renderer?: string}>

// Commenting on a selection: the host sends comments to its conversation, or
// adds what is selected to its draft, naming sources on its machine; an area
// tool gives a view its toolbar button and the layer drawn over it, and says
// while it selects. A client that cannot capture what it shows has none.
export type SelectionCommentProps = Readonly<{conversation: Conversation | undefined; machine?: Machine | undefined; served?: Served | undefined; children: ReactNode}>
export type AreaSelection = Readonly<{active: boolean; tool?: ReactNode; overlay?: ReactNode}>
export type AreaCommentProps = Readonly<{children(area: AreaSelection): ReactNode}>

// What is dropped or pasted on a conversation: files from the system, a file or
// folder dragged from a workspace's files (named by the workspace view's
// resource and its path), images dragged out of a page (named by their
// addresses), or text quoted from a message, a file or a page. Each keeps where
// it came from when that is known. A page's address may name the workspace
// file serving it.
export type WorkspacePath = Readonly<{resource: string; path: string; directory: boolean}>
export type DroppedImage = Readonly<{address: string; name?: string; provenance?: Provenance}>
export type Dropped = Readonly<{files: readonly PickedFile[]; entries: readonly WorkspacePath[]; images: readonly DroppedImage[]; quotes: readonly TextPart[]}>
export type FileDropProps = Readonly<{onDrop?: ((dropped: Dropped) => void) | undefined; served?: Served | undefined; machine?: Machine | undefined; children: ReactNode}>
