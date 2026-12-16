import type {SessionEvent} from '../../sdk/client/index.ts'

// Assertions about port order consume the same stream as the UI. A notice
// about the running call may arrive between any two port events.
export async function nextPortEvent(stream: AsyncGenerator<SessionEvent>) {
  for (;;) {
    const step = await stream.next()
    if (step.done || !['activity', 'progress', 'telemetry'].includes(step.value.type)) return step
  }
}
