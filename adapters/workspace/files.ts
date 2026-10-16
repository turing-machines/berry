import type { Tool } from '../../machine/control/tool.ts'
import { validateInput, type Schema } from '../../machine/control/tool-definition.ts'
import type { Json } from '../../machine/memory/value.ts'
import { Workspace, Refusal, workspacePath, type Edit } from './workspace.ts'
import { readContent } from '../../machine/ports/content.ts'
import { fitImage, imageMediaType } from '../images/image.ts'

const text: Schema = { type: 'string' }
const replaceAll: Schema = { type: 'boolean', description: 'Replace every occurrence of oldText instead of requiring exactly one.' }
const limit: Schema = { type: 'integer', minimum: 1, maximum: 1000, description: 'Maximum entries or lines for this response, from 1 to 1000; defaults to 200. The separate byte limit may return fewer lines. Read the result completeness fields before treating it as the whole directory or file.' }
const version: Schema = { type: 'string', description: 'Complete version returned by the last successful read, write or edit: sha256: followed by exactly 64 lowercase hexadecimal characters. Copy it unchanged; do not compute, reconstruct or strip it.' }

export function fileTools(installation: string, workspace: Workspace): readonly Tool[] {
  function tool(name: string, description: string, properties: Readonly<Record<string, Schema>>, required: readonly string[],
    perform: (args: Record<string, Json>, signal: AbortSignal) => Promise<Json>, repeatable = false, oneOf?: readonly Schema[]): Tool {
    const definition = { name: `${installation}.${name}`, title: name.replaceAll('_', ' '), description: `${description} ${workspace.pathDescription}`,
      input: { type: 'object' as const, properties, required, additionalProperties: false, ...(oneOf ? {oneOf} : {}) }, output: { type: 'object' as const } }
    const execute: Tool['execute'] = async (args, call) => {
      validateInput(definition, args)
      try { return { isError: false, content: await perform(args as Record<string, Json>, call.signal) } }
      catch (error) {
        if (error instanceof Refusal) return { isError: true, content: error.message }
        throw error
      }
    }
    return {definition, execute, ...(repeatable ? {recover: execute} : {})}
  }
  return [
    tool('create_directory', 'Create the requested directory including all missing parents. Pass the deepest needed path in one call; do not call separately for its parents. Existing directories are accepted; links and files are refused.',
      { path: workspacePath }, ['path'], (a, s) => workspace.createDirectory(a.path as string, s), true),
    tool('delete', 'Delete one workspace file or directory tree. The workspace root, links and special files are refused. Use it to remove your own probe directories and test records before delivery; it is recorded like every other workspace change and is not undone.',
      { path: workspacePath }, ['path'], (a, s) => workspace.deletePath(a.path as string, s)),
    tool('list_directory', 'List workspace directory entries up to limit. The result includes path, entries and truncated; disk, when present, reports the whole bounded workspace filesystem in bytes and inodes, including overhead and other writers. Available space is an observation, not a reservation. When truncated is true, this is an incomplete listing, not evidence that another name is absent. There is no continuation cursor: narrow the directory or increase limit within its declared bound to inspect more entries.',
      { path: {...workspacePath, description: workspacePath.description + ' Omit path or pass an empty string to list the root.'}, limit }, [], (a, s) => workspace.list(a.path as string ?? '.', a.limit as number ?? 200, s), true),
    tool('read_text', `Read a UTF-8 file window of at most ${workspace.maxTextBytes} bytes and its whole-file version. Use the version for writes. Lines are zero-based; next is the next unread line. Missing next means EOF: no further page is needed. total_lines and bytes describe the whole file, not the current page. An oversized single line is refused; process large data with code instead of copying it through model text.`,
      { path: workspacePath, offset: { type: 'integer', minimum: 0, description: 'Zero-based first line, default 0. To continue a read, copy next from the previous result. Keep the returned whole-file version with the text; a changed version means the pages describe different revisions.' }, limit }, ['path'],
      (a, s) => workspace.window(a.path as string, a.offset as number ?? 0, a.limit as number ?? 200, s), true),
    tool('read_media', 'Read at most 1 MiB of file bytes as native media content. Supply its MIME mediaType; the selected model must support it. Does not infer MIME type or fetch a URL.',
      { path: workspacePath, mediaType: {...text, description: 'Actual MIME type of the bytes, such as image/png. Declaring another type does not convert the file or add model support.'} }, ['path', 'mediaType'], async (a, s) => {
        const path = a.path as string, mediaType = a.mediaType as string
        readContent({ parts: [{ mediaType, raw: '', filename: path }] })
        // A larger image is seen as a smaller copy rather than refused: the file
        // stays as it is and its copy is what the result retains.
        const file = await workspace.bytes(path, s, imageMediaType(mediaType) ? 64 * 1048576 : workspace.maxBytes)
        if (file.bytes > workspace.maxBytes) {
          let shown
          try { shown = await fitImage(file.content, workspace.maxBytes) }
          catch { throw new Refusal(`The file is not a readable ${mediaType} image`) }
          return { parts: [{ text: JSON.stringify({ path, version: file.version, bytes: file.bytes,
            shown: {mediaType: shown.mediaType, width: shown.width, height: shown.height, bytes: shown.bytes.length}}) },
            { mediaType: shown.mediaType, raw: shown.bytes.toString('base64'), filename: path }] }
        }
        return { parts: [{ text: JSON.stringify({ path, version: file.version, bytes: file.bytes }) },
          { mediaType, raw: file.content.toString('base64'), filename: path }] }
      }, true),
    tool('write_text', 'Create or fully replace UTF-8 text. New files automatically create missing parent directories inside the workspace. Omit version only to create a new file; replace using the version from the last successful read, write or edit. For a small correction use the text editor with that version instead of reproducing the entire file.',
      { path: workspacePath, content: {...text, description: 'Complete intended UTF-8 file contents. This replaces the entire existing file when version is supplied; omitted portions are not preserved.'}, version }, ['path', 'content'],
      (a, s) => workspace.write(a.path as string, a.content as string, a.version as string | undefined, s)),
    tool('edit_text', 'Apply exact text replacements to one file under one version check. Supply either oldText/newText for one edit, or edits:[{oldText,newText},...] for 1–64 sequential edits. Each oldText must identify exactly one occurrence, including sufficient surrounding text, unless replaceAll is true, which replaces every occurrence. The entire batch succeeds or writes nothing. Use a batch for several changes to the same file; parallel calls with the same version conflict. Copy the complete version from the last successful read, write or edit.',
      { path: workspacePath, version, oldText: text, newText: text, replaceAll,
        edits: {type: 'array', items: {type: 'object', properties: {oldText: text, newText: text, replaceAll}, required: ['oldText', 'newText'], additionalProperties: false}} }, ['path', 'version'],
      (a, s) => workspace.editMany(a.path as string, a.version as string,
        a.edits as Edit[] ?? [{oldText: a.oldText as string, newText: a.newText as string, ...(a.replaceAll === undefined ? {} : {replaceAll: a.replaceAll as boolean})}], s), false,
      [{type: 'object', properties: {path: workspacePath, version, oldText: text, newText: text, replaceAll}, required: ['oldText', 'newText'], additionalProperties: false},
        {type: 'object', properties: {path: workspacePath, version, edits: {type: 'array', items: {type: 'object'}}}, required: ['edits'], additionalProperties: false}]),
  ]
}
