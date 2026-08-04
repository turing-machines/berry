import type { Block } from './block.ts'
import type { TapeReader } from './ports.ts'
import { clip, spoken } from './view.ts'

/**
 * What the machine SAYS to a model — the protocol prose, stated at the
 * point of use, never left in standing law alone. This module hides ONE
 * decision: the machine's spoken vocabulary — the call protocol, the
 * mail vector, the budget meter, the delivery envelope. Words and
 * mechanics change on their own clocks (the ratify clause, the announce
 * ban, the meter all landed as word revisions with zero mechanical
 * ones), so the words live here and the mechanics never carry prose.
 * Invariant: every text names the charge AND the lawful acts — a
 * protocol line a model cannot act on is noise wearing brackets.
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
      ? 'this turn answers the standing mail below — ALL of it PAST input your own reply already stands over: each block reports the world as it stood when it landed, never as it stands now (a "[process … ended]" notice below may be long since superseded — read the live world fresh before acting on it). If your standing reply truly answers this mail, RATIFY it — the bare sys_kill gesture (no name), or an empty reply with no words and no calls; either way nothing lands in the conversation, and the standing reply stays the one answer. Never announce or describe the ratification — words about it ARE the double answer this law forbids. Otherwise do and answer ONLY what is missing.'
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
