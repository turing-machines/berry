export type IceSnapshot = Readonly<{sdp: string; gathering: RTCIceGatheringState; candidates: number; bounded: boolean}>

// A slow or unreachable interface must not discard candidates already obtained
// on another interface. Publish one finite set at the bound; never trickle later
// candidates or report this snapshot as completed gathering.
export async function gatherIce(peer: RTCPeerConnection, signal: AbortSignal, deadline: AbortSignal): Promise<IceSnapshot> {
  signal.throwIfAborted()
  let bounded = false
  if (peer.iceGatheringState !== 'complete') await new Promise<void>((resolve, reject) => {
    const finish = (error?: unknown) => {
      peer.removeEventListener('icegatheringstatechange', change); signal.removeEventListener('abort', abort); deadline.removeEventListener('abort', bound)
      error ? reject(error) : resolve()
    }
    const change = () => {if (peer.iceGatheringState === 'complete') finish()}
    const abort = () => finish(signal.reason ?? new Error('ICE gathering was cancelled'))
    const bound = () => {bounded = true; finish()}
    peer.addEventListener('icegatheringstatechange', change); signal.addEventListener('abort', abort, {once: true})
    deadline.addEventListener('abort', bound, {once: true})
    if (signal.aborted) abort(); else if (peer.iceGatheringState === 'complete') change(); else if (deadline.aborted) bound()
  })
  signal.throwIfAborted()
  const sdp = peer.localDescription?.sdp ?? ''
  const candidates = sdp.split(/\r?\n/).filter(line => line.startsWith('a=candidate:')).length
  if (!candidates) throw new Error('No ICE candidate was obtained within the original gathering allowance')
  return {sdp, gathering: peer.iceGatheringState, candidates, bounded}
}
