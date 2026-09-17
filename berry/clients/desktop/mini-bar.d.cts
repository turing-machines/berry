export type MiniBarMirror = { kind: "call" | "recording"; title: string; connectingWords: string; stopLabel: string; phase: "connecting" | "active"; muted: boolean; began?: number }
export type MiniBarOptions = {
  BrowserWindow: new (options: Record<string, unknown>) => any
  screen: { getDisplayMatching(rect: { x: number; y: number; width: number; height: number }): { workArea: { x: number; y: number; width: number; height: number } } }
  platform: string
  preload: string
  url: string
  state: { read(): { x?: unknown; y?: unknown } | undefined; write(position: { x: number; y: number }): void }
  attention(): boolean
  anchor(): { x: number; y: number; width: number; height: number }
  control(action: "mute" | "unmute" | "stop" | "open"): void
}
export class MiniBar {
  constructor(options: MiniBarOptions)
  owns(contents: unknown): boolean
  readonly shown: boolean
  session(mirror: MiniBarMirror | null): void
  ready(contents: { send(channel: string, value: unknown): void }): void
  refresh(): void
  size(raw: unknown): void
  hover(inside: boolean): void
  control(action: string): void
  close(): void
}
export function mirrorOf(raw: unknown): MiniBarMirror | null | undefined
