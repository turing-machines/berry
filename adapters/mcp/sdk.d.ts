import type {IncomingMessage,ServerResponse} from 'node:http'
import type {Transport} from '@modelcontextprotocol/sdk/shared/transport.js'

// SDK 1.30.1's accessor declaration adds undefined to an optional callback and
// fails exactOptionalPropertyTypes. Keep the narrow runtime constructor contract;
// this declaration supplies no implementation or weakened project type checking.
export declare const StreamableHTTPServerTransport:{new(options:{sessionIdGenerator:()=>string;enableJsonResponse:true}):Transport & {
  handleRequest(request:IncomingMessage,response:ServerResponse,body?:unknown):Promise<void>
}}
