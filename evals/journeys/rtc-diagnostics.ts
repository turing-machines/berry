// This function is serialized into an isolated browser. It observes existing
// peers only; it never opens, restarts or keeps a transport alive.
export function installRTCDiagnostics() {
  const observations: any[] = [], pending = new Set<Promise<void>>()
  let overflow = false, peers = 0
  const ids = new WeakMap<RTCPeerConnection, number>()
  const fields: Record<string, string[]> = {
    transport: ['id', 'type', 'timestamp', 'dtlsState', 'iceState', 'iceRole', 'selectedCandidatePairId',
      'selectedCandidatePairChanges', 'packetsSent', 'packetsReceived', 'bytesSent', 'bytesReceived'],
    'candidate-pair': ['id', 'type', 'timestamp', 'state', 'nominated', 'localCandidateId', 'remoteCandidateId',
      'packetsSent', 'packetsReceived', 'bytesSent', 'bytesReceived', 'lastPacketSentTimestamp', 'lastPacketReceivedTimestamp',
      'currentRoundTripTime', 'totalRoundTripTime', 'requestsSent', 'requestsReceived', 'responsesSent', 'responsesReceived',
      'consentRequestsSent', 'packetsDiscardedOnSend', 'bytesDiscardedOnSend'],
    'local-candidate': ['id', 'type', 'timestamp', 'candidateType', 'protocol', 'relayProtocol', 'address', 'port'],
    'remote-candidate': ['id', 'type', 'timestamp', 'candidateType', 'protocol', 'address', 'port'],
  }
  const transports = (peer: RTCPeerConnection) => [...new Set([
    ...peer.getTransceivers().flatMap(item => [item.sender.transport, item.receiver.transport]), peer.sctp?.transport,
  ].filter((value): value is RTCDtlsTransport => !!value))].slice(0, 8)
  const snapshot = (peer: RTCPeerConnection, trigger: string, error?: {detail?: string; receivedAlert?: number; sentAlert?: number; code?: number}) => {
    if (!ids.has(peer)) return Promise.resolve()
    if (observations.length >= 256) {overflow = true; return Promise.resolve()}
    const item: any = {at: Date.now(), elapsed: performance.now(), peer: ids.get(peer), trigger,
      connection: peer.connectionState, ice: peer.iceConnectionState, gathering: peer.iceGatheringState,
      transports: transports(peer).map(value => ({dtls: value.state, ice: value.iceTransport.state})),
      ...(error ? {error} : {}), stats: 'pending'}
    // Retain synchronous states before the application's listener can close
    // the peer. The later getStats result has its own observation time.
    observations.push(item)
    if (pending.size >= 4) {item.stats = 'skipped-pending'; return Promise.resolve()}
    const work = peer.getStats().then(reports => {
      item.reports = []; item.reportsOverflow = false
      reports.forEach(report => {
        const allowed = fields[report.type]
        if (!allowed) return
        if (item.reports.length >= 64) {item.reportsOverflow = true; return}
        item.reports.push(Object.fromEntries(allowed.flatMap(key => {
          const value = report[key]
          return typeof value === 'number' && Number.isFinite(value) || typeof value === 'boolean'
            || typeof value === 'string' && value.length <= 256 ? [[key, value]] : []
        })))
      })
      item.stats = 'observed'; item.statsAt = performance.now()
    }).catch(() => {item.stats = 'unavailable'; item.statsAt = performance.now()})
    pending.add(work)
    void work.finally(() => pending.delete(work))
    return work
  }
  const OriginalPeer = RTCPeerConnection
  window.RTCPeerConnection = class extends OriginalPeer {
    constructor(configuration?: RTCConfiguration) {
      super(configuration)
      if (++peers > 8) {overflow = true; return}
      ids.set(this, peers)
      const watched = new WeakSet<RTCDtlsTransport>()
      const watch = () => {
        for (const transport of transports(this)) {
          if (watched.has(transport)) continue
          watched.add(transport)
          transport.addEventListener('statechange', () => {void snapshot(this, 'dtls-state')})
          transport.iceTransport.addEventListener('statechange', () => {void snapshot(this, 'ice-state')})
          transport.iceTransport.addEventListener('selectedcandidatepairchange', () => {void snapshot(this, 'selected-pair')})
          transport.addEventListener('error', (event: Event) => {
            const error = (event as RTCErrorEvent).error
            void snapshot(this, 'dtls-error', {detail: error.errorDetail,
              ...(error.receivedAlert === null ? {} : {receivedAlert: error.receivedAlert}),
              ...(error.sentAlert === null ? {} : {sentAlert: error.sentAlert})})
          })
        }
      }
      for (const kind of ['signalingstatechange', 'connectionstatechange', 'iceconnectionstatechange', 'track']) {
        this.addEventListener(kind, () => {watch(); void snapshot(this, kind)})
      }
      this.addEventListener('icecandidateerror', event => {void snapshot(this, 'ice-error', {code: event.errorCode})})
    }
    override close() {void snapshot(this, 'close-requested'); super.close()}
  }
  Object.assign(window, {rtcDiagnostics: {
    snapshot, read: () => ({version: 1, observations, overflow, pending: pending.size, peers}),
  }})
}
