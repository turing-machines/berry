declare module 'busboy' {
  import type {IncomingHttpHeaders} from 'node:http'
  import type {Readable, Writable} from 'node:stream'
  type Parser = Writable & {
    on(event: 'field', listener: (name: string, value: string, info: {valueTruncated: boolean}) => void): Parser
    on(event: 'file', listener: (name: string, body: Readable, info: {filename: string; mimeType: string}) => void): Parser
  }
  export default function Busboy(options: {headers: IncomingHttpHeaders; defParamCharset: string;
    limits: {fields: number; fieldSize: number; fileSize: number}}): Parser
}
