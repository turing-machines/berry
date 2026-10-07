import type {Tool, ToolResult} from '../control/tool.ts'
import type {ModelDescriptor} from './descriptor.ts'
import type {ResponseScope} from './session.ts'

// Usage implements this admission projection over its existing State ledger.
export interface ModelAccounting {
  bind(descriptor: ModelDescriptor, operation: Tool, scope?: ResponseScope): Tool
  // A measurement belongs to the original admitted use. Its identity is local
  // to that receipt, not another dispatch or permission to start work.
  observe?(descriptor: ModelDescriptor, call: string, id: string, result: ToolResult): Promise<boolean>
}
