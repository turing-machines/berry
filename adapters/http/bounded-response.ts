import type {Logger} from '../../utils/log.ts'

// Count the bytes delivered by fetch across the entire body, including a
// response with no Content-Length. Each operation supplies its own allowance.
export function boundedResponse(response: Response, capacity: number, message: string, log?: Logger): Response {
  if (!response.body) return response
  let bytes = 0
  const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({transform(chunk, controller) {
    bytes += chunk.byteLength
    if (bytes > capacity) {
      log?.emit('warn', 'response.limit', {bytes, capacity})
      throw new Error(message)
    }
    controller.enqueue(chunk)
  }}))
  return new Response(body, response)
}
