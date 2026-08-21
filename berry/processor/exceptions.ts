/**
 * The processor's exceptions (§4 family): what the mechanism raises and
 * the loop answers — the architecture's word for them since
 * S/360's program interruptions and Atlas's page fault. None is a record:
 * each is answered inside the machine, and what reaches the tape is the
 * answer (a watchdog output, a re-read), never the exception.
 */

/** The write arbiter refused (§5): a trace-extending commit did not stand
 * on the current tip — another writer won; the loser re-reads the tape. */
export class WriteConflict extends Error {
  constructor() {
    super("write conflict — the arbiter chose another writer; re-read the tape")
  }
}

/** The page fault of the language processor: the model refused the
 * compiled context as larger than its window. Raised at the vendor
 * boundary — only the model knows its tokenizer — and answered by the
 * loop with the window truncation. */
export class ContextOverflow extends Error {}

/** The console interrupt's mark: the operator aborted the in-flight
 * completion — the loop discards the turn and re-reads; never a carrier
 * fault, never a backoff. */
export class TurnAborted extends Error {}
