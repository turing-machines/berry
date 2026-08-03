import type { Peripheral, Pipe, PipeIO } from '../core/ports.ts'

/**
 * The device bus: one Peripheral that routes a code body by its interpreter.
 * A shebang naming an attached device opens on that device; everything else
 * opens on the classical computer behind it. A device speaks the same pipe
 * every process does — chunks in settled pieces, one exit — because the
 * machine has ONE way to run anything. Devices register at run time —
 * hot-plug hardware: the port attaches the voice when it has one, and a
 * machine without the hardware simply fails the open, honestly.
 */

export type DeviceRun = (text: string, args: Record<string, unknown>, io: PipeIO) => Pipe

export class DeviceBus implements Peripheral {
  private readonly shell: Peripheral
  readonly devices: Map<string, DeviceRun>

  constructor(shell: Peripheral, devices: Map<string, DeviceRun> = new Map()) {
    this.shell = shell
    this.devices = devices
  }

  open(tool: string, text: string, args: Record<string, unknown>, io: PipeIO): Pipe {
    const nl = text.indexOf('\n')
    const interpreter = (nl < 0 ? text : text.slice(0, nl)).slice(2).trim()
    const device = this.devices.get(interpreter)
    return device ? device(text, args, io) : this.shell.open(tool, text, args, io)
  }

  load(path: string): Promise<{ data: string; size: number; media?: string }> {
    return this.shell.load(path)
  }

  store(path: string, data: string): Promise<number> {
    return this.shell.store(path, data)
  }
}
