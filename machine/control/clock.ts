export interface Clock {
  now(): number
  wait(milliseconds: number, signal?: AbortSignal): Promise<void>
}
