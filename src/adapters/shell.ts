import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, extname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

import type { Peripheral } from '../core/ports.ts'

const exec = promisify(execFile)

/** A code body's execution budget; a kill for overrunning it names it. */
const EXEC_TIMEOUT_MS = 120_000

/** put/export move at most this many raw bytes in one block. */
const DMA_LIMIT = 4 << 20

/** What a file's name implies about its bytes — the filesystem's knowledge. */
export const MEDIA: Record<string, string> = {
  html: 'text/html',
  htm: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  json: 'application/json',
  md: 'text/markdown',
  txt: 'text/plain',
  csv: 'text/csv',
  sh: 'text/x-shellscript',
  py: 'text/x-python',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  pdf: 'application/pdf',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  mp4: 'video/mp4',
}

/**
 * The peripheral classical computer: runs a code body (a #! script) and
 * returns its output as a block-sized string; failures throw. Params arrive
 * as environment variables, plain and upper-cased. Output is scrubbed of the
 * machine's own host paths — its one secret; credential redaction is the
 * core's duty, applied at the boundary where text becomes a block.
 */
export class ShellPeripheral implements Peripheral {
  private readonly bin: string
  private readonly work: string

  constructor(root: string = join(process.cwd(), '.berry')) {
    this.bin = join(root, 'bin')
    this.work = join(root, 'work')
  }

  async run(tool: string, script: string, args: Record<string, unknown>): Promise<string> {
    mkdirSync(this.bin, { recursive: true })
    mkdirSync(this.work, { recursive: true })

    // The script file is content-addressed and written atomically: parallel
    // calls of the same tool share one file instead of racing on it, and a
    // revised body gets a fresh file instead of a truncation window.
    const text = script.replace(/\r\n/g, '\n')
    const digest = createHash('sha256').update(text).digest('hex').slice(0, 8)
    const file = join(this.bin, `${tool.replace(/[^\w.-]/g, '_')}-${digest}`)
    if (!existsSync(file)) {
      const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}`
      writeFileSync(tmp, text)
      chmodSync(tmp, 0o755)
      renameSync(tmp, file)
    }

    // The convention is "#! followed by an interpreter", so a bare name like
    // "#!python3" must work. Resolve it ourselves rather than leaving it to
    // the OS, which demands an absolute path.
    const nl = text.indexOf('\n')
    const shebang = text.slice(2, nl === -1 ? undefined : nl).trim()
    const [interpreter = '/bin/sh', ...flags] = shebang.split(/\s+/)

    const env: NodeJS.ProcessEnv = { ...process.env }
    for (const [k, v] of Object.entries(args)) {
      const value = typeof v === 'string' ? v : JSON.stringify(v)
      env[k] = value
      // The uppercase alias must never clobber an inherited system variable:
      // a param named "path" would overwrite PATH and break interpreter
      // resolution for this and every following run.
      const upper = k.toUpperCase()
      if (upper === k || !(upper in process.env)) env[upper] = value
    }

    try {
      const { stdout, stderr } = await exec(interpreter, [...flags, file], {
        env,
        cwd: this.work,
        timeout: EXEC_TIMEOUT_MS,
        maxBuffer: 8 << 20,
      })
      return this.clean(stdout || stderr || '(no output)').slice(0, 40_000)
    } catch (e: any) {
      if (e?.code === 'ENOENT')
        throw new Error(
          `interpreter "${interpreter}" is not installed — install it with bash, or write the tool for one that is`,
        )
      // A failure must name its cause — a silent fault sends the machine
      // debugging phantoms. Say how it died (timeout, signal, exit code) and
      // show whatever it managed to print on either stream before dying.
      const why = e?.killed
        ? `killed after the ${EXEC_TIMEOUT_MS / 1000}s budget — the process hung or overran it`
        : e?.signal
          ? `killed by signal ${e.signal}`
          : `exit code ${e?.code ?? '?'}`
      const said = [e?.stdout, e?.stderr].filter(Boolean).join('\n---\n').trim()
      throw new Error(
        this.clean(`${why}${said ? `\n${said}` : ' — the process produced no output at all'}`).slice(
          0,
          8_000,
        ),
      )
    }
  }

  async load(path: string): Promise<{ data: string; size: number; media?: string; name?: string }> {
    const full = this.resolve(path)
    const size = statSync(full).size
    if (size > DMA_LIMIT) throw new Error(`${path}: ${size} bytes is over the ${DMA_LIMIT} byte put limit`)
    const buf = readFileSync(full)
    // The display name and the media type are what a path implies — the
    // filesystem's knowledge, reported here, never parsed by the core.
    return {
      data: buf.toString('base64'),
      size: buf.length,
      media: MEDIA[extname(full).slice(1).toLowerCase()],
      name: basename(full),
    }
  }

  async store(path: string, data: string): Promise<number> {
    const full = this.resolve(path)
    mkdirSync(dirname(full), { recursive: true })
    const buf = Buffer.from(data, 'base64')
    writeFileSync(full, buf)
    return buf.length
  }

  private resolve(path: string): string {
    return isAbsolute(path) ? path : join(this.work, path)
  }

  /** Host paths confuse the model and leak the machine's own layout. */
  private clean(text: string): string {
    return text.split(this.bin + '/').join('').split(this.work + '/').join('')
  }
}
