import { spawn, spawnSync } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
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

import { SETTLE_MS, type Args, type Peripheral, type Pipe, type PipeIO } from '../core/ports.ts'

import { hostCredentials } from './env.ts'


/** A chunk flushes early past this size, so one block stays block-sized. */
const CHUNK_CAP = 32_768

/** in/out move at most this many raw bytes in one block. */
const DMA_LIMIT = 4 << 20

/**
 * THE WRITE-SCOPE: past the workshop, the filesystem is READ-ONLY for a
 * run — the grant law's projection onto the OS boundary, the same law
 * the constructed environment enforces: a run holds exactly what was
 * handed. The machine's own substance — the tape, the seed, the code —
 * is protected by NOT being handed: the tape's one-writer law becomes
 * mechanical, and a stray rm cannot reach past the workshop. /dev and
 * /tmp stay the host's (a tool writes /dev/null and shares /tmp today),
 * and the network is untouched — the machine's bread. Enforced through
 * bubblewrap where the host has it; a host without it runs bare as
 * ever, and the scope is stated in `how` only when it stands — never
 * claimed, never silently gone.
 */
let bwrap: boolean | undefined
const scopedRuns = (): boolean =>
  (bwrap ??= spawnSync('bwrap', ['--version'], { stdio: 'ignore' }).status === 0)

/** The one teaching for a missing interpreter — same words on every weather. */
const NO_INTERPRETER = (i: string) =>
  `interpreter "${i}" is not installed — install it with bash, or write the tool for one that is`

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
 * A flags tail, split the way a shell reads it: quotes group words,
 * whitespace separates — no expansions, no escapes; the peripheral is
 * not a shell, it only reads the dialect the string is written in.
 */
const shellSplit = (s: string): string[] => {
  const out: string[] = []
  let cur = ''
  let quoted = false
  let q: string | undefined
  for (const ch of s) {
    if (q) {
      if (ch === q) q = undefined
      else cur += ch
    } else if (ch === "'" || ch === '"') {
      q = ch
      quoted = true
    } else if (/\s/.test(ch)) {
      if (cur || quoted) out.push(cur)
      cur = ''
      quoted = false
    } else cur += ch
  }
  if (cur || quoted) out.push(cur)
  return out
}

/**
 * The peripheral classical computer: opens a code body (a #! script) as a
 * process — the pipe. stdout and stderr interleave in arrival order (what
 * a terminal shows) and settle into chunks; stdin is the write end; the
 * end of the process reports its exit code, or the cause when it never
 * ran or was killed. Params arrive the classical way — `--key value`
 * argv pairs — and stand in the environment as well, plain and
 * upper-cased. The environment is constructed, never inherited: a run
 * holds exactly what was handed. Output is scrubbed of the machine's
 * own host paths — its one secret; credential redaction is the core's
 * duty, applied at the boundary where text becomes a block.
 */
export class ShellPeripheral implements Peripheral {
  private readonly root: string
  private readonly bin: string
  private readonly work: string
  private readonly secrets?: () => Record<string, string>

