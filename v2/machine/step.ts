import type { HeadName } from '../core/block.ts'
import type { Machine, StepResult } from './machine.ts'

export class Step {
  readonly machine: Machine
  readonly head: HeadName

  constructor(machine: Machine, head: HeadName) {
    this.machine = machine
    this.head = head
  }

  settle(): Promise<StepResult> {
    return this.machine.step(this.head)
  }
}
