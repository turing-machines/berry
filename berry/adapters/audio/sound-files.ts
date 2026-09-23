import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readSync, statfsSync, writeSync } from "node:fs"
import { join } from "node:path"
import { SPEECH_RATE, type RecordingSounds, type SoundKeeping } from "../../world/audio.ts"

const HEADER = 44
/** A recording keeps going when its sound cannot: keeping stops while the disk holds less than this. */
const FLOOR = 256 * 1024 * 1024
/** Sound is written a second at a time, and the disk is looked at every ten seconds of it. */
const FLUSH_BYTES = SPEECH_RATE * 2
const CHECK_BYTES = SPEECH_RATE * 2 * 10
const SILENCE = new Uint8Array(64 * 1024)

/** A mono 16 kHz PCM16 WAV header over `bytes` of samples. */
function header(bytes: number): Uint8Array {
  const view = new DataView(new ArrayBuffer(HEADER))
  const text = (at: number, word: string) => { for (let index = 0; index < 4; index++) view.setUint8(at + index, word.charCodeAt(index)) }
  text(0, "RIFF"); view.setUint32(4, 36 + bytes, true); text(8, "WAVE")
  text(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, SPEECH_RATE, true); view.setUint32(28, SPEECH_RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true)
  text(36, "data"); view.setUint32(40, bytes, true)
  return new Uint8Array(view.buffer)
}

/** Where the keeping says it stopped: the lane, the cause and how much it had kept. */
export type SoundWarning = (event: "recording.sound", data: Readonly<{ recording: string; source: string; stopped: string; seconds: number }>) => void

/** A recording's sound as files, `<directory>/<recording digest>/<source>.wav`: one WAV per lane whose sample index is
 * the capture's clock. The header's sizes are written at the close; a reader goes by the file's length, so the sound
 * of a process that died mid-recording is read the same. */
export class SoundFiles implements RecordingSounds {
  readonly #directory: string
  readonly #warn: SoundWarning

  constructor(directory: string, warn: SoundWarning = () => {}) {
    this.#directory = directory
    this.#warn = warn
  }

  keep(recording: string, source: string, origin: number): SoundKeeping {
    const path = this.#path(recording, source)
    let fd: number | undefined
    let written = 0, checked = 0
    let pending: Uint8Array[] = [], pendingBytes = 0
    const stop = (reason: string) => {
      if (fd === undefined) return
      this.#warn("recording.sound", { recording, source, stopped: reason, seconds: Math.round(written / 2 / SPEECH_RATE) })
      pending = []; pendingBytes = 0
      finish()
    }
    const finish = () => {
      if (fd === undefined) return
      const held = fd
      fd = undefined
      try { writeSync(held, header(written), 0, HEADER, 0) } catch { /* A reader goes by the file's length. */ }
      try { closeSync(held) } catch { /* Nothing more is written. */ }
    }
    const room = (): boolean => {
      const disk = statfsSync(this.#directory)
      return disk.bavail * disk.bsize >= FLOOR
    }
    const flush = () => {
      if (fd === undefined || pendingBytes === 0) return
      try {
        for (const piece of pending) { writeSync(fd, piece); written += piece.byteLength }
        pending = []; pendingBytes = 0
        if (written - checked >= CHECK_BYTES) { checked = written; if (!room()) stop("disk_low") }
      } catch (error) { stop(error instanceof Error ? error.message : String(error)) }
    }
    if (path !== undefined) {
      try {
        mkdirSync(join(this.#directory, recording.replace(/^sha256:/, "")), { recursive: true, mode: 0o700 })
        if (!room()) this.#warn("recording.sound", { recording, source, stopped: "disk_low", seconds: 0 })
        else {
          // One keeping per lane of a recording: sound already kept is never written over.
          fd = openSync(path, "wx", 0o600)
          writeSync(fd, header(0))
          for (let left = Math.max(0, origin) * 2; left > 0; left -= SILENCE.byteLength) {
            const bytes = Math.min(left, SILENCE.byteLength)
            writeSync(fd, SILENCE, 0, bytes)
            written += bytes
          }
        }
      } catch (error) { if (fd === undefined) this.#warn("recording.sound", { recording, source, stopped: error instanceof Error ? error.message : String(error), seconds: 0 }); else stop(error instanceof Error ? error.message : String(error)) }
    }
    return {
      write: pcm16 => {
        if (fd === undefined) return
        pending.push(pcm16.slice())
        pendingBytes += pcm16.byteLength
        if (pendingBytes >= FLUSH_BYTES) flush()
      },
      close: () => { flush(); finish() },
    }
  }

  has(recording: string, source: string): boolean {
    const path = this.#path(recording, source)
    return path !== undefined && existsSync(path)
  }

  read(recording: string, source: string, start: number, end: number): Uint8Array | undefined {
    const path = this.#path(recording, source)
    if (path === undefined || !existsSync(path) || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return undefined
    const fd = openSync(path, "r")
    try {
      const samples = Math.floor((fstatSync(fd).size - HEADER) / 2)
      const from = Math.max(0, start), to = Math.min(end, samples)
      if (to <= from) return undefined
      const bytes = (to - from) * 2
      const wav = new Uint8Array(HEADER + bytes)
      wav.set(header(bytes))
      let read = 0
      while (read < bytes) {
        const got = readSync(fd, wav, HEADER + read, bytes - read, HEADER + from * 2 + read)
        if (got === 0) break
        read += got
      }
      return wav
    } finally { closeSync(fd) }
  }

  /** Where a lane's sound lives, for a recording named by its digest and a lane named by its source; nothing else. */
  #path(recording: string, source: string): string | undefined {
    const digest = recording.replace(/^sha256:/, "")
    return /^[0-9a-f]{64}$/.test(digest) && /^(microphone|system)$/.test(source) ? join(this.#directory, digest, `${source}.wav`) : undefined
  }
}
