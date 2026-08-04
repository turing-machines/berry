import type { Block, Hash } from './block.ts'
import { fromBase64, toBase64, utf8Decode, utf8Encode } from './bytes.ts'
import { fault } from './fault.ts'
import { SYSTOOLS } from './genesis.ts'
import { binding, closes, foldImage, resolve } from './image.ts'
import type { BlobStore, Peripheral, Redactor, SecretStore } from './ports.ts'
import { REDACTION_WINDOW, redactionMark, secretReference } from './protocol.ts'
import { Branch, type Tape } from './tape.ts'
import { glimpse, spoken, stringify, tryParse, type Budgets } from './view.ts'

/**
 * The systool gestures: how each of the machine's own operations acts and
 * what its ack states. This module hides ONE decision — the gesture
 * vocabulary and its ack formats. Invariant: an ack states what the fold
 * (or the next read) will see — a clearing says cleared, a binding shows a
 * glimpse of what stands at the address, liveness is stated on every line
 * read. One gesture, sys_spawn, is the birth act of stepped lines and processes
 * and lives with the machine that steps them; dispatch routes it there.
 */

/**
 * The systools: the operations no model can perform for itself. The core
 * holds only their implementations — their interfaces are ordinary cells
 * (genesis seeds them, without an entry point), so an image that lacks the
 * cell lacks the systool: visible, revocable, equipped per agent like anything
 * else. The name set IS the seeded declarations' keys — one list by
 * construction, never two statements pinned by a witness: dispatch owns
 * the behavior, genesis owns the names and interfaces.
 */
export const SYSTOOL_NAMES: ReadonlySet<string> = new Set(Object.keys(SYSTOOLS))

/**
 * The environment variable a secret/ key names, read charitably: models
 * write secret/TELEGRAM_BOT_TOKEN and secret/telegram-bot-token alike,
 * and a refusal whose recovery is mechanical (fix the case, swap a dash)
 * is a refusal the machine absorbs — every spelling lands on the one
 * canonical $NAME. Empty after cleaning means no name at all.
 */
export const envName = (s: string): string =>
  s
    .trim()
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase()

/**
 * The secret gesture's ONE value reader — dispatch (masking the call
 * block before it lands) and the gesture (moving the value into the
 * environment) must read the same shape, or the mask and the store
 * diverge. null, "" and a provider-forced {} are the clearing — the
 * shapes a provider forces when the model means nothing; any other
 * value is the literal secret — never parsed, a token that happens to
 * look like JSON is still a token.
 */
export const secretValue = (v: unknown): string | null =>
  v == null ||
  v === '' ||
  (typeof v === 'object' && !Array.isArray(v) && Object.keys(v as object).length === 0)
    ? null
    : typeof v === 'string'
      ? v
      : JSON.stringify(v)

/**
 * What the gestures need of the machine — the waist, stated here and
 * COUNTED: fourteen members. Every addition must name the gesture that
 * cannot act without it — this seam is where "one more small thing"
 * knocks first, and the count is the tripwire.
 */
export type Sys = {
  tape: Tape
  blobs: BlobStore
  peripheral: Peripheral
  redact: Redactor
  budgets: Budgets
  /** Where sys_set("secret/…") moves a value — off the tape; absent, no environment is mounted. */
  secrets?: SecretStore
  /** The reset vector's name — the one line no gesture may ever end. */
  root: string
  /** Reading a data block refocuses the READER's eye — the eye owns the set. */
  focus(branch: Branch): Set<Hash>
  /** A block landed on a stepped line wakes it; an unstepped name no-ops. */
  wake(line: string): void
  /** End a line: a stepped one closes behind its mailbox; a process is killed. */
  end(line: string): void
  /** Whether the machine steps this line — derived from the tape, never a table. */
  stepped(line: string): boolean
  /** Whether a live process runs on this line — its stdin reachable by sys_out. */
  running(line: string): boolean
  /** The step's own "I am done": the loop stops stepping after this batch. */
  done(branch: Branch): void
  /**
   * The bare gesture's ONE question — what the line's mail stands as:
   * an unanswered ask (open), covered mail with this turn's own words
   * already laid (spoke), covered mail a standing reply may ratify
   * (covered), or nothing at all (none). Three waist members once
   * answered this — one decision, one question.
   */
  ratify(branch: Branch): 'open' | 'spoke' | 'covered' | 'none'
}

