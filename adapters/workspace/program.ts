import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {directoryName, readDirectory, type Directory, type File} from './directory.ts'
import {Workspace} from './workspace.ts'

// Program files are a retained directory, not a new archive or package format.
// Each launch materializes its exact bytes privately; working data has a
// separate caller-selected cwd and is never written back into the bundle.
export function programEntry(bytes: Uint8Array, entry: string, executable: boolean): void {
  const parts = entry.split('/')
  parts.forEach(directoryName)
  let value: Directory | File = readDirectory(bytes).directory
  for (const [index, part] of parts.entries()) {
    if (value.type !== 'directory') throw new Error('Program entry crosses a file')
    const child: {name: string; value: Directory | File} | undefined = value.children.find(item => item.name === part)
    if (!child) {
      // Name what the snapshot actually holds at this level. The usual mistake is to
      // repeat the captured directory's own name in front of a path inside it.
      const names = value.children.map(item => item.name), shown = names.slice(0, 32)
      const where = index ? `"${parts.slice(0, index).join('/')}"` : 'the root of the snapshot'
      throw new Error(`Program entry is absent from the retained directory: ${entry}. There is no "${part}" in ${where}, which contains: ${shown.join(', ') || 'nothing'}${names.length > shown.length ? ` and ${names.length - shown.length} more` : ''}. An entry is a path inside the captured directory and does not repeat that directory's own name. Nothing was started.`)
    }
    value = child.value
  }
  if (value.type !== 'file' || executable && !value.executable) throw new Error('Program entry requires a file; direct execution also requires its executable flag')
}

export async function materializeProgram(bytes: Uint8Array, entry: string, executable: boolean, signal: AbortSignal) {
  programEntry(bytes, entry, executable)
  signal.throwIfAborted()
  const path = await mkdtemp(join(tmpdir(), 'berry-program-')), workspace = new Workspace(path)
  let closing: Promise<void> | undefined
  const close = () => closing ??= (async () => { await workspace.close(); await rm(path, {recursive: true, force: true, maxRetries: 3, retryDelay: 100}) })()
  try {
    await workspace.restore('content', bytes, signal)
    return {entry: await workspace.path('content/' + entry), directory: await workspace.directory('content'), close}
  } catch (error) { await close(); throw error }
}
