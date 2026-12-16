import {Duplex, Readable, Writable} from 'node:stream'
import {serveTunnel} from '../sandbox/tunnel.ts'

serveTunnel(Duplex.from({readable: Readable.toWeb(process.stdin), writable: Writable.toWeb(process.stdout)}))