/**
 * A block's face in a read: address, type, author — and its parents, the
 * edges an audit walks. A result's second parent is the callee's tip, so
 * the call topology is readable from inside, not only from a display.
 */
const header = (b: Block): string =>
  `[${b.hash} ${b.type} by ${b.by}${b.parents.length ? ` ← ${b.parents.join(' ')}` : ''}]`

// The glimpse — a block's face in an ack — lives in view.ts now: the
// birth acks (spawn.ts) state it too, and one reader serves them all.

/** Data blocks hold a reference; read shows the text behind it, or the size. */
function showData(sys: Sys, b: Block): string {
  const { blob, size, media } = b.payload as { blob?: string; size?: number; media?: string }
  const head = `${header(b)} ${size ?? '?'} bytes${media ? ` (${media})` : ''}`
  const data = sys.blobs.load(String(blob ?? ''))
  if (data === undefined) return `${head} — blob missing`
  const text = utf8Decode(fromBase64(data))
  // Blob bytes are stored bit-exact, but decoded text is about to become
  // a block — the one core path where foreign text enters the tape. Never
  // clipped here: read's own paging bounds the result, and a pre-clip
  // would leave the tail of a long blob unreachable by any gesture.
  return text !== null
    ? `${head}\n${sys.redact(text)}`
    : `${head} — binary; sys_out(at, to) writes it out to the peripheral`
}

/**
 * The revision seam at the RUN. The sys_in ack notes a stale binding at
 * the NEXT ingest — but the doomed path never ingests again: it edits the
 * peripheral file, then runs the tape bytes (the tg-bridge tape:
 * bridge.py edited after its ingest, the binding silently on the pre-edit
 * bytes, both spawns running a script that could never write the file the
 * spawner then probed four turns for — the session died on a wrong cwd
 * guess). So the acts that RUN or ARM tape bytes — sys_spawn, sys_set
 * with an address — re-read the ingest's recorded source and state a
 * divergence AT the act. A statement, never an act: a name moves by
 * sys_ref alone; a vanished source is no divergence — the tape's copy is
 * simply the only one.
 */
export async function freshNote(
  tape: Tape,
  blobs: BlobStore,
  peripheral: Peripheral,
  at: Hash,
): Promise<string> {
  const b = tape.get(at)
  if (b?.type !== 'data') return ''
  const { blob, from } = b.payload as { blob?: unknown; from?: unknown }
  if (typeof from !== 'string' || !from) return ''
  try {
    const now = await peripheral.load(from)
    const then = blobs.load(String(blob ?? ''))
    if (then !== undefined && now.data !== then)
      return `. NOTE: "${from}" on the peripheral has changed since this ingest — the OLD bytes are what runs; sys_in(from: "${from}") then a bare sys_ref re-binds the name to the revision`
  } catch {
    // Nothing at the source address anymore: no divergence to state.
  }
  return ''
}

