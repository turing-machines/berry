import {retainFile} from '../../machine/files.ts'
import {encode, type Json} from '../../machine/memory/value.ts'
import {isObject} from '../../utils/object.ts'

// Native adapters may repeat a document in opaque tool metadata and raw output.
// Retain the complete decoded observation in Content; the Port carries its
// reference and the unchanged bounded semantic fields used for presentation.
export async function retainObservation(native: Json, retain: (value: Json) => Promise<string>, signal: AbortSignal): Promise<{native: Json; original?: Json}> {
  const encoded = encode(native)
  if (Buffer.byteLength(encoded) <= 65536 || !isObject(native) || !isObject(native.update)
    || !['tool_call', 'tool_call_update'].includes(String(native.update.sessionUpdate))) return {native}
  const update = {...native.update}
  for (const key of ['_meta', 'rawInput', 'rawOutput']) {
    if (update[key] !== undefined && Buffer.byteLength(encode(update[key])) > 32768) delete update[key]
  }
  const projected = {...native, update}
  const {file} = await retainFile(retain, (async function* () {yield Buffer.from(encoded)})(),
    {mediaType: 'application/json', filename: 'native-observation.json'}, signal)
  return {native: projected, original: file}
}
