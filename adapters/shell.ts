import { spawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, extname, isAbsolute, join } from 'node:path'

import type { Args, Peripheral, Pipe, PipeIO } from '../core/ports.ts'

/**
 * Raw stream bytes settle into a chunk when the process goes quiet for
 * this long — the same move a speech adapter makes settling utterances:
 * the tape records settled meaning, never keystrokes.
 */
const SETTLE_MS = 300

/** A chunk flushes early past this size, so one block stays block-sized. */
const CHUNK_CAP = 32_768

/** in/out move at most this many raw bytes in one block. */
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
 * The peripheral classical computer: opens a code body (a #! script) as a
 * process — the pipe. stdout and stderr interleave in arrival order (what
 * a terminal shows) and settle into chunks; stdin is the write end; the
 * end of the process reports its exit code, or the cause when it never
 * ran or was killed. Params arrive the classical way — `--key value`
 * argv pairs — and stand in the environment as well, plain and
 * upper-cased. Output is scrubbed of the machine's own host paths — its
 * one secret; credential redaction is the core's duty, applied at the
 * boundary where text becomes a block.
 */
export class ShellPeripheral implements Peripheral {
  private readonly bin: string
  private readonly work: string

  constructor(root: string = join(process.cwd(), '.berry')) {
    this.bin = join(root, 'bin')
    this.work = join(root, 'work')
  }

  open(tool: string, script: string, args: Args, io: PipeIO): Pipe {
    mkdirSync(this.bin, { recursive: true })
    mkdirSync(this.work, { recursive: true })

    // The script file wears the run's OWN name — identity from our system,
    // never a digest mint: a traceback then names an address the tape
    // resolves (`File "tg_poll"` → sys_read("tg_poll") answers), instead of
    // a foreign `tg_poll-0ac21b4b` no gesture knows. A revised body swaps
    // in by atomic rename — an interpreter already running keeps the inode
    // it opened — and an unchanged body writes nothing, so parallel calls
    // of the same tool never race. Between two revisions the newest body
    // wins the path: names late-bind, on disk as on the tape.
    const text = script.replace(/\r\n/g, '\n')
    const file = join(this.bin, tool.replace(/[^\w.-]/g, '_'))
    let same = false
    try {
      same = readFileSync(file, 'utf8') === text
    } catch {}
    if (!same) {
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

    // Args ride the CLASSICAL path — the one every model's priors are
    // trained on. Named args (an object): each becomes a `--key value`
    // argv pair, in emission order, values as given (non-strings as
    // JSON), and the same values stand in the environment as well — argv
    // is a call's parameters, env is where config and secrets canonically
    // live (and never show in ps). One source, one projection, the two
    // vectors of the same execve: an argparse CLI and an $UPPER reader
    // are both fed. A bare string or an array is POSITIONAL — `tool "the
    // words"` — the other half of the same canon.
    const asStr = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v))
    const argv: string[] = []
    const env: NodeJS.ProcessEnv = { ...process.env }
    if (typeof args === 'string') argv.push(args)
    else if (Array.isArray(args)) argv.push(...args.map(asStr))
    else
      for (const [k, v] of Object.entries(args)) {
        const value = asStr(v)
        argv.push(`--${k}`, value)
        env[k] = value
        // The uppercase alias must never clobber an inherited system variable:
        // a param named "path" would overwrite PATH and break interpreter
        // resolution for this and every following run.
        const upper = k.toUpperCase()
        if (upper === k || !(upper in process.env)) env[upper] = value
      }

    // detached makes the interpreter a process-group leader, so the kill
    // can reach the WHOLE group: the script's own children inherit the
    // pipe, and a survivor would keep the stream open past the corpse —
    // a killed flood that keeps flooding.
    const child = spawn(interpreter, [...flags, file, ...argv], {
      env,
      cwd: this.work,
      detached: true,
    })
    child.stdin?.on('error', () => {}) // a closed stdin refuses writes; not the machine's fault

    // The settle policy: buffer both streams interleaved, flush a chunk on
    // quiet or on the size cap, always flush at the end. A one-shot command
    // whose output and exit arrive together lands as one chunk with no
    // added latency — the flush at close outruns the quiet timer. Each
    // stream decodes through its OWN StringDecoder: a multi-byte character
    // split across pipe chunks must never land as U+FFFD on the
    // append-only tape — a per-event toString would corrupt it forever.
    const outDec = new StringDecoder('utf8')
    const errDec = new StringDecoder('utf8')
    let buf = ''
    let timer: ReturnType<typeof setTimeout> | undefined
    let done = false
    const flush = () => {
      if (timer) clearTimeout(timer)
      timer = undefined
      if (!buf) return
      const out = buf
      buf = ''
      io.chunk(this.clean(out))
    }
    const push = (text: string) => {
      if (done) return
      buf += text
      if (buf.length >= CHUNK_CAP) return flush()
      if (timer) clearTimeout(timer)
      timer = setTimeout(flush, SETTLE_MS)
    }
    child.stdout?.on('data', (d: Buffer) => push(outDec.write(d)))
    child.stderr?.on('data', (d: Buffer) => push(errDec.write(d)))

    const finish = (code: number | null, cause?: string) => {
      if (done) return
      // A tail the decoders still hold is genuinely truncated bytes — the
      // process died mid-character; ending the decoders says so honestly.
      buf += outDec.end() + errDec.end()
      done = true
      flush()
      io.exit({ code, ...(cause ? { cause: this.clean(cause) } : {}) })
    }
    child.on('error', (e: NodeJS.ErrnoException) =>
      finish(
        null,
        e?.code === 'ENOENT'
          ? `interpreter "${interpreter}" is not installed — install it with bash, or write the tool for one that is`
          : String(e?.message ?? e),
      ),
    )
    // 'close' fires after both streams flushed — a chunk never trails its exit.
    child.on('close', (code, signal) =>
      finish(code, signal ? `killed by signal ${signal}` : undefined),
    )

    return {
      write: (t: string) => void child.stdin?.write(t),
      kill: () => {
        try {
          if (child.pid) process.kill(-child.pid, 'SIGKILL')
          else child.kill('SIGKILL')
        } catch {
          child.kill('SIGKILL')
        }
      },
    }
  }

  async load(path: string): Promise<{ data: string; size: number; media?: string; name?: string }> {
    const full = this.resolve(path)
    const size = statSync(full).size
    if (size > DMA_LIMIT) throw new Error(`${path}: ${size} bytes is over the ${DMA_LIMIT} byte sys_in limit`)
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
