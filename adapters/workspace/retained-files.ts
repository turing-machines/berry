import {mkdir, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import {readWorkspaceMedia} from './media.ts'
import {decodeCanonicalTarGz, encodeCanonicalTarGz, type ArchiveEntry, type ArchiveLimits} from '../files/archive.ts'
import type {InvocationContext} from '../../runtime/control/executor.ts'
import {failure, type Outcome} from '../../runtime/control/outcome.ts'
import type {BindingDefinition} from '../../runtime/linking/binding.ts'
import {filePartFields} from '../../runtime/memory/file.ts'
import {resultObject, type Schema} from '../../runtime/linking/contract.ts'
import {Content} from '../../runtime/memory/content.ts'
import {referenceSchema, type Reference} from '../../runtime/memory/reference.ts'
import type {Value} from '../../runtime/memory/value.ts'
import {Refusal} from '../refusal.ts'
import {fileVersionFromDigest, fileVersionSchema as version} from './file-version.ts'
import {Workspace, type SessionWorkspace, workspacePath} from './workspace.ts'
import type {Logger} from '../../utils/log.ts'

export function fileTransfers(base: Workspace, limits: ArchiveLimits, log?: Logger, select?: SessionWorkspace): ReadonlyMap<string, BindingDefinition> {
  const archiveLimits: ArchiveLimits = Object.freeze({...limits})
  const files = new Map<string, BindingDefinition>()
  const path = {...workspacePath, minLength: 1} as const
  const string = {type: 'string'} as const
  const count = {type: 'integer', minimum: 0} as const
  const fileResult = {path, version, bytes: count}
  const written = resultObject(fileResult)
  const positive = {type: 'integer', minimum: 1} as const
  const hunkLocation = resultObject({old: positive, next: positive})
  const patchedFile = resultObject({...fileResult, hunks: {type: 'array',
    description: 'One {old, next} one-based starting line per hunk in input order.', items: hunkLocation}})

  function bind(id: string, description: string, input: Schema, output: Schema,
    perform: (ctx: InvocationContext, workspace: Workspace) => Promise<Value>, observation = false) {
    const kind = 'files.' + id, requirement = new Content({kind}, 1024)
    const directory = id === 'retain_directory' || id === 'export_directory'
    const hasRetain = id === 'retain' || id === 'retain_directory' || id === 'read_media'
    files.set(requirement.ref, {id: kind, description, body: {kind, version: base.version, ...(directory && {limits})},
      input, output,
      ...(hasRetain && {imports: {'content_retain': 'content_retain'}}),
      executor: {...(observation && !hasRetain && {observation: true as const}), async execute(ctx): Promise<Outcome> {
        log?.emit('trace', kind, {callId: ctx.id})
        try {return {status: 'completed', value: await perform(ctx, select ? await select(ctx.sessionId, ctx.signal) : base)}}
        catch (error) {
          ctx.signal.throwIfAborted()
          // Only an observation or a definite refusal can conclude failure.
          // An uncertain mutation stays with Control's original call.
          if (observation || error instanceof Refusal) return {status: 'failed', value: failure(error)}
          throw error
        }
      }}})
  }
  const object = (properties: Record<string, Schema>, required: readonly string[] = []): Schema =>
    ({type: 'object', required, additionalProperties: false, properties})

  bind('list', 'List a directory. Each name is relative to the returned path. Wait for the listing before opening an unknown entry. Continue with offset=next. Changes can shift later pages.',
    object({path, offset: count, limit: {type: 'integer', minimum: 1, maximum: 1000}}), resultObject({path, entries: {type: 'array', items: resultObject({name: string, type: {enum: ['directory', 'file', 'symlink', 'special']}})}, next: {type: ['integer', 'null']}}), async (ctx, workspace) => {
    const {path = '.', limit = 200, offset} = ctx.input as {path?: string; limit?: number; offset?: number}
    return workspace.list(path, limit, ctx.signal, offset)
  }, true)
  const cursor = {type: 'string', minLength: 1, maxLength: 16384} as const
  bind('search', 'Locate a filename with mode=path or UTF-8 text with mode=content (one-based lines). Literal by default; set regex=true for a JS regular expression (e.g. a|b). Content search on one file returns its version. Continue with cursor=next, even on an empty page, until next is null. Check skipped.',
    object({path, cursor, query: {type: 'string', minLength: 1, maxLength: 512}, mode: {enum: ['path', 'content']},
      regex: {type: 'boolean'}, limit: {type: 'integer', minimum: 1, maximum: 100}}, ['query', 'mode']), resultObject({matches: {type: 'array', items: resultObject({path, line: {type: 'integer', minimum: 1}, text: string}, ['path'])}, skipped: count, next: {anyOf: [cursor, {type: 'null'}]}, version}, ['matches', 'skipped', 'next']), async (ctx, workspace) => {
      const {path = '.', query, mode, regex = false, limit = 50, cursor} = ctx.input as {path?: string; query: string; mode: 'path' | 'content'; regex?: boolean; limit?: number; cursor?: string}
      return workspace.search(path, query, mode, limit, ctx.signal, cursor, regex)
    }, true)
  bind('create_directory', 'Create the requested workspace directory and any missing parents.', object({path}, ['path']), resultObject({path}), async (ctx, workspace) =>
    workspace.createDirectory((ctx.input as {path: string}).path, ctx.signal))
  bind('read_text', 'Read a UTF-8 window (default 200 lines) and the whole-file version. Offsets start at zero. Continue at next. For overlapping reads, unseen lists only new ranges. Use context_read with call for the full result.',
    object({path, offset: {type: 'integer', minimum: 0}, limit: {type: 'integer', minimum: 1, maximum: 1000}}, ['path']), resultObject({path, content: string, version, bytes: count, total_lines: count, offset: count, next: count}, ['path', 'content', 'version', 'bytes', 'total_lines', 'offset']), async (ctx, workspace) => {
      const {path, offset = 0, limit = 200} = ctx.input as {path: string; offset?: number; limit?: number}
      return workspace.window(path, offset, limit, ctx.signal)
    }, true)
  bind('inspect', 'Inspect one file or small directory tree and return its current version, size and entry count. Use files_list to browse directories.', object({path}, ['path']), resultObject({path, kind: {enum: ['file', 'directory']}, version, bytes: count, entries: count}), async (ctx, workspace) =>
    workspace.inspect((ctx.input as {path: string}).path, ctx.signal), true)
  bind('retain', 'Capture a regular workspace file. Its version identifies the original bytes.', object({path, filename: string, mediaType: string},
    ['path', 'filename', 'mediaType']), resultObject({...filePartFields, version}), async (ctx, workspace) => {
      const {path, filename, mediaType} = ctx.input as {path: string; filename: string; mediaType: string}
      const source = await workspace.file(path, ctx.signal)
      try {
        const part = await ctx.content.retain(source.read(0, source.size, ctx.signal), {filename, mediaType, bytes: source.size}, ctx.signal)
        const manifest = await ctx.content.open(part.file.$ref, ctx.signal)
        return {...part, version: fileVersionFromDigest(manifest.sha256)}
      } finally {await source.close()}
    }, true)
  bind('read_media', 'Read workspace media for the selected model. Returns a retained file and its source version; a text-only model receives metadata.',
    object({path, mediaType: string}, ['path', 'mediaType']), resultObject({parts: {type: 'array'}}), async (ctx, workspace) => {
      const {path, mediaType} = ctx.input as {path: string; mediaType: string}
      const media = await readWorkspaceMedia(workspace, path, mediaType, ctx.signal)
      const part = await ctx.content.retain((async function* () {yield media.content})(),
        {mediaType: media.mediaType, filename: media.filename, bytes: media.content.length}, ctx.signal)
      return {parts: [{data: media.source}, part]}
    }, true)
  bind('export', 'Save a retained file. Replacing an existing file requires its observed version.', object({path, file: referenceSchema, version}, ['file']), written, async (ctx, workspace) => {
    const input = ctx.input as {file: Reference; path?: string; version?: string}
    const source = await ctx.content.open(input.file.$ref, ctx.signal).catch(error => {throw new Refusal(failure(error))})
    const target = Workspace.destination('download', source.filename, input.path, input.version)
    return workspace.restoreFile(target, source.read(0, source.bytes, ctx.signal), source, ctx.signal, input.version)
  })
  bind('write', 'Create UTF-8 text at an absent path. To replace a file, pass its exact observed version.',
    object({path, content: string, version}, ['path', 'content']), written, async (ctx, workspace) => {
      const input = ctx.input as {path: string; content: string; version?: string}
      return workspace.write(input.path, input.content, input.version, ctx.signal)
    })
  bind('edit', [
    'Apply a versioned multi-file patch atomically. Format:',
    '*** Begin Patch',
    '*** Update File: <path> <version>',
    '@@ [optional context anchor]',
    ' unchanged context line',
    '-removed line',
    '+added line',
    '*** End Patch',
    "Repeat '*** Update File:' for multiple files and '@@' for multiple hunks per file in top-to-bottom order. Each file requires its exact observed version (v:<12hex>) from files_read_text or files_search. Match whole lines including indentation with 2-3 unique surrounding context lines per hunk, or use '@@ <anchor>' / a context-only '@@' seek block to enter an enclosing scope. Use files_write for new files and files_delete to delete files.",
  ].join('\n'),
    {type: 'string', minLength: 1},
    resultObject({files: {type: 'array', items: patchedFile}}),
    async (ctx, workspace) => workspace.patch(ctx.input as string, ctx.signal))
  bind('delete', 'Delete the exact file or directory tree previously inspected. The workspace root cannot be deleted.',
    object({path, version}, ['path', 'version']), resultObject({path, kind: {enum: ['file', 'directory']}, entries: count}, ['path', 'kind']), async (ctx, workspace) => {
      const input = ctx.input as {path: string; version: string}
      return workspace.deletePath(input.path, input.version, ctx.signal)
    })
  const mediaType = 'application/gzip'
  bind('retain_directory', 'Capture regular files and folders in the selected workspace as an immutable archive.',
    object({path}, ['path']), resultObject({...filePartFields, entries: count}), async (ctx, workspace) => workspace.snapshot(async (staged, confirmTree) => {
      const source = (ctx.input as {path: string}).path
      const entries: ArchiveEntry[] = []
      let remaining = archiveLimits.maxUnpackedBytes
      for (const [path, info] of await workspace.tree(source, staged, ctx.signal)) {
        if (info.size === null) continue
        if (entries.length >= archiveLimits.maxFiles) throw new Refusal('Directory exceeds archive file limit')
        const {content, mode} = await workspace.bytes(join(source, path), ctx.signal, Math.min(remaining, archiveLimits.maxFileBytes))
        entries.push({path, bytes: content, executable: (mode & 0o111) !== 0})
        remaining -= content.length
      }
      confirmTree()
      const bytes = encodeCanonicalTarGz(entries, archiveLimits)
      const part = await ctx.content.retain((async function* () {yield bytes})(), {filename: 'directory.tgz', mediaType, bytes: bytes.length}, ctx.signal)
      return {...part, entries: entries.length}
    }, ctx.signal), true)
  bind('export_directory', 'Publish a retained directory archive at an absent path in the selected workspace.', object({path, file: referenceSchema}, ['path', 'file']), resultObject({path, entries: count}), async (ctx, workspace) => {
    const {path, file} = ctx.input as {path: string; file: Reference}
    let entries: readonly ArchiveEntry[]
    try {
      const source = await ctx.content.open(file.$ref, ctx.signal)
      if (source.bytes > archiveLimits.maxArchiveBytes) throw new Error('Expected a bounded directory archive')
      const bytes = Buffer.concat(await Array.fromAsync(source.read(0, source.bytes, ctx.signal)))
      entries = decodeCanonicalTarGz(bytes, archiveLimits)
    } catch (error) {ctx.signal.throwIfAborted(); throw new Refusal(failure(error))}
    return workspace.publishDirectory(path, async (stage, check) => {
      for (const entry of entries) {
        ctx.signal.throwIfAborted()
        await check?.()
        const dest = join(stage, ...entry.path.split('/'))
        await mkdir(dirname(dest), {recursive: true})
        await writeFile(dest, entry.bytes, {mode: entry.executable ? 0o755 : 0o644})
      }
      return {path, entries: entries.length}
    }, ctx.signal)
  })
  return files
}