/** The five synchronous gestures, dispatched by name. */
export async function systool(
  sys: Sys,
  name: string,
  args: any,
  branch: Branch,
  by: string,
): Promise<string> {
  const { tape } = sys

  if (name === 'sys_set') {
    // A cell is a key and a value — no shape is enforced on either side
    // of it: the fold reads what it understands, a badly written value
    // makes a badly declared tool, and that is its author's own error.
    if (typeof args.key !== 'string' || !args.key)
      fault('sys_set needs "key" — a path like "tools/<name>" or "system/<name>"')
    // A key that is a LINE or a durable NAME would lay a cell resolution
    // never reads — names answer first — while the ack claimed effect
    // (the clear-and-rewrite tape: two dead "text/..." cells and the ref
    // untouched). The mistaken act has a fixed shape; refuse at the cause
    // and name the lawful amendment.
    if (tape.heads.has(args.key))
      fault(
        `"${args.key}" is a line — its head moves only by its line's own steps; there is no cell here to set`,
      )
    if (tape.names.has(args.key))
      fault(
        `"${args.key}" is a durable NAME, not a cell — a name re-binds by sys_ref(name, at); a cell at this key would be shadowed by the name and never read`,
      )
    // THE ENVIRONMENT'S DOOR: a secret's VALUE moves off the tape, and the
    // tape keeps only the mark. The machine masked the call block before
    // it landed (dispatch reads the same shape); this side stores the
    // value and lands the cell — the name's existence is tape content,
    // the value never is. Without this door a mid-life credential had no
    // way in at all: the window law knew only the host environment, and a
    // token the operator pasted landed raw six times while a wrapper file
    // existed only to smuggle it into a spawn (the tg-bridge tape).
    if (args.key.startsWith('secret/')) {
      const name = envName(args.key.slice('secret/'.length))
      if (!name)
        fault(`"${args.key}" names no environment variable — secret/<NAME>: letters, digits, underscores`)
      if (!sys.secrets)
        fault(
          'this machine mounts no environment — there is nowhere off the tape for a secret value to live; the operator wires secrets.env',
        )
      if (args.at != null && String(args.at) !== '')
        fault(
          'a secret enters by VALUE, never by address — a block on the tape is already public and can never become secret; pass value: "…" and the machine moves it into the environment before anything lands',
        )
      const value = secretValue(args.value)
      if (value === null) {
        sys.secrets.clear(name)
        branch.append('set', { key: args.key, value: null }, by)
        return `cleared ${args.key} — $${name} no longer stands in any call's environment`
      }
      // A REFERENCE IS NEVER A VALUE: a model that met a scrubbed paste
      // holds only the mark, and registering what the mark names would
      // store the reference's own spelling — clobbering the live
      // variable in every call's environment and turning the redactor
      // on the name itself (the self-poisoned tg tape). Refuse at the
      // door; the mark it copied is PROOF there is nothing to register.
      const ref = secretReference(value)
      if (ref)
        fault(
          `"${value.trim().slice(0, 60)}" is a REFERENCE, never the secret itself. A mark is proof the live value already rides the environment: $${ref} expands in every call and every spawned process — there is nothing to register, prove it by USING $${ref} in a call. Registering the reference would clobber the live value with its own ${value.length} dead chars. Only if nothing stands behind $${ref} is there anything to do: pass the secret's literal value.`,
        )
      sys.secrets.set(name, value)
      branch.append('set', { key: args.key, value: redactionMark(name, value.length) }, by)
      // Below the redaction window a value is unscrubable by design —
      // stated at the act, not discovered at the leak.
      const short =
        value.length < REDACTION_WINDOW
          ? ` NOTE: the value is shorter than the redaction window — if it is ever printed, nothing can scrub it`
          : ''
      // The ack is the epistemic anchor a stateless reader keeps: it
      // COUNTS what was taken and names the only proof there is — use.
      // Without it, the masked args of this very call read as "a
      // placeholder was passed" and the model asks for a re-paste (the
      // re-paste tape); a secret can never be verified by sight, because
      // a printed value and a printed nothing would look the same.
      return `${args.key} → the environment: took ${value.length} chars off the record; $${name} stands in every call and every spawned process (bash reads $${name}, a script reads it from its environment). Every printed window of the value lands as a mark counting the chars that stood there — a mark is PROOF the live value flowed, never a placeholder. Prove the secret by USING $${name} in a call; it cannot be seen again.${short}`
    }
    const raw = typeof args.value === 'string' ? tryParse(args.value) : (args.value ?? null)
    // Providers force "value" to be an object, so a model that means null
    // can only say {} — and a model that means "no value, just the
    // address" says "" (the ghost tape: a re-share said value: "" beside
    // at: "tools/bash", and read as standing, the empty string ate the
    // schema and un-granted the cell). Both shapes are the absence they
    // intend.
    const value =
      raw === '' ||
      (raw && typeof raw === 'object' && !Array.isArray(raw) && Object.keys(raw).length === 0)
        ? null
        : raw
    // The entry point rides in the payload AS GIVEN: a durable name
    // follows its ref at every call — re-binding upgrades the tool — a
    // hash pins one text forever. The merge's second parent records
    // what the address resolved to at this moment: provenance, and the
    // proof it resolved at all.
    let at: Hash | undefined
    if (args.at != null && String(args.at) !== '') {
      at = resolve(tape, String(args.at), branch.tip)
      // The fault names the mending act: the address models reach for
      // first is a FILE they just wrote — a peripheral name, not a tape
      // one — and the way in has a fixed shape.
      if (!at)
        fault(
          `nothing named "${args.at}" to attach — pass a durable name or a block hash. ` +
            `A file on the peripheral is not on the tape: sys_in(from: "${args.at}") brings ` +
            'it in, a bare sys_ref names it, then attach that name.',
        )
    }
    const payload = { key: args.key, value, ...(at ? { at: String(args.at) } : {}) }
    const b = at ? branch.merge('set', payload, by, at) : branch.append('set', payload, by)
    // The reply states what the fold will see: bare of value AND address
    // is a clearing; an address alone lays a live bare link — and a cell
    // with an entry point states what stands at it, the binding-ack law.
    if (value === null && !at) return `cleared ${args.key}`
    // A system/ cell is LAW, not storage: its text joins the line's own
    // standing prompt from the very next step — a consequence the bare
    // "key → hash" ack hid (the stray-law tape: a model parked a filename
    // in system/tg_bridge while hunting for a way to run it, and junk
    // stood in its own law from then on, unnoticed).
    const law = args.key.startsWith('system/')
      ? ` — this text now stands in this line's own LAW: every following step carries it as standing prompt; sys_set(key, {}) removes it`
      : ''
    // Arming a cell with tape bytes is a RUN promise — the seam speaks
    // here too, or a tool attached over a moved-on file lies from birth.
    const seam = at ? await freshNote(tape, sys.blobs, sys.peripheral, at) : ''
    return at
      ? `${args.key} → ${b.hash} — at "${args.at}": ${glimpse(tape, at)}${law}${seam}`
      : `${args.key} → ${b.hash}${law}`
  }

  if (name === 'sys_ref') {
    if (typeof args.name !== 'string' || !args.name)
      fault('sys_ref needs "name" — the durable name to bind')
    // A line's head is not a name: it moves only by the line's own steps.
    // The gesture "bind a name" cannot express "move a line" — refused at
    // the gesture, so hijacking a running line is unrepresentable.
    if (tape.heads.has(args.name))
      fault(`"${args.name}" is a line — a head moves only by its line's own steps; choose another name`)
    // The mirror of sys_set's refusal: a NEW name over a live cell's key
    // would shadow the cell — resolution answers names first — while the
    // ack claimed a clean bind. An already-bound name re-binds freely:
    // that shadow, if any, is standing law.
    if (!tape.names.has(args.name)) {
      const hit = resolve(tape, args.name, branch.tip)
      const cell = hit ? tape.get(hit) : undefined
      if (cell?.type === 'set' && (cell.payload as { key?: unknown })?.key === args.name)
        fault(
          `"${args.name}" is a live cell's key — a name here would shadow the cell and it would never be read again; a cell amends by sys_set("${args.name}", …), or choose another name`,
        )
    }
    let at: Hash | undefined
    if (args.at != null && String(args.at) !== '') {
      // An explicit target that does not resolve is a mistake to surface,
      // never something to paper over with a guess.
      at = resolve(tape, String(args.at), branch.tip)
      if (!at)
        fault(
          `nothing named "${args.at}" — pass a durable name, a cell key, or a block hash; ` +
            'omit "at" to name the newest block you produced. A file on the peripheral is ' +
            `not on the tape: sys_in(from: "${args.at}") brings it in first.`,
        )
    } else {
      // The intent of a bare ref is "name what I just produced" — and the
      // artifact is a data block when it was just brought in, not the message
      // announcing it. Content blocks only: calls and results are the
      // calling convention's plumbing, never the referent — no content
      // yet is a loud fault, never a bind to the plumbing.
      for (const b of tape.chain(branch.tip)) {
        if ((b.type === 'assistant' || b.type === 'data') && b.by === by) {
          at = b.hash
          break
        }
      }
      if (!at) fault('nothing to name yet — say the content or sys_in it first; a bare sys_ref names it')
    }
    branch.append('ref', { name: args.name, at }, by)
    return `${args.name} → ${at} — ${glimpse(tape, at)}`
  }

  if (name === 'sys_read') {
    const given = String(args.at ?? '')
    const hash = resolve(tape, given, branch.tip)
    if (hash && tape.get(hash)?.type === 'data') sys.focus(branch).add(hash)
    if (!hash) {
      // A systool is callable but is not tape content — say so, or the model
      // concludes the systool does not exist at all.
      if (SYSTOOL_NAMES.has(String(args.at)))
        fault(
          `"${args.at}" is a systool — part of the machine, not tape content. It is always callable; there is nothing to read.`,
        )
      const img = foldImage(tape, branch.tip)
      fault(
        `nothing named "${args.at}". Known names: ${
          [...tape.names.keys(), ...tape.heads.keys(), ...Object.keys(img.tools)].join(', ') || '(none)'
        }. The systools (${[...SYSTOOL_NAMES].join(', ')}) are always callable.`,
      )
    }
    // Liveness is a fact the machine STATES wherever the model looks — a
    // closed line must never read like a running one: the closing ref is
    // the tip's child, invisible to a backward walk, so without this
    // line a reader waiting on a finished run would wait forever. The
    // closing act's signature is structural — closes(), the one liveness
    // reader every projection shares. The hint states the LAW, never an
    // invitation to poll: blocks land at the act and a delivery wakes its
    // target, so a re-read inside the same turn shows nothing sooner.
    let status = ''
    if (sys.stepped(given)) {
      status = `[line "${given}" is LIVE — the machine steps it: blocks landing on its line wake it, and its replies arrive as messages; WAITING IS ENDING YOUR TURN — never re-read in a loop]`
    } else if (sys.running(given)) {
      status = `[line "${given}" is LIVE — a process runs on it: sys_out(at, to: "${given}") writes into its stdin, each settled answer delivers as a message, and its exit delivers and closes the line; WAITING IS ENDING YOUR TURN — never re-read in a loop]`
    } else if (tape.heads.has(given)) {
      status = `[line "${given}" is LIVE — it may still advance, and its delivery will arrive as a message; a re-read in this same turn shows nothing sooner]`
    } else if (tape.names.has(given)) {
      const bound = binding(tape, given)
      const b = bound ? tape.get(bound) : undefined
      if (b && closes(b) === given)
        status = `[line "${given}" is CLOSED — it ended and will never advance; nothing further will arrive from it]`
    }
    const out: string[] = []
    const depth = Math.max(0, Number(args.depth ?? 0))
    let i = 0
    for (const b of tape.chain(hash)) {
      if (i++ > depth) break
      out.push(b.type === 'data' ? showData(sys, b) : `${header(b)}\n${stringify(b.payload)}`)
    }
    // Paged: the page, not the block, is what must fit the window — read
    // is the one gesture that reaches any length, so nothing is clipped
    // before paging: however long the content, every page of it exists.
    // The hint carries the whole question — and PINS it by hash: a name
    // resolves to a moving head, and page two of a moving walk is a
    // different walk. The name stays the way to a fresh look.
    // The whole page passes the boundary redactor: read reaches ANY block,
    // including one whose raw value landed before its secret was declared
    // (the paste precedes the declaration, always) — the projection is
    // the boundary that remains on an append-only tape.
    const whole = sys.redact((status ? [status, ...out] : out).join('\n\n'))
    // "from" pages by char offset — and a model that wants a SECTION
    // says its words ("from": "TO MAKE AN AGENT"): a non-numeric from
    // ANCHORS the page where those words stand. Words standing nowhere
    // are a plain statement — a silent "(empty)" over a living block
    // read as "the section does not exist" and sent a model through
    // recall and three blind page walks for a heading one anchor away.
    let from = 0
    if (args.from != null && args.from !== '') {
      const n = Number(args.from)
      if (Number.isFinite(n)) from = Math.max(0, n)
      else {
        const anchor = whole.indexOf(String(args.from))
        if (anchor === -1)
          return `"${String(args.from)}" occurs nowhere in this content (${whole.length} chars) — "from" pages by char offset, or by the words the page should open at`
        from = anchor
      }
    }
    const page = Math.max(1, sys.budgets.block - 200)
    const slice = whole.slice(from, from + page)
    return from + page < whole.length
      ? `${slice}\n… [${whole.length - from - page} chars left — sys_read("${hash}", {${
          depth ? `depth: ${depth}, ` : ''
        }from: ${from + page}}) continues]`
      : slice || '(empty)'
  }

  if (name === 'sys_kill') {
    // Death is an act, never a shape: a reply without calls ends a TURN;
    // this gesture ends a LIFE. It wears the KILL's name because a name
    // is a magnet: the act was once called *end*, and every model's
    // end-of-turn prior reached for it at every farewell (the gesture-tax
    // tapes: seventeen bare ends in one run) — no prior finishes a reply
    // with "kill", and Unix taught every model what kill(name) does. The
    // reader stays charitable for the stray reach: BARE, the gesture says
    // "I am done" — an endable line ends its life (the close runs behind
    // its mailbox, the closing ref binds the name to the newest reply,
    // the head retires); a called tool ends its call alone; the root —
    // wiring, not content — has no life to end and NO TURN TO TERMINATE:
    // its bare gesture is only the ratification of covered mail, the one
    // silence a processor that cannot emit an empty completion can still
    // say (the mute-ratify tape: four no-op bash calls and a delivered
    // monologue about "answering with silence", for want of a sayable
    // act). The silence law holds in gesture form too: done-ness never
    // buries an ask — and with nothing to ratify the gesture is a no-op
    // that TEACHES instead of ending the turn: rewarding it acked every
    // farewell as "done" and trained a terminator no law has.
    if (args.name == null || args.name === '') {
      const line = branch.name
      if (line === sys.root) {
        const state = sys.ratify(branch)
        if (state === 'open')
          return (
            'nothing killed: the mail below still stands unanswered, and done-ness never buries ' +
            'an ask — answer it now; once a reply of yours stands over the mail, this same bare ' +
            'gesture ratifies it. The root line itself is the machine and never dies.'
          )
        // The gesture IS the empty reply, in sayable form — lawful exactly
        // where the empty reply would ratify: covered mail stands, and this
        // turn laid no words of its own (the mute-ratify tape). Anywhere
        // else it is the end-of-turn prior reaching for a terminator, and a
        // terminator must never be REWARDED: the old ack said "read as:
        // done — this turn ends here" and ended the turn — the machine
        // itself taught the habit of a bare kill as every farewell (the
        // terminator tapes). Now the ack teaches, the turn runs on, and
        // the reply — or nothing more — ends it by itself.
        if (state === 'covered') {
          sys.done(branch)
          return 'RATIFIED — the standing reply stays the one answer: nothing new lands, the covered mail is consumed. The root line lives on.'
        }
        return (
          'nothing killed, nothing to ratify — ' +
          (state === 'spoke'
            ? 'the reply you laid this turn already answers the mail and stands on its own. '
            : 'no covered mail stands. ') +
          'A turn is NEVER ended by a gesture: a reply without tool calls is the ending, all by ' +
          'itself. Drop the habit — bare sys_kill is only the ratification of mail an EARLIER ' +
          'reply of yours already covers, said when you have nothing new to say (the [mail] ' +
          'vector names that moment). This call changed nothing.'
        )
      }
      if (!line || by !== line) {
        // A called tool's step: its "done" ends the call — the reply
        // already laid merges back to the caller as the result.
        sys.done(branch)
        return 'done — this call ends here; the reply already laid merges back to the caller as its result.'
      }
      sys.end(line)
      sys.done(branch)
      return `ending — this turn is line "${line}"'s last: the final reply still delivers, then the line closes and its name binds the finished work`
    }
    const target = String(args.name)
    if (target === sys.root)
      fault(
        `"${target}" is the machine's reset vector — wiring, not content: no gesture ends it; powering the machine off is the operator's act`,
      )
    if (sys.running(target)) {
      sys.end(target)
      return `killed "${target}" — the process dies; its exit delivers and the line closes, its name binding the finished work`
    }
    if (!sys.stepped(target)) {
      // A death already done is the intent fulfilled: idempotent acks,
      // never faults a model would only retry.
      if (tape.heads.has(target))
        return `"${target}" is already ending — its line closes behind its mailbox; nothing further will arrive from it`
      const bound = binding(tape, target)
      const b = bound ? tape.get(bound) : undefined
      if (b && closes(b) === target)
        return `"${target}" already ended — its line is closed and its name binds the finished work, readable by name`
      fault(
        `nothing alive is named "${target}" — stepped now: ${
          [...tape.heads.keys()].filter((n) => sys.stepped(n)).join(', ') || '(none)'
        }; processes running: ${[...tape.runs.keys()].join(', ') || '(none)'}.`,
      )
    }
    sys.end(target)
    return `killed "${target}" — its line closes and its name binds the finished work; the content stays on the tape, readable by name`
  }

  // in/out: the machine's port I/O — bytes cross between the peripheral
  // and the tape without passing through a model's context. The machine
  // knows blobs and opaque peripheral addresses — what an address names
  // (a file, a device) is the peripheral's own affair, and so is the
  // display name it reports. The tape block carries only a reference;
  // the bytes live in the blob store beside it.

  if (name === 'sys_in') {
    // sys_in moves bytes, period. Binding a name is ref's concept — one
    // mechanism per concept — and a bare ref right after names the data
    // just brought in.
    if (typeof args.from !== 'string' || !args.from)
      fault('sys_in needs "from" — a peripheral address. Your own text is already on the tape; sys_ref names it.')
    const loaded = await sys.peripheral.load(args.from)
    const { blob, size } = sys.blobs.save(loaded.data)
    const media = typeof args.media === 'string' && args.media ? args.media : loaded.media
    const payload: Record<string, unknown> = { blob, size }
    if (media) payload.media = media
    if (loaded.name) payload.name = loaded.name
    // The ingest records its source ADDRESS: provenance the revision seam
    // re-reads — sys_spawn and sys_set(at) compare the peripheral's
    // current bytes against this block's and state a divergence at the
    // act (freshNote), and this very gesture correlates repeat ingests by
    // it, exact where a display name is only a basename.
    payload.from = args.from
    const b = branch.append('data', payload, by)
    // An empty sys_in is total — an empty file is legal — but it is
    // almost always the wrong address; the smell is named at the cause.
    if (size === 0)
      return `0 bytes in → ${b.hash} — EMPTY: check the address; your own text never needs sys_in — a bare sys_ref names it`
    // The revision seam, STATED where it is cheap to state: a name still
    // bound to an older ingest of this same file is invisible until the
    // next call runs the old text (the fetch_url tape: the fix proven on
    // disk through bash, the table still running the stale revision, and
    // "fixed" claimed twice). A correlation makes only a NOTE, never an
    // act — a name moves by sys_ref alone.
    const stale = [...tape.names]
      .filter(([, at]) => {
        const prior = tape.get(at)
        return (
          prior?.type === 'data' &&
          (prior.payload as { from?: unknown })?.from === args.from &&
          (prior.payload as { blob?: unknown })?.blob !== blob
        )
      })
      .map(([n]) => n)
    const note = stale.length
      ? `. NOTE: ${stale.map((n) => `"${n}"`).join(', ')} still binds an older "${loaded.name ?? args.from}" — a bare sys_ref re-binds it to this revision`
      : ''
    return `${size} bytes in → ${b.hash} — sys_ref(name) binds a durable name to it${note}`
  }

  if (name === 'sys_out') {
    // ONE act, one source, read by SHAPE: "at" carries a block already on
    // the tape; "text" carries words that exist nowhere yet — the inline
    // clause of the anti-copy law (inline only for what exists nowhere
    // else), completed for the one gesture that lands content anywhere.
    // Before it, a model minting a nudge for another line took the file
    // detour: write_file → sys_in → sys_out, three gestures for one phrase.
    const words = typeof args.text === 'string' && args.text ? String(args.text) : undefined
    const addr = args.at != null && String(args.at) !== '' ? String(args.at) : undefined
    if (words !== undefined && addr !== undefined)
      fault('sys_out takes ONE source — "at" (a block on the tape) or "text" (new words) — never both')
    if (words === undefined && addr === undefined)
      // The ack invariant holds for faults too: state what was received. A
      // model that PASSED text: "" reads "needs a source" as a broken
      // button — it believes it passed one (the tg-bridge tape: an empty
      // write meant as a nudge); the empty case names its own mend.
      fault(
        args.text === ''
          ? 'sys_out with empty "text" says nothing — pass the words themselves; a line is never nudged by an empty write, and a process line ends by sys_kill(name)'
          : 'sys_out needs a source — "at" names a block on the tape; "text" carries new words that exist nowhere on it yet',
      )
    if (typeof args.to !== 'string' || !args.to)
      fault(
        'sys_out needs "to" — a peripheral address, or a living line\'s name to write into it. To look at content, use sys_read.',
      )
    // A living line is an address too — discriminated by the head table
    // (shape, never content), and the line reading wins: a line's name is
    // chosen at spawn, a file path merely typed.
    const line = tape.heads.has(args.to)
    if (line && branch.name === args.to)
      fault(`"${args.to}" is this very line — to put words here, say them`)
    if (words !== undefined) {
      if (line) {
        // New words land as the line's own input — a plain user block, the
        // same shape the port lands a user's words in; the wake schedules
        // the reader. Redacted at the boundary where text becomes a block.
        const said = sys.redact(words)
        new Branch(tape, tape.heads.get(args.to), args.to).append('user', said, by)
        sys.wake(args.to)
        return `${utf8Encode(said).length} bytes said → line "${args.to}"; whatever reads the line receives it`
      }
      return `${await sys.peripheral.store(args.to, toBase64(utf8Encode(words)))} bytes out → ${args.to}`
    }
    const hash = resolve(tape, String(args.at), branch.tip)
    if (!hash)
      fault(
        `nothing named "${args.at}" — pass a durable name, a cell key, or a block hash; to say NEW words to a line, pass "text" instead of "at"`,
      )
    const b = tape.get(hash)!
    // A block onto a line is a QUOTING merge — the tape carries the
    // address, the projection carries the content; whatever reads the
    // line receives the text (an agent on its next turn — the wake
    // schedules it — an observer at the act).
    if (line) {
      const text = spoken(tape, hash) ?? stringify(b.payload)
      new Branch(tape, tape.heads.get(args.to), args.to).merge('user', { head: `[${by}]` }, by, hash)
      sys.wake(args.to)
      return `${utf8Encode(text).length} bytes → line "${args.to}" as a quoting block; whatever reads the line receives it`
    }
    const data =
      b.type === 'data'
        ? sys.blobs.load(String(b.payload?.blob ?? ''))
        : toBase64(utf8Encode(stringify(b.payload)))
    if (data === undefined) fault(`blob of ${b.hash} is missing from the blob store`)
    return `${await sys.peripheral.store(args.to, data)} bytes out → ${args.to}`
  }

  return fault(`unknown systool ${name}`)
}
