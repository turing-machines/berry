import type {Transport, FetchLike} from '@modelcontextprotocol/sdk/shared/transport.js'

// The MCP SDK 1.30.1 declares its HTTP class as implementing Transport while its
// sessionId getter returns undefined, incompatible with its own optional field
// under exactOptionalPropertyTypes. Describe only the constructor surface used
// here against the SDK's Transport contract. Runtime protocol tests cover this
// boundary; the explicit tsconfig type mapping leaves runtime loading unchanged
// and library checking enabled for every other dependency.
export declare const StreamableHTTPClientTransport: {
    new(url: URL, options?: {
      fetch?: FetchLike
      reconnectionOptions?: {maxRetries: number; initialReconnectionDelay: number; maxReconnectionDelay: number; reconnectionDelayGrowFactor: number}
    }): Transport
}
