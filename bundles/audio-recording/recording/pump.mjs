export default async function (input, tools, context) {
  const state = {...input};
  const call = state.recording.callId, configuration = state.configuration;
  const stop = async reason => {
    if (state.stop) return;
    state.stop = {reason, outcome: null};
    try {state.stop.outcome = {status: 'completed', content: await tools["machine.call.send"]({call, content: {stop: true}})};}
    catch (error) {if (!error.outcome) throw error; state.stop.outcome = error.outcome;}
  };
  const work = [];
  for (let index = 0; index < configuration.parallelism; index++) {
    const page = await tools["machine.call.read"]({call, after: state.cursor, limit: 1, wait: 30000});
    state.cursor = page.cursor;
    if (page.outcome !== null) state.sourceOutcome = page.outcome;
    if (page.remaining > configuration.maxPending) await stop('retained-backlog');
    for (const record of page.records) {
      if (record.direction !== 'output') continue;
      const value = record.content, segment = value && value.segment;
      const sameDevice = segment && ['component', 'id', 'identity', 'instance'].every(key => segment.device?.[key] === configuration.device[key]);
      if (!sameDevice || segment.use !== call || value.sequence !== state.sequence || value.offset !== state.samples
        || segment.format?.encoding !== 'pcm_s16le' || segment.format.sampleRate !== 16000 || segment.format.channels !== 1
        || !Number.isSafeInteger(segment.samples) || segment.samples < 1 || segment.samples > 240000
        || !Array.isArray(segment.packets) || !segment.packets.length) {
        // Ask the original source to stop before refusing its output. Native
        // code still waits for attached work; a thrown error is not a stop signal.
        await stop('invalid-segment');
        throw new Error('Recording segment does not match the admitted source, sequence or finite PCM contract; inspect the original retained call output');
      }
      const source = {call, message: record.id, cursor: record.sequence, sequence: value.sequence, offset: value.offset, samples: segment.samples};
      state.sequence++; state.samples += segment.samples;
      const gaps = segment.packets.filter(packet => packet.discontinuity !== false).length;
      state.gaps += gaps;
      if (gaps && configuration.gapPolicy === 'stop') await stop('reported-gap');
      if (state.failed || state.stop?.reason === 'reported-gap') {
        state.skipped++;
        work.push(Promise.resolve({source, gaps, transcription: null, reason: 'Inference was not requested after the stop policy; original audio remains retained'}));
        continue;
      }
      work.push((async () => {
        let transcription;
        try {transcription = {status: 'completed', content: await tools.transcribe_segments({
          source: {id: call, ...segment.format, samples: segment.samples},
          segments: [{sequence: 0, startSample: 0, samples: segment.samples, pcm16: segment.pcm16}],
        })};}
        catch (error) {if (!error.outcome) throw error; transcription = error.outcome;}
        return {source, gaps, transcription};
      })());
    }
    state.done = page.outcome !== null && !page.more;
    if (state.done || !page.records.length) break;
  }
  // Waiting for a bounded window preserves publication order even when model
  // calls finish out of order. Previous windows remain only in History.
  for (const item of await Promise.all(work)) {
    if (item.transcription) {
      if (item.transcription.status === 'completed' && item.transcription.content.complete === true) state.transcribed++;
      else {state.failed++; await stop('transcription-failure');}
    }
    context.emit({type: 'recording.transcription', ...item});
  }
  return {...state, next: state.done ? 'done' : 'more'};
}
