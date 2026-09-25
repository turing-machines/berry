import type { Tool } from '../../machine/control/tool.ts'
import { validateInput, type Schema } from '../../machine/control/tool-definition.ts'
import type { Json } from '../../machine/history/value.ts'
import { Workspace, Refusal } from './workspace.ts'

const text: Schema = { type: 'string' }
const limit: Schema = { type: 'integer', minimum: 1, maximum: 1000 }

export function fileTools(workspace: Workspace): readonly Tool[] {
  function tool(name: string, description: string, properties: Readonly<Record<string, Schema>>, required: readonly string[],
    perform: (args: Record<string, Json>, signal: AbortSignal) => Promise<Json>): Tool {
    const definition = { name, description, input: { type: 'object' as const, properties, required, additionalProperties: false }, output: { type: 'object' as const } }
    return { definition, async execute(args, call) {
      validateInput(definition, args)
      try { return { isError: false, content: await perform(args as Record<string, Json>, call.signal) } }
      catch (error) {
        if (error instanceof Refusal) return { isError: true, content: error.message }
        throw error
      }
    } }
  }
  return [
    tool('list_directory', 'List a bounded page of workspace directory entries. Paths are relative to the workspace.',
      { path: text, limit }, [], (a, s) => workspace.list(a.path as string ?? '.', a.limit as number ?? 200, s)),
    tool('read_text_file', 'Read a UTF-8 file window and its whole-file version. Use the version for writes. Lines are zero-based.',
      { path: text, offset: { type: 'integer', minimum: 0 }, limit }, ['path'],
      (a, s) => workspace.window(a.path as string, a.offset as number ?? 0, a.limit as number ?? 200, s)),
    tool('write_file', 'Write UTF-8 text. Omit version only to create a new file; provide the last read version to replace an existing file.',
      { path: text, content: text, version: text }, ['path', 'content'],
      (a, s) => workspace.write(a.path as string, a.content as string, a.version as string | undefined, s)),
    tool('edit_file', 'Replace exactly one occurrence of oldText with newText. Requires the version from read_text_file; ambiguous or stale edits fail.',
      { path: text, version: text, oldText: text, newText: text }, ['path', 'version', 'oldText', 'newText'],
      (a, s) => workspace.edit(a.path as string, a.version as string, a.oldText as string, a.newText as string, s)),
  ]
}
