const size = value => encodeURIComponent(value).replace(/%[0-9A-F]{2}/g, 'x').length;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export async function readHistory(input, tools, invocation) {
  const history = input.history, native = !history.thread;
  const identity = JSON.stringify(native ? [history.source, history.agent, history.session.$ref] : [history.thread]);
  if (input.cursor && input.after !== undefined || native && input.after !== undefined) throw new Error('Use a returned cursor, or refresh Berry history with its completed checkpoint.');
  const cursor = input.cursor ? {...input.cursor} : {history: identity, position: input.after ?? 0, field: 0, offset: 0, chunk: 0, entry: 0};
  if (input.original) {
    const selected = input.original, source = selected.history;
    if (input.cursor || input.after !== undefined || !source
      || JSON.stringify(native ? [source.source, source.agent, source.session?.$ref] : [source.thread]) !== identity
      || !Number.isSafeInteger(selected.position) || selected.position < 0 || typeof selected.value !== 'string'
      || !Array.isArray(selected.path) || !Number.isSafeInteger(selected.startByte) || selected.startByte < 0
      || !Number.isSafeInteger(selected.endByte) || selected.endByte <= selected.startByte || selected.endByte - selected.startByte > 2048
      || typeof selected.digest !== 'string' || native && typeof selected.transcript !== 'string') throw new Error('Select one exact original span from this history.');
    cursor.position = selected.position;
    if (selected.transcript) cursor.transcript = {$ref: selected.transcript};
  }
  if (cursor.history !== identity || ['position', 'field', 'offset', 'chunk', 'entry'].some(key => !Number.isSafeInteger(cursor[key]) || cursor[key] < 0)) throw new Error('History cursor does not belong to this source.');
  const values = new Map();
  let nativeReader, context = {};
  const read = async (value, path, offset, limit) => {
    const selection = {value, path, offset, limit};
    const page = native ? await nativeReader({native: history.session, transcript: cursor.transcript, read: selection})
      : await tools['machine.thread.read']({thread: history.thread, record: {position: cursor.position, read: selection}});
    if (native) context.cwd = page.cwd;
    else if (page.agent?.title ?? page.description) context.title = page.agent?.title ?? page.description;
    return page;
  };
  const original = async (value, path = []) => {
    const key = JSON.stringify([value, path]);
    if (values.has(key)) return values.get(key);
    let offset = 0, text = '', digest, encoding, bytes;
    for (let count = 0; count < 64; count++) {
      const page = await read(value, path, offset, 32768);
      if (typeof page.text !== 'string' || page.offset !== offset || page.bytes > 1048576
        || digest !== undefined && (digest !== page.digest || encoding !== page.encoding || bytes !== page.bytes)) throw new Error('Original content is unavailable or exceeds the bounded history reader. No source was substituted.');
      digest = page.digest; encoding = page.encoding; bytes = page.bytes; text += page.text;
      if (page.next === null) {
        if (size(text) !== bytes) throw new Error('Original content is incomplete.');
        const result = {value: encoding === 'utf8' ? text : JSON.parse(text), digest};
        values.set(key, result); return result;
      }
      if (!Number.isSafeInteger(page.next) || page.next <= offset) throw new Error('Content cursor did not advance.');
      offset = page.next;
    }
    throw new Error('Original content exceeds the bounded read allowance.');
  };
  let replayCoverage = cursor.coverage ?? 'complete';
  if (native) {
    const path = '$.machine.agents';
    const catalog = await tools['machine.catalog.read']({query: {path, id: history.agent, limit: 1}});
    const agent = catalog.values[path].items[0];
    if (agent?.connections?.['acp.session'] !== history.source + '.session'
      || !invocation.catalog().some(tool => tool.binding === history.source + '.history')) throw new Error('Original native history access is unavailable or not granted.');
    nativeReader = tools[invocation.catalog().find(tool => tool.binding === history.source + '.history').name];
    context = {harness: agent.title, location: agent.description};
    if (!cursor.transcript) {
      const replay = await tools.read_session(history);
      cursor.transcript = replay.transcript;
    }
  } else {
    const page = await tools['machine.thread.read']({thread: history.thread, after: cursor.position, limit: 1,
      ...(cursor.until === undefined ? {} : {until: cursor.until})});
    cursor.until = page.until;
    if (page.agent?.title ?? page.description) context.title = page.agent?.title ?? page.description;
    if (cursor.transcript) {
      const record = page.records[0];
      const content = record && (await original(record.content)).value;
      if (record?.direction !== 'output' || content?.type !== 'conversation.history' || content.transcript?.$ref !== cursor.transcript.$ref)
        throw new Error('Transcript cursor is not attached to this original conversation record.');
    }
  }
  if (input.original) {
    const selected = input.original, length = selected.endByte - selected.startByte;
    const page = await read({$ref: selected.value}, selected.path, selected.startByte, Math.max(4, length));
    if (page.encoding !== 'utf8' || page.digest !== selected.digest || page.offset !== selected.startByte || size(page.text) !== length)
      throw new Error('The original text span does not match this locator. No substitute was returned.');
    return {history, items: [{text: page.text, ...context, source: {history, position: cursor.position,
      ...(cursor.transcript ? {transcript: cursor.transcript.$ref} : {}), value: selected.value, path: selected.path,
      digest: page.digest, startByte: selected.startByte, endByte: selected.endByte}}], cursor: null, checkpoint: null,
      coverage: {projection: 'original-text-span', complete: true}};
  }
  const items = [], skipped = [];
  let finished = false, observedTotal, steps = 0;
  const fields = content => {
    let path = [];
    if (object(content) && content.type === 'response.completed') {content = content.response?.content; path = ['response', 'content'];}
    else if (object(content) && typeof content.type === 'string') return [];
    if (typeof content === 'string') return [{path, text: content}];
    if (object(content) && Array.isArray(content.parts)) return content.parts.flatMap((part, index) => typeof part?.text === 'string' ? [{path: [...path, 'parts', index, 'text'], text: part.text}] : []);
    return [];
  };
  while (items.length < (input.limit ?? 8) && steps++ < 32) {
    let selected, value, locator, role, at;
    if (cursor.transcript) {
      const manifest = (await original(cursor.transcript)).value;
      if (manifest.type !== 'conversation.transcript' || manifest.version !== 1 || !Array.isArray(manifest.chunks)
        || !['complete', 'partial', 'unavailable'].includes(manifest.coverage)
        || native && manifest.source?.$ref !== history.session.$ref) throw new Error('Transcript does not identify the selected original history.');
      if (manifest.coverage !== 'complete') replayCoverage = cursor.coverage = manifest.coverage;
      if (cursor.chunk >= manifest.chunks.length) {
        if (cursor.chunk !== manifest.chunks.length || cursor.entry || cursor.offset || cursor.field) throw new Error('Transcript cursor is outside its capture.');
        if (native) {finished = true; break;}
        delete cursor.transcript; cursor.chunk = 0; cursor.position++; continue;
      }
      value = manifest.chunks[cursor.chunk];
      const entries = (await original(value)).value;
      if (!Array.isArray(entries) || cursor.entry > entries.length) throw new Error('Transcript chunk is unavailable.');
      if (cursor.entry === entries.length) {cursor.entry = 0; cursor.chunk++; continue;}
      const entry = entries[cursor.entry];
      if (!object(entry) || typeof entry.text !== 'string' || !['user', 'assistant', 'activity'].includes(entry.role)) throw new Error('Invalid original transcript entry.');
      if (entry.role === 'activity') {skipped.push({entry: entry.ordinal, reason: 'native-activity'}); cursor.entry++; continue;}
      selected = [{path: [cursor.entry, 'text'], text: entry.text}];
      locator = {history, position: cursor.position, transcript: cursor.transcript.$ref, chunk: cursor.chunk, entry: cursor.entry, ordinal: entry.ordinal};
      role = entry.role; at = entry.at;
    } else {
      const page = await tools['machine.thread.read']({thread: history.thread, after: cursor.position, limit: 1, ...(cursor.until === undefined ? {} : {until: cursor.until})});
      cursor.until = page.until; observedTotal = page.total;
      if (!page.records.length) {finished = true; break;}
      const record = page.records[0];
      value = record.content;
      const content = (await original(value)).value;
      if (record.direction === 'output' && content?.type === 'conversation.history' && content.transcript?.$ref) {
        cursor.transcript = content.transcript; continue;
      }
      if (record.kind !== 'message') {skipped.push({position: cursor.position, reason: 'progress'}); cursor.position++; continue;}
      selected = fields(content);
      locator = {history, position: cursor.position, execution: record.executionId, sequence: record.sequence};
      role = record.direction === 'input' ? record.source ? 'external-input' : 'user' : 'assistant'; at = record.at;
    }
    if (cursor.field > selected.length) throw new Error('History text cursor is outside its original message.');
    if (cursor.field === selected.length) {
      if (!selected.length) skipped.push({position: cursor.position, reason: 'non-text-or-control'});
      cursor.field = 0; cursor.offset = 0;
      if (cursor.transcript) cursor.entry++; else cursor.position++;
      continue;
    }
    const field = selected[cursor.field];
    const page = await read(value, field.path, cursor.offset, 2048);
    if (page.encoding !== 'utf8' || typeof page.text !== 'string' || page.offset !== cursor.offset) throw new Error('Original text span is unavailable.');
    if (page.text.trim()) items.push({text: page.text, role, ...(at === undefined ? {} : {at}), ...context,
      source: {...locator, value: value.$ref, path: field.path, digest: page.digest, startByte: page.offset, endByte: page.offset + size(page.text)},
      document: native ? history.session.$ref + ':' + locator.ordinal : history.thread + ':' + cursor.position + (cursor.transcript ? ':' + locator.ordinal : ''),
      field: cursor.field, complete: page.next === null});
    else skipped.push({position: cursor.position, field: cursor.field, offset: cursor.offset, reason: 'empty-or-whitespace-span'});
    if (page.next === null) {cursor.field++; cursor.offset = 0;} else cursor.offset = page.next;
  }
  return {history, items, skipped, cursor: finished ? null : cursor,
    checkpoint: !native && finished ? {after: cursor.until} : null,
    coverage: {projection: 'original-text-messages', complete: finished && replayCoverage === 'complete', replay: replayCoverage,
      ...(native ? {capture: cursor.transcript} : {until: cursor.until, observedTotal: observedTotal ?? cursor.until})}};
}
