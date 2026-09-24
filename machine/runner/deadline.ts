/** An instant on the machine's clock after which a call's status is `timed_out`. It only narrows down the tree. */
export class Deadline {
  readonly at: number

  constructor(at: number) {
    if (!Number.isSafeInteger(at) || at < 0) throw new Error("a deadline is a non-negative instant in milliseconds")
    this.at = at
  }

  /** The earlier of two deadlines; absence is no bound. */
  static narrow(left: Deadline | undefined, right: Deadline | undefined): Deadline | undefined {
    if (left === undefined) return right
    if (right === undefined) return left
    return left.at <= right.at ? left : right
  }

  expired(now: number): boolean {
    return now >= this.at
  }
}
