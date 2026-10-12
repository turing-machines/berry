import type { Tool, ToolResult } from '../../machine/control/tool.ts'
import type { ToolDefinition } from '../../machine/control/tool-definition.ts'

// Controlled host Tool witness. Product examples use the authored library.
export class WordCount implements Tool {
  readonly definition: ToolDefinition = {
    name: 'word-count', description: 'Count whitespace-separated words in text.',
    input: { type: 'string' }, output: { type: 'integer' },
  }
  async execute(args: unknown, call: Readonly<{ id: string; signal: AbortSignal }>): Promise<ToolResult> {
    call.signal.throwIfAborted()
    if (typeof args !== 'string') throw new Error('Expected text')
    const words = args.trim() === '' ? 0 : args.trim().split(/\s+/u).length
    return { isError: false, content: words }
  }
}
