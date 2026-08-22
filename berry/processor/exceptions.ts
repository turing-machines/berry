/**
 * The words of refusal the mechanism raises and the loop answers (§10):
 * nobody else sees them. Each is one exception vector — a class, so the
 * loop discriminates by type, never by message text.
 */

/** The arbiter chose another writer: the tip moved under the commit.
 * The loser re-reads the tape (§7 — CAS on the tip; ABA is
 * unrepresentable because a content address never repeats). */
export class WriteConflict extends Error {
  constructor(detail: string) {
    super(`write conflict: ${detail}`)
    this.name = "WriteConflict"
  }
}

/** The page fault: the compiled window is larger than the model — raised
 * at the vendor boundary, where alone the tokenizer is known; the loop
 * answers with the window truncation (§9). */
export class ContextOverflow extends Error {
  constructor(detail: string) {
    super(`context overflow: ${detail}`)
    this.name = "ContextOverflow"
  }
}

/** The operator pulled the wire: the in-flight cycle ended without a
 * record; the loop looks again. */
export class TurnAborted extends Error {
  constructor(detail: string) {
    super(`turn aborted: ${detail}`)
    this.name = "TurnAborted"
  }
}
