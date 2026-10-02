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
  for (const part of parts) {
    if (value.type !== 'directory') throw new Error('Program entry crosses a file')
    const child: {name: string; value: Directory | File} | undefined = value.children.find(item => item.name === part)
    if (!child) throw new Error('Program entry is absent from the retained directory: ' + entry)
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
    return {entry: await workspace.path('content/' + entry), close}
  } catch (error) { await close(); throw error }
}
