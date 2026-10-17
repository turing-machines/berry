import type {Machine} from '../machine/machine.ts'

// A change that applies at the next opening, such as newly opened Cloud models
// or this machine's own mailboxes, reopens the machine once nothing is in
// flight: at once when it is idle, otherwise when its work next settles. The
// quiescence admission is the one shutdown uses, so nothing in progress is cut
// off, and a request made while the machine is busy is never lost.
export class IdleReopen {
  readonly #ready: () => boolean
  readonly #reopen: () => void
  #wanted = false
  #checking: Promise<void> | undefined
  // ready says whether this opening can still be closed; reopen closes it.
  constructor(ready: () => boolean, reopen: () => void) {this.#ready = ready; this.#reopen = reopen}

  request(machine: Machine | undefined): void {
    this.#wanted = true
    if (machine) this.settle(machine)
  }

  // Called again whenever the machine changes, until an idle moment arrives.
  settle(machine: Machine): void {
    if (!this.#wanted || this.#checking || !this.#ready() || !machine.available) return
    this.#checking = machine.quiesce(machine.generation).then(idle => {
      if (!idle) return
      this.#wanted = false
      this.#reopen()
    }, () => {}).finally(() => {this.#checking = undefined})
  }
}
