import type {Workspace} from '../../adapters/workspace/workspace.ts'
import type {Tool, ToolResult} from '../../machine/control/tool.ts'
import type {RetainedFile} from '../../machine/files.ts'
export type Edit = {title: string; music: {$ref: string}; musicMode?: 'once' | 'loop'; shots: {file: {$ref: string}; seconds: number; caption: string}[]}
type Call = Parameters<Tool['execute']>[1]
export function captions(shots: Edit['shots'], title: string): string
type Options<Input> = {input: Input; call: Call; workspace: Workspace;
  readAsset(file: {$ref: string}, path: string, call: Call): Promise<RetainedFile>;
  saveFile(path: string, mediaType: string, filename: string, call: Call): Promise<{file: {$ref: string}}>;
  run(kind: 'ffmpeg' | 'probe', args: string[], cwd: string, call: Call): Promise<string>}
export function render(options: Options<Edit>): Promise<ToolResult>
export function sample(options: Options<{file: {$ref: string}; count?: number}>): Promise<ToolResult>
