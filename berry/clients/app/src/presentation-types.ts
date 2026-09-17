export type DraftAttachment = Readonly<{ name: string; mediaType: string; data: string }>

export type MediaEntry = Readonly<{
  address: string
  mediaType: string
  uri: string
  name?: string
  path?: string
  bytes?: number
}>

export type DockContent = Readonly<{ kind: "state" }> | Readonly<{ kind: "activity" }> | Readonly<{ kind: "session"; sessid: string; server: string }> | Readonly<{ kind: "recording"; id: string; server: string }> | Readonly<{ kind: "screens"; server: string }> | Readonly<{ kind: "info"; server: string }> | Readonly<{ kind: "browser"; server: string }> | Readonly<{ kind: "screen"; address: string; server: string }> | Readonly<{ kind: "media"; entries: readonly MediaEntry[]; index: number }>
