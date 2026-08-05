import type { Block } from '../block.ts'
import type { TapeReader } from '../ports.ts'
import { clip, spoken } from './window.ts'

/**
 * What the machine SAYS to a model — the protocol prose, stated at the
 * point of use, never left in standing law alone: the articulation plane
 * of the ACI (docs/aci.md). This module hides ONE decision: the
 * machine's spoken vocabulary — the call protocol, the mail vector, the
 * budget meter, the delivery envelope. Words and mechanics change on
 * their own clocks (the ratify clause, the announce ban, the meter all
 * landed as word revisions with zero mechanical ones), so the words live
 * here and the mechanics never carry prose. Machine-authored language is
 * spoken AND read by this one module — each envelope's recognizer stands
 * beside its composer (settles, routed, secretReference), so a spelling
 * and its reader cannot diverge. Invariant: every text names the charge
 * AND the lawful acts — a protocol line a model cannot act on is noise
 * wearing brackets.
 */

/**
 * The calling convention, stated to every synchronous callee. Not policy —
 * the law of being called: a reply without tool calls ends the call, and
 * its text is what merges back to the caller. It is the prose form of
 * what the step loop mechanically does (§6). Agents get no such
 * protocol: their reply ends a turn, and their line goes on.
 */
export const CALL_PROTOCOL = `[machine protocol] You are running as a tool on the machine's tape. A reply
without tool calls ENDS this call, and its text merges back to the caller as
your entire result. If the task needs your tools, call them now — a reply that
only announces a plan delivers that announcement as the result. A fault is a
fault: report it as failure — NEVER invent the result it should have produced.`

/**
 * The turn's charge, stated when the window alone leaves it ambiguous —
 * the mail buried under newer input, or a reply already standing over
 * it: which mail this turn answers, and which endings are lawful. The
 * covered span WEARS ITS AGE: every block in it is input the line's own
 * reply already stands over — replayed history, and a projection that
 * dresses it as current input makes the model act on a world that is
 * gone (the batching killed the per-exchange replay, and still a stale
 * "[process ended]" notice in the span read as now: "the bridge is
 * killed", ratified as completion, while the live bridge polled on).
 */
export const mailVector = (
  tape: TapeReader,
  mail: Block[],
  over: boolean,
  block: number,
): string =>
  `[mail] ${
    over
      ? 'this turn answers the standing mail below — ALL of it PAST input your own reply already stands over: each block reports the world as it stood when it landed, never as it stands now (a "[process … ended]" notice below may be long since superseded — read the live world fresh before acting on it). If your standing reply truly answers this mail, RATIFY it — the bare sys_kill gesture (no name); a word of your own beside the gesture changes nothing, and an empty reply (no words, no calls) ratifies the same. Otherwise do and answer ONLY what is missing.'
      : 'this turn answers the standing mail below — each newer ask earns its own turn.'
  }\n${mail.map((b) => clip(spoken(tape, b.hash) ?? '', b.hash, block)).join('\n')}`

/**
 * THE METER: a ceiling the machine will enforce, stated while it still
 * matters — the last quarter of a turn's steps counts down, so the model
 * wraps up or spawns long work instead of dying blind at the wall (the
 * budget-fault tapes: eight runs killed mid-work with no warning).
 * Enforcement without visibility is a trap; the gauge rides the
 * dashboard. Silent while the road is long. And the gauge must never
 * promise a continuation nobody owes: "a fresh turn continues from
 * whatever remains" taught a model a third option the machine does not
 * have — park mid-task on a promise (the tg-bridge tape: a five-step
 * plan, "I'll say done and continue next step", and no next step ever
 * came, because between turns a line WAITS and a next turn is earned by
 * input alone). The lawful endings are two: finish, or spawn.
 */
export const budgetNote = (left: number, steps: number): string | undefined =>
  left <= Math.max(2, steps >> 2)
    ? `[budget] ${left} of ${steps} steps remain in this turn — finish now: land what stands, move long work to its own line (sys_spawn), and reply. After the reply this line WAITS: a next turn is earned by input, never promised — "I'll continue next step" is a plan nothing runs; finish or spawn.`
    : undefined

/**
 * The redaction mark — the ONE spelling of a scrubbed secret, spoken
 * wherever a value must not stand: the boundary redactor writes it over
 * every window of a known value, and the secret gesture lands it in
 * place of the value it moved off the tape. It must read as redaction,
 * name the variable that still expands to the value — a bare $NAME
 * reads as an unexpanded variable and sends an honest model digging for
 * the "real" value; the dig is the leak — AND count the real chars it
 * scrubbed: a mark that only says "redacted" is readable as absence,
 * and a stateless reader whose own recorded args wear it concludes it
 * passed a placeholder and asks the user to paste the secret again (the
 * re-paste tape) — the redaction so good it solicits the second leak.
 * The count makes every mark EVIDENCE: that many live chars stood here.
 */
export const redactionMark = (name: string, chars: number): string =>
  `[$${name}: ${chars} chars redacted]`

/**
 * The redaction window: any printed window of a value at least this
 * long IS the secret leaking — shorter shreds carry too little entropy
 * to redact without mangling innocent text, and a value shorter than
 * the window is not redactable at all. One constant beside the mark it
 * feeds: the redactor scrubs by it, and the secret gesture states the
 * unscrubable case AT THE ACT (an adapter constant and a core literal 8
 * had to agree by luck before).
 */
export const REDACTION_WINDOW = 8

