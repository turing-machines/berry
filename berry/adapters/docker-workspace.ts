import type { DockerControl } from "./docker-sandbox.ts"

export const workspaceName = (id: string): string => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) throw new Error("invalid workspace identity")
  return `berry-workspace-${id}`
}

/** A preprovisioned data volume. Execution lifecycle never creates or deletes it. */
export class DockerWorkspace {
  readonly id: string
  readonly name: string
  readonly maxBytes: number | undefined
  readonly subpath: string | undefined
  readonly device: string | undefined

  constructor(id: string, maxBytes?: number, subpath?: string, device?: string) {
    this.name = workspaceName(id)
    if (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || maxBytes < 1_048_576)) throw new Error("invalid workspace capacity")
    this.id = id
    this.maxBytes = maxBytes
    if (subpath !== undefined && !/^[a-zA-Z0-9_-]+$/.test(subpath)) throw new Error("workspace subpath must be one literal directory name")
    this.subpath = subpath
    if (device !== undefined && (!/^\/dev\/[a-zA-Z0-9/_-]+$/.test(device) || maxBytes === undefined)) throw new Error("workspace device requires an explicit bounded filesystem")
    this.device = device
    Object.freeze(this)
  }

  async check(control: DockerControl): Promise<void> {
    const result = await control.call("GET", `/volumes/${this.name}`)
    const volume = result.data as { Name?: string; Driver?: string; Labels?: Record<string, string>; Options?: Record<string, string> }
    if (result.status !== 200 || volume?.Name !== this.name || volume.Driver !== "local" || volume.Labels?.["berry.workspace"] !== this.id) throw new Error("workspace volume is missing or differs")
    // A shared directory is not a disk quota. Bounded hosting uses a dedicated
    // block filesystem, whose actual capacity the guardian checks before launch.
    if (this.maxBytes !== undefined && (!/^(ext4|xfs)$/.test(volume.Options?.type ?? "") || !volume.Options?.device?.startsWith("/dev/") || volume.Options?.o?.split(",").some(option => ["bind", "rbind"].includes(option)))) throw new Error("bounded workspace requires a dedicated block filesystem")
    if (this.device !== undefined && volume.Options?.device !== this.device) throw new Error("workspace is mounted from another block device")
  }
}