  constructor(root: string = join(process.cwd(), '.berry'), secrets?: () => Record<string, string>) {
    this.root = root
    this.bin = join(root, 'bin')
    this.work = join(root, 'work')
    this.secrets = secrets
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
    // are both fed — and EACH VECTOR SPEAKS ITS OWN DIALECT: the flag
    // spells a multi-word key with hyphens (GNU, the convention argparse
    // authors write), the environment keeps the identifier spelling. A
    // JSON key and a CLI flag are one name in two dialects, and passing
    // the JSON spelling verbatim made every model-authored CLI mismatch
    // its own calls (the tg_send tape: "chat_id" met "--chat-id", two
    // identical usage-faults, and the tool grew an accept-both
    // workaround for the machine's own projection). A bare string or an
    // array is POSITIONAL — `tool "the words"` — the other half of the
    // same canon.
    const asStr = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v))
    const argv: string[] = []
    // The environment is CONSTRUCTED, never inherited — the grant law at
    // the execution layer: a run holds exactly what was handed. The host
    // shell's exported world (its sockets, its config, its unrelated
    // state) is authority nobody granted, and it stops at the port. The
    // basis is the interpreter's due: PATH resolves the shebang, HOME
    // and the locale and TERM are what CLI tools read.
    const env: NodeJS.ProcessEnv = {}
    for (const k of ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TERM'])
      if (process.env[k] !== undefined) env[k] = process.env[k]
    // Credentials ride from BOTH sources of the two-source law (env.ts):
    // first the host's, by the same name convention the redactor reads —
    // what redacts as [$NAME: …] must expand as $NAME in a run, or the
    // mask is a dead address and an honest model digs — so past the
    // basis, a run's environment is exactly redaction's domain: what
    // rides, redacts; what would not redact, does not ride.
    for (const [k, v] of Object.entries(hostCredentials())) env[k] = v
    // The home's WORKING reference: clean() masks the secret path as
    // $BERRY_HOME, and this is what makes the mask a live address — the
    // shell expands it, a script reads it from the environment, the
    // port's resolve reads it back. The redaction-mark move, for paths.
    env.BERRY_HOME = this.root
    // …then the machine's environment file, declaration outranking
    // convention: a declared secret stands as $NAME the way the mark
    // promises — env is where secrets canonically live (and never show
    // in ps), so a spawned daemon reads its token the same way a bash
    // one-liner does, and no value ever needs to travel through args
    // (the tg-bridge tape: a token passed as a positional landed raw on
    // the eternal record, and a wrapper file existed only to smuggle env
    // past the spawn).
    for (const [k, v] of Object.entries(this.secrets?.() ?? {})) env[k] = v
    // Everything above is the machine's own hand — an implicit uppercase
    // alias below never clobbers it.
    const held = new Set(Object.keys(env))
    // The WHOLE args value stands in $ARGS as one JSON string — the
    // "hand me the args as JSON" convention models also write for. It
    // rides the environment because argv cannot carry both dialects at
    // once: a JSON positional breaks every argparse tool. Outside the
    // held set, so an explicit arg named "args" outranks it.
    env.ARGS = JSON.stringify(args)
    // A bare string is the ask itself — ONE positional (`tool "the
    // words"`) — UNLESS it opens with "-": no ask starts with a dash,
    // and a string of flags is a command TAIL in every model's prior
    // (`args: "--offset-file ./x --poll-timeout 25"`). Handing that
    // tail to argparse as one positional is how bridges die at birth —
    // the tg-bridge tape: the tool grew a preprocess_argv() workaround
    // for the machine's own projection, and the "=" it split on glued
    // three flags into one value, so the offset file it polled for
    // never existed.
    if (typeof args === 'string') argv.push(...(args.startsWith('-') ? shellSplit(args) : [args]))
    else if (Array.isArray(args)) argv.push(...args.map(asStr))
    else
      for (const [k, v] of Object.entries(args)) {
        const value = asStr(v)
        argv.push(`--${k.replace(/_/g, '-')}`, value)
        env[k] = value
        // The uppercase alias must never clobber the machine's own hand: a
        // param named "path" would overwrite PATH and break interpreter
        // resolution, and one wearing a secret's name would swap the secret.
        const upper = k.toUpperCase()
        if (upper === k || !held.has(upper)) env[upper] = value
      }

    // The delivery, STATED for the record: a died run's fault quotes this
    // line, so a tool whose parser expects a different convention shows
    // the mismatch at the corpse — the model rewrites one side instead of
    // probing blind (the json-argv tape: three identical usage-faults,
    // two wrong guesses, an operator interrupt).
    const shown = (s: string) => JSON.stringify(s.length > 64 ? `${s.slice(0, 64)}…` : s)
    const delivered =
      typeof args === 'string'
        ? args.startsWith('-')
          ? `args arrived as a shell-split flags tail — argv: [${argv.map(shown).join(', ')}] — and whole in $ARGS as JSON`
          : `args arrived as one positional — argv: [${shown(args)}] — and whole in $ARGS as JSON`
        : Array.isArray(args)
          ? `args arrived as positionals — argv: [${argv.map(shown).join(', ')}] — and whole in $ARGS as JSON`
          : argv.length
            ? `args arrived as argv pairs [${argv.map(shown).join(', ')}], upper-cased in the environment, and whole in $ARGS as JSON`
            : 'no args arrived — argv past the script is empty, $ARGS = "{}"; the call\'s own JSON fields are the args — each key lands as a --flag with its value'
    // The scope rides `how` — quoted at the birth ack and at every died
    // fault, so the wall names itself at the exact point a write outside
    // the workshop dies: a statement instead of a detector. It names the
    // script's OWN directory as part of the read-only world, because
    // "write beside my own file" (Path(__file__).parent) is the deepest
    // prior a script-writer has, and a contract that only lists the
    // writable places lets that prior die as an unexplained EROFS the
    // model then theorizes around (the state-file tape: three bridge
    // revisions, a Read-only crash, and a confabulated bwrap theory —
    // while bash proved the workshop writable one block later).
    const scoped = scopedRuns()
    const how = scoped
      ? `${delivered}; writable: $BERRY_HOME/work (the cwd) and /tmp — the rest is read-only for this run, the script's own directory INCLUDED: state lands under the cwd or /tmp, never beside the script`
      : delivered

    // Under the scope the interpreter resolves HERE, never in bwrap's
    // exec: the miss must teach the same fault on every weather, and
    // bwrap's own execvp corpse names no mend.
    const found = interpreter.includes('/')
      ? existsSync(interpreter)
      : (env.PATH ?? '').split(':').some((p) => p && existsSync(join(p, interpreter)))
    if (scoped && !found) {
      queueMicrotask(() => io.exit({ code: null, cause: NO_INTERPRETER(interpreter) }))
      return { how, write: () => {}, kill: () => {} }
    }

    // detached makes the leader a process-group leader, so the kill can
    // reach the WHOLE group: the script's own children inherit the pipe,
    // and a survivor would keep the stream open past the corpse — a
    // killed flood that keeps flooding. Under the scope, bwrap is that
    // leader; pids stay the host's, so the group-kill reaches inside
    // unchanged. Mounts land in order, each later bind owning its
    // subtree: the world ro, the host's /dev and /tmp, then the home
    // EXPLICITLY ro — protection by omission is not compositional, and
    // a home nested under a handed subtree (a test machine under /tmp)
    // must never inherit its rw — then the workshop rw, carved back out
    // of the home. And THE RUN DIES WITH ITS MACHINE (--die-with-parent):
    // the register and resume() are the ONLY continuation — resume
    // re-opens the script, it never re-attaches — so a run outliving its
    // machine is an orphan twin the next life cannot see or kill by
    // name (the hostage tapes, twice in one morning: a wiped tape's
    // bridge survived the machine, held the bot's getUpdates, and the
    // fresh session's bridge died on 409 three times while the model
    // hunted webhooks and CLOSE-WAIT ghosts).
    const child = scoped
      ? spawn(
          'bwrap',
          [
            '--die-with-parent',
            '--ro-bind', '/', '/',
            '--dev-bind', '/dev', '/dev',
            '--bind', '/tmp', '/tmp',
            '--ro-bind', this.root, this.root,
            '--bind', this.work, this.work,
            interpreter, ...flags, file, ...argv,
          ],
          { env, cwd: this.work, detached: true },
        )
      : spawn(interpreter, [...flags, file, ...argv], {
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
      // The tape records settled MEANING — and a chunk whose decode
      // provably lost bytes (replacement-char soup: a PDF stream, gzip
      // pumped raw) carries none: the bytes are already gone, landing
      // the noise preserves nothing (the research tape: megabytes of
      // mojibake on the eternal record). Density is a STRUCTURAL signal
      // of decode failure, never content sniffing; real text stays.
      const bad = out.match(/�/g)?.length ?? 0
      const text =
        bad > 64 && bad * 8 > out.length
          ? `[${out.length} chars of undecodable binary output dropped — the pipe carries text; write binary to a file and move it with sys_in/sys_out]`
          : out
      io.chunk(this.clean(text))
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
        e?.code === 'ENOENT' ? NO_INTERPRETER(interpreter) : String(e?.message ?? e),
      ),
    )
    // THE EXIT IS THE COMPLETION SIGNAL, never the stream's EOF alone: a
    // background survivor that inherits the pipe (the subshell of a
    // compound `cd … && nohup … &` job waiting on its daemon) keeps the
    // stream open past the exit, and reading 'close' alone once hung a
    // two-second command to the full sync budget — then the degraded
    // line's group-kill shot the innocent daemon (the tg-in tape). On
    // exit, one settle window of grace lets an honest close flush its
    // tail; past it the pipe is provably held by survivors: they die
    // with the group — one call, one lifetime — and the ending SAYS so,
    // teaching the lawful daemon gesture at the exact point of failure.
    let grace: ReturnType<typeof setTimeout> | undefined
    child.on('exit', (code, signal) => {
      grace = setTimeout(() => {
        try {
          if (child.pid) process.kill(-child.pid, 'SIGKILL')
        } catch {
          /* the group is already gone — the close raced the grace */
        }
        const survivors =
          'the command exited, but a process it left behind still held its output pipe — killed with the group: a daemon does not outlive a one-shot call; it belongs on its own line — sys_spawn runs code detached and leashed'
        finish(
          code,
          signal
            ? `killed by signal ${signal}; ${survivors}`
            : code === 0
              ? survivors
              : `exit code ${code}; ${survivors}`,
        )
      }, SETTLE_MS)
    })
    // 'close' fires after both streams flushed — a chunk never trails its exit.
    child.on('close', (code, signal) => {
      if (grace) clearTimeout(grace)
      finish(code, signal ? `killed by signal ${signal}` : undefined)
    })

    return {
      how,
      pid: child.pid,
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
    let size: number
    try {
      size = statSync(full).size
    } catch {
      // The miss states the world: a bare ENOENT with the guessed path
      // sent a model disk-scanning for its own file (the lost-file tape:
      // find / ate the sync budget and left a zombie line).
      throw new Error(
        `nothing at "${path}" — a relative path resolves in the workshop ($BERRY_HOME/work), the cwd every call shares; ls with bash to see what stands there`,
      )
    }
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
    // The port reads the dialect it speaks: clean() masks the home as
    // $BERRY_HOME, so an address quoted back from any output must land
    // where it pointed.
    if (path === '$BERRY_HOME') return this.root
    if (path.startsWith('$BERRY_HOME/')) return join(this.root, path.slice('$BERRY_HOME/'.length))
    return isAbsolute(path) ? path : join(this.work, path)
  }

  /**
   * Host paths confuse the model and leak the machine's own layout — and
   * they leak in more shapes than a file prefix: a bare `pwd`, a $PWD in
   * a probe's JSON (the probe tape: the home path landed on the eternal
   * tape verbatim past a slash-suffixed match). Specific prefixes first
   * (a traceback names files workshop-relative — the canonical address);
   * a bare directory masks as $BERRY_HOME — never `~`, which the shell
   * expands to the WRONG home — and $BERRY_HOME stands in every call's
   * environment, so the mask is a working address in bash, in a script,
   * and at the port alike.
   */
  private clean(text: string): string {
    return text
      .split(this.bin + '/')
      .join('')
      .split(this.work + '/')
      .join('')
      .split(this.work)
      .join('$BERRY_HOME/work')
      .split(this.root + '/')
      .join('$BERRY_HOME/')
      .split(this.root)
      .join('$BERRY_HOME')
  }
}