/**
 * A REFERENCE is never a value — the mark's converse, read wherever a
 * "secret value" arrives. A model that met a scrubbed paste holds only
 * the projection, and what it reaches for is the working address the
 * mark names: it passes "$NAME", or the mark itself, as the value to
 * register. Stored, the reference clobbers the live variable in every
 * call's environment with its own dead spelling, and the redactor —
 * scrubbing windows of the "value" — starts eating the NAME out of
 * innocent prose: the key unreadable in its own ack, marks nesting
 * inside marks, curl expanding to the literal string (the self-poisoned
 * tg tape: TG_BOT_TOKEN="$TG_BOT_TOKEN", len=13, a 404, and a re-paste
 * solicited for a token that already stood). Returns the referenced
 * name, or null when the text is opaque enough to be a value: a bare
 * $NAME / ${NAME} exactly, or any text carrying a redaction mark — no
 * real credential contains either.
 */
export const secretReference = (value: string): string | null =>
  /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(value.trim())?.[1] ??
  /\[\$([A-Za-z_][A-Za-z0-9_]*): \d+ chars redacted\]/.exec(value)?.[1] ??
  null

/**
 * The proof's miss — the covenant spoken even when the check cannot run:
 * a verdict that silently never arrives reads as work verified by
 * nothing failing. The absence itself delivers, names the cause, and
 * states plainly what the claim is now worth — the reader decides what
 * unchecked work is worth believing.
 */
export const proofMiss = (name: string, addr: string, why: string): string =>
  `[proof of ${name}] the proof at "${addr}" did not run — ${why}. The line's work stands UNCHECKED: its "done" is a claim words alone made.`

/**
 * The chunk envelope: the head a live run's settled output wears when it
 * lands on the spawner's line. It names the CHANNEL BACK — a process
 * hears its stdin alone, and a reply laid on the reader's own line is a
 * note the process never receives; the head states that invisible fact
 * at the very block the reader answers (the diary-reply tape: a bridged
 * user's question, relayed by a daemon's chunk, answered in words on
 * the root's own line — consumed as covered, and never sent; the
 * bridge heard nothing, the user got silence, and the model believed
 * its answer "already stands").
 */
export const chunkHead = (name: string): string =>
  `[${name} — a word back reaches it only through sys_out(to: "${name}")]`

/**
 * The delivery envelope states what the machine knows and the reader
 * cannot see: between turns a stepped line never works — it WAITS ("the
 * agent is working on it" is a state this machine cannot be in), and the
 * turn's faults ride the same head. A line its own gesture just closed
 * keeps the bare envelope — the closing ref says done.
 */
export const deliveryHead = (name: string, faults: number, alive: boolean): string =>
  alive
    ? `[${name} — ${
        faults ? `${faults} call${faults === 1 ? '' : 's'} faulted this turn; ` : ''
      }the line WAITS: it acts again only when input lands on it]`
    : `[${name}]`

/**
 * How a process ended — the facts the close records on the tape and a
 * crash-then-resume re-reads: a fault (the exit's own cause, quoting the
 * corpse's last words when it spoke), a lawful ending by an act
 * (sys_kill), or done. ONE composer spells the envelope for both
 * writers — close() at the live exit and resume()'s re-delivery — so the
 * spelling cannot diverge (it had: resume knew no ended, and a killed
 * run whose crash split the closing from the delivery re-delivered as
 * done — a lie about how it ended).
 */
export type Exit =
  | { kind: 'fault'; reason: string; spoke: boolean }
  | { kind: 'ended'; reason: string }
  | { kind: 'done'; reason?: string; spoke: boolean }

export const exitEnvelope = (name: string, exit: Exit): string | { head: string } =>
  exit.kind === 'fault'
    ? exit.spoke
      ? { head: `[process ${name} fault] ${exit.reason} — its last words:` }
      : `[process ${name} fault] ${exit.reason} — it never spoke`
    : exit.kind === 'ended'
      ? `[process ${name} ended] ${exit.reason}`
      : exit.spoke
        ? { head: `[process ${name} done]${exit.reason ? ` ${exit.reason}` : ''}` }
        : `[process ${name} done] ${exit.reason ?? '(no output)'}`

/**
 * A machine-ROUTED delivery: the quoting envelope ({head} payload) the
 * machine itself lands when it routes a line's words — an announcement,
 * a streamed frame, a stdin answer, a turn reply. The structural
 * discriminator is registry law already: a string payload is literal
 * words, never quoted; an object is the machine's own envelope. Routed
 * mail EARNS a turn but is never URGENCY — it cuts no running sync wait
 * and stales no composed reply: the machine never interrupts itself
 * (the tg-bridge tape: a daemon's announcement, landing within the
 * announce grace, cut the spawner's very next probe — every
 * spawn-then-check degraded into a detached line, deterministically).
 * Only spoken words and bytes from outside interrupt.
 */
export const routed = (b: Block): boolean =>
  b.type === 'user' && typeof b.payload === 'object' && b.payload !== null

/**
 * The settlement signature — the exit envelope's ONE reader, beside its
 * one composer: a user block whose author is a run reporting its OWN
 * end. A settlement is MAIL — it earns its turn like any input — but it
 * is never URGENCY: it reports work already finished, so it cuts no
 * running sync wait and stales no composed reply. Before this reader
 * every exit notice counted as a fresh word, and the machine woke
 * itself on its own echoes: a sleep-probe's wait was cut by the corpse
 * notice of the PREVIOUS probe, the cut degraded the probe into a line
 * whose own exit cut the next wait — twenty-five degraded bash lines in
 * one session, even a file edit degraded mid-write (the probe-avalanche
 * tape). One reader, like closes(): a projection deciding
 * settlement-ness by its own rule is how the avalanche returns.
 */
export const settles = (b: Block): boolean => {
  if (b.type !== 'user') return false
  const p = b.payload as { head?: unknown } | string | null
  const head = typeof p === 'string' ? p : typeof p?.head === 'string' ? p.head : ''
  return head.startsWith(`[process ${b.by} `)
}
