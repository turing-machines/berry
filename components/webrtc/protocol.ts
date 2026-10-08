import type {RealtimeAudioFrame} from '../../machine/realtime-audio.ts'

export const limits = Object.freeze({receiveFrames: 16, sendFrames: 20, playoutFrames: 8, frameAgeMs: 200, sdpBytes: 65536,
  operationMs: 10000, heartbeatMs: 500, hostTimeoutMs: 3000, closeMs: 3000})
export const monotonic = () => Number(process.hrtime.bigint() / 1000000n)
export type IceServer = Readonly<{urls: string; username?: string; credential?: string}>
export type WorkerInput =
  | {op: 'init'; iceServers: readonly IceServer[]; relay: boolean; seconds: number}
  | {op: 'offer'; request: number}
  | {op: 'answer'; request: number; sdp: string}
  | {op: 'cut'; request: number; generation: number}
  | {op: 'write'; generation: number; queuedAt: number; samples: Int16Array}
  | {op: 'credit'}
  | {op: 'pulse'}
  | {op: 'stats-ack'}
  | {op: 'close'}
export type Counters = {
  receivedFrames: number; receivedSamples: number; droppedReceiveFrames: number; droppedReceiveSamples: number
  submittedFrames: number; discardedOutputFrames: number; failedOutputFrames: number; silenceFrames: number; lateTicks: number
  missedOutputTicks: number
}
export type Observation = {connection: string; ice: string; connectedAt: number | null; mid: string | null;
  offeredIce: Readonly<{gathering: RTCIceGatheringState; candidates: number; bounded: boolean}> | null;
  generation: number; queuedOutput: number; counters: Counters; rtpObservedAt: number | null;
  // Only fields actually published by this native engine. No inferred zeroes.
  rtp: Record<string, number>}
export type WorkerOutput =
  | {op: 'ready'}
  | {op: 'reply'; request: number; sdp?: string; mid?: string; error?: string}
  | {op: 'frame'; frame: RealtimeAudioFrame}
  | {op: 'released'; count: number}
  | {op: 'pulse'}
  | {op: 'stats'; value: Observation}
  | {op: 'terminal'; reason: string; value: Observation}
