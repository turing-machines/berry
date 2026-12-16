import type {Workspace, WorkspaceFiles} from '../workspace/workspace.ts'

// Text access belongs to the same selected workspace and execution scope as
// directory(). Replacement requires an observed whole-file version. maxBytes is
// what the reader's reply can carry; a file's size limits nothing.
export type ComputerWorkspace = WorkspaceFiles & Readonly<{root: string; directory(path: string): Promise<string>;
  readText(path:string, line:number, limit:number|undefined, maxBytes:number, signal:AbortSignal):Promise<Readonly<{content:string;version:string}>>
  writeText(path:string, content:string, version:string|undefined, signal:AbortSignal):Promise<Readonly<{version:string}>>
  list: Workspace['list']
  changes(signal: AbortSignal, recursive: boolean): AsyncIterable<readonly string[]>
  copy(source: string, path: string, signal: AbortSignal): Promise<void>
  move(source: string, path: string, signal: AbortSignal): Promise<void>}>
// A file address uses the supplied filesystem's dialect, which may differ from
// the process platform (for example a Linux sandbox with Windows-backed files).
// Readers and writers must not infer it from the runtime hosting the transport.
export const computerWorkspaceInterface = Object.freeze({name: 'berry.workspace.select', version: 1})

export interface ComputerWorkspaceAccess {
  readonly version: string
  readonly filesystem: Readonly<{platform: string; home: string; authority?: string}>
  workspace(path: string, signal: AbortSignal, scope?: string): Promise<ComputerWorkspace>
}
