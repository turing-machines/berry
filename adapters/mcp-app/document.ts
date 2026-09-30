import {CallToolResultSchema} from '@modelcontextprotocol/sdk/types.js'
import {immutable,type Json} from '../../machine/memory/value.ts'
import {isObject,hasKeys} from '../../utils/object.ts'

// Native packaging metadata supplies optional explicit initial data separately
// from the HTML template. It does not assert a machine Tool execution occurred.
export function appDocument(bytes:Uint8Array):{resourceUri:string;initial:Json}{
  if(bytes.length>65536)throw Error('MCP App initial data exceeds 64 KiB')
  const value:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))
  if(!isObject(value) || !hasKeys(value,['resourceUri',...(value.toolInput===undefined?[]:['toolInput']),...(value.toolResult===undefined?[]:['toolResult'])])
    || typeof value.resourceUri!=='string' || new URL(value.resourceUri).protocol!=='ui:')throw Error('Invalid MCP App document')
  if(value.toolInput!==undefined && (!isObject(value.toolInput) || !hasKeys(value.toolInput,['arguments']) || !isObject(value.toolInput.arguments)))throw Error('Invalid MCP App tool input')
  if(value.toolResult!==undefined && value.toolInput===undefined)throw Error('MCP App tool result requires its preceding tool input')
  if(value.toolResult!==undefined && !CallToolResultSchema.safeParse(value.toolResult).success)throw Error('Invalid MCP App tool result')
  return {resourceUri:value.resourceUri,initial:immutable({...(value.toolInput===undefined?{}:{toolInput:value.toolInput}),...(value.toolResult===undefined?{}:{toolResult:value.toolResult})}) as Json}
}
