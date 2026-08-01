import type { Peripheral } from '../core/ports.ts'

/**
 * The device bus: one Peripheral that routes a code body by its interpreter.
 * A shebang naming an attached device runs on that device; everything else
 * runs on the classical computer behind it. Devices register at run time —
 * hot-plug hardware: the port attaches the voice when it has one, and a
 * machine without the hardware simply fails the exec, honestly.
 */

export type DeviceRun = (body: string, args: Record<string, unknown>) => Promise<string>

export class DeviceBus implements Peripheral {
  private readonly shell: Peripheral
  readonly devices: Map<string, DeviceRun>

  constructor(shell: Peripheral, devices: Map<string, DeviceRun> = new Map()) {
    this.shell = shell
    this.devices = devices
  }

  run(tool: string, body: string, args: Record<string, unknown>): Promise<string> {
    const nl = body.indexOf('\n')
    const interpreter = (nl < 0 ? body : body.slice(0, nl)).slice(2).trim()
    const device = this.devices.get(interpreter)
    return device ? device(body, args) : this.shell.run(tool, body, args)
  }

  load(path: string): Promise<{ data: string; size: number; media?: string }> {
    return this.shell.load(path)
  }

  store(path: string, data: string): Promise<number> {
    return this.shell.store(path, data)
  }
}
