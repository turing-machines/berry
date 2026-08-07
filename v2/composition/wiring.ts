import { join, resolve } from 'node:path'

import { FileBlobs } from '../adapters/storage/file-blobs.ts'
import { FileRecords } from '../adapters/storage/file-records.ts'
import { HostComputer } from '../adapters/computer/host.ts'
import { TextBridge } from '../adapters/computer/text-bridge.ts'
import type { ToolName } from '../core/block.ts'
import { Machine, type MachineEvent } from '../machine/machine.ts'
import type { Llm } from '../ports/llm.ts'

export type FileMachineOptions = Readonly<{
  root: string
  llm: Llm
  grants?: ReadonlySet<ToolName>
  computer?: boolean
  workspace?: string
  observe?: (event: MachineEvent) => void
}>

export function fileMachine(options: FileMachineOptions): Machine {
  const root = resolve(options.root)
  return new Machine({
    records: new FileRecords(join(root, 'records.jsonl')),
    blobs: new FileBlobs(join(root, 'blobs')),
    llm: options.llm,
    ...(options.grants === undefined ? {} : { grants: options.grants }),
    ...(options.computer === false ? {} : { computer: new HostComputer(resolve(options.workspace ?? join(root, 'workspace'))) }),
    ...(options.computer === false ? {} : { bridge: () => new TextBridge() }),
    ...(options.observe === undefined ? {} : { observe: options.observe }),
  })
}
