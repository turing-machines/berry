/**
 * Record through the selected microphone and transcribe ordered finite PCM segments. Send {stop: true} to stop the original source and drain its accepted segments.
 * @param {{device: {package: string, id: string, identity: string, instance: string}, seconds: number, parallelism: number, maxPending: number, gapPolicy: "stop" | "transcribe"}} input
 */
export async function record_transcribe(input, ctx) {
  if (!Number.isInteger(input.seconds) || input.seconds < 1 || input.seconds > 3600) throw new RangeError("Invalid input")
  if (!Number.isInteger(input.parallelism) || input.parallelism < 1 || input.parallelism > 2) throw new RangeError("Invalid input")
  if (!Number.isInteger(input.maxPending) || input.maxPending < 1 || input.maxPending > 32) throw new RangeError("Invalid input")
  const microphone = await ctx.call('microphone.record', {device: input.device, seconds: input.seconds})
  const recording = {callId: microphone.id}
  await ctx.io.write({type: 'recording.started', recording})
  let stop = null, segments = 0, samples = 0, transcribed = 0, failed = 0, skipped = 0, reportedGaps = 0
  let firstGap = null
  async function stopSource(reason) {
    if (stop) return
    stop = {reason, receipt: null}
    try {
      const sent = await (await ctx.call('call_send', {call: microphone.id, value: {stop: true}})).wait()
      if (sent.status === 'completed') stop.receipt = sent.value
      else stop.error = typeof sent.value === 'string' ? sent.value : sent.status
    } catch (error) {stop.error = String(error.message)}
  }
  function observe({sequence, offset, segment}) {
    if (!segment || !['package', 'id', 'identity', 'instance'].every(key => segment.device?.[key] === input.device[key])
      || segment.use !== microphone.id
      || sequence !== segments || offset !== samples || segment.format?.encoding !== 'pcm_s16le'
      || segment.format.sampleRate !== 16000 || segment.format.channels !== 1 || !Number.isSafeInteger(segment.samples)
      || segment.samples < 1 || segment.samples > 240000 || offset + segment.samples > input.seconds * 16000
      || !Array.isArray(segment.packets) || !segment.packets.length || typeof segment.pcm16 !== 'string')
      throw new Error('Recording segment does not match the admitted device, sequence or finite PCM contract')
    const gaps = segment.packets.filter(packet => packet?.discontinuity !== false).length
    segments++
    samples += segment.samples
    reportedGaps += gaps
    return {source: {call: segment.use, sequence, offset, samples: segment.samples}, segment, gaps}
  }
  async function transcribe({source, segment, gaps}) {
    if (failed || firstGap !== null && source.sequence >= firstGap)
      return {source, gaps, transcription: null}
    const child = await ctx.call('berry.audio/transcribe_segments', {
      source: {id: source.call, ...segment.format, samples: source.samples},
      segments: [{sequence: 0, startSample: 0, samples: source.samples, pcm16: segment.pcm16}],
    })
    return {source, gaps, transcription: await child.wait()}
  }

  // Read the original flow concurrently with bounded ASR. Publish the oldest
  // admitted interval first, even when a later inference completes sooner.
  const control = () => ctx.io.read().then(message => ({control: message}))
  let inputEvent = control()
  let sourceEvent = null, eof = false
  const queued = [], active = []
  while (!eof || queued.length || active.length) {
    while (active.length < input.parallelism && queued.length) {
      const result = transcribe(queued.shift()).then(item => ({item}))
      void result.catch(() => {})
      active.push(result)
    }
    if (!eof && !sourceEvent && queued.length <= input.maxPending)
      sourceEvent = microphone.read().then(message => ({source: message}))
    const event = await Promise.race([active[0], inputEvent, sourceEvent].filter(Boolean))
    if ('control' in event) {
      inputEvent = null
      if (!event.control.done) {
        if (event.control.value?.stop !== true || Object.keys(event.control.value).length !== 1) {
          await stopSource('invalid-input')
          throw new Error('Recording accepts only {stop: true}')
        }
        await stopSource('requested')
        inputEvent = control()
      }
    } else if ('source' in event) {
      sourceEvent = null
      eof = event.source.done
      if (eof) continue
      let interval
      try {interval = observe(event.source.value)}
      catch (error) {await stopSource('invalid-segment'); throw error}
      if (interval.gaps && input.gapPolicy === 'stop' && firstGap === null) {
        firstGap = interval.source.sequence
        await stopSource('reported-gap')
      }
      queued.push(interval)
      if (queued.length > input.maxPending) await stopSource('retained-backlog')
    } else {
      active.shift()
      const {transcription} = event.item
      if (transcription === null) skipped++
      else if (transcription.status === 'completed' && transcription.value.complete) transcribed++
      else {failed++; await stopSource('transcription-failure')}
      await ctx.io.write({type: 'recording.transcription', ...event.item})
    }
  }
  const sourceOutcome = await microphone.wait(), observed = sourceOutcome.value
  // A stop request can race with natural EOF while retained PCM is draining.
  // Its receipt describes Port admission. The original source and ASR outcomes
  // establish whether every requested sample was captured and transcribed.
  const complete = sourceOutcome.status === 'completed' && observed?.status === 'complete'
    && observed.stop === 'confirmed' && observed.drain === 'confirmed' && observed.segments === segments
    && observed.samples === samples && samples === input.seconds * 16000 && transcribed === segments && !reportedGaps
  return {recording, sourceOutcome, segments, samples, transcribed, failed, skipped, reportedGaps, stop, complete}
}
