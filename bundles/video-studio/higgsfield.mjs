// Provider workflow belongs to this authored agent. The machine supplies MCP,
// retained file transfers, State and Control; this module owns no credential,
// transport, retry loop, provider registry or background process.
function document(value) {
  const text = value?.parts?.[0]?.text;
  if (typeof text !== 'string') throw new Error('The MCP resource returned no original response document');
  return JSON.parse(text);
}

function result(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.error)
    throw new Error('Higgsfield refused the operation: ' + JSON.stringify(value));
  return value;
}

function selectTool(tools, catalog, binding, name) {
  const selected = catalog.filter(item => item.binding === binding && (name === undefined || item.operation === 'higgsfield/' + name));
  if (selected.length !== 1) throw new Error('The selected Tool is unavailable or ambiguous: ' + binding + (name ? '/' + name : ''));
  return {call: tools[selected[0].name], definition: selected[0]};
}

function connection(tools, profile, catalog) {
  if (profile?.kind !== 'higgsfield' || typeof profile.connection !== 'string' || !profile.connection
    || typeof profile.model !== 'string' || !profile.model || !Number.isFinite(profile.maxCredits) || profile.maxCredits <= 0)
    throw new Error('Higgsfield needs an explicit captured connection, model and finite project credit allowance');
  const describe = name => {
    const {definition} = selectTool(tools, catalog, profile.connection, name);
    return {name, inputSchema: definition.input?.document ? JSON.parse(definition.input.document) : definition.input};
  };
  const invoke = async (name, parameters) => result(document(await selectTool(tools, catalog, profile.connection, name).call(parameters)));
  return {invoke, describe};
}

function selectedRequest(profile, model, seconds, reference) {
  if (model.id !== profile.model || model.output_type !== 'video' || !Array.isArray(model.parameters))
    throw new Error('The selected model has no verified video catalog contract');
  const duration = model.parameters.find(parameter => parameter.name === 'duration');
  const choices = duration?.options?.filter(value => Number.isInteger(value) && value >= seconds).sort((a, b) => a - b);
  const generated = choices ? choices[0] : Number.isFinite(duration?.min) && Number.isFinite(duration?.max)
    ? Math.max(seconds, Math.ceil(duration.min)) : undefined;
  if (!Number.isInteger(generated) || generated < seconds || duration?.max !== undefined && generated > duration.max)
    throw new Error('The selected video model cannot cover this shot duration');
  const parameters = profile.parameters ?? {};
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) throw new Error('Video model parameters must be an object');
  for (const [name, value] of Object.entries(parameters)) {
    const parameter = model.parameters.find(item => item.name === name);
    // The provider's model catalog spells Boolean parameters "bool"; its MCP
    // request still carries JSON booleans. Keep this vocabulary in the agent.
    const type = parameter?.type === 'bool' ? 'boolean' : parameter?.type;
    if (!parameter || ['model', 'prompt', 'duration', 'count', 'aspect_ratio', 'medias', 'get_cost', 'use_unlim', 'folder_id'].includes(name)
      || !['number', 'integer', 'string', 'boolean'].includes(type)
      || (type === 'integer' ? !Number.isSafeInteger(value) : typeof value !== type)
      || parameter.options && !parameter.options.includes(value)
      || parameter.min !== undefined && !(typeof value === 'number' && value >= parameter.min)
      || parameter.max !== undefined && !(typeof value === 'number' && value <= parameter.max))
      throw new Error('Unsupported selected video model parameter: ' + name);
  }
  for (const parameter of model.parameters) {
    if (parameter.required === 'required' && !Object.hasOwn(parameters, parameter.name) && parameter.name !== 'duration')
      throw new Error('The selected video model requires an explicit parameter: ' + parameter.name);
  }
  if (['video_edit', 'video_extension', 'omni_reference'].includes(parameters.mode))
    throw new Error('This shot workflow requires text-to-video or a starting image, not an editing/reference-collection mode');
  if (parameters.draft === true) throw new Error('This film requires final video output rather than a draft continuation');
  if (!model.aspect_ratios?.includes('16:9')) throw new Error('The selected video model does not advertise the film aspect ratio');
  if (reference && !model.medias?.some(media => media.type === 'image' && media.roles?.includes('start_image')))
    throw new Error('The selected video model does not advertise a starting image');
  return {...parameters, model: model.id, count: 1, duration: generated, aspect_ratio: '16:9', use_unlim: false};
}

export async function higgsfieldPreflight(tools, profile, shots, images, catalog) {
  const {invoke, describe} = connection(tools, profile, catalog);
  for (const name of ['models_explore', 'generate_video', 'jobs_wait', ...(images ? ['media_upload', 'media_confirm'] : [])]) await describe(name);
  for (const id of ["web.download", ...(images ? ["web.upload"] : [])]) selectTool(tools, catalog, id);
  const discovered = await invoke('models_explore', {action: 'get', model_id: profile.model});
  const model = discovered.model ?? discovered;
  for (const shot of shots) selectedRequest(profile, model, shot.seconds, images);
  return model;
}

export async function higgsfieldClip(tools, project, save, args, catalog) {
  const profile = project.videoProvider;
  const pending = project.pending ?? {kind: 'clip', role: args.role, index: args.index};
  if (pending.kind !== 'clip' || pending.role !== args.role || pending.index !== args.index)
    throw new Error('Higgsfield video requires the original pending shot');
  const {invoke, describe} = connection(tools, profile, catalog);
  let operation = pending.higgsfield;
  if (!operation) {
    if (!Number.isInteger(args.seconds) || args.seconds < 1 || typeof args.prompt !== 'string' || !args.prompt.trim())
      throw new Error('Video generation requires the original shot prompt and selected duration');
    if (!project.higgsfieldModel) throw new Error('The project requires its original Higgsfield preflight before any generation');
    const model = project.higgsfieldModel;
    const parameters = selectedRequest(profile, model, args.seconds, args.reference);
    operation = pending.higgsfield = {phase: 'prepared', model: model.id, request: {params: {
      ...parameters, prompt: args.prompt}},
      reference: args.reference ?? null};
    project.pending = pending;
    await save();
  }
  if (operation.model !== profile.model) throw new Error('The saved shot belongs to another selected model');
  if (operation.phase === 'submitting' && !operation.jobId)
    throw new Error('The original Higgsfield submission has no confirmed job ID. Inspect its original call; do not submit it again.');
  if (!operation.jobId) {
    if (operation.phase === 'uploading') {
      // A lost PUT reply is not permission to repeat that write. Observe the
      // original provider object through the machine's ordinary GET resource.
      // Exact retained bytes establish upload completion without inventing a
      // PUT receipt or allocating another media ID.
      if (typeof operation.upload?.url !== 'string' || !operation.upload.media_id)
        throw new Error('The original reference upload has no observable provider object');
      const expected = await tools['files.read']({file: operation.reference, length: 0});
      if (typeof expected.sha256 !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(expected.sha256)
        || !Number.isSafeInteger(expected.bytes) || expected.bytes <= 0)
        throw new Error('The original reference has no complete retained file identity');
      const downloader = selectTool(tools, catalog, "web.download");
      const observed = await downloader.call({url: operation.upload.url, filename: expected.filename});
      if (observed.sha256 !== expected.sha256 || observed.bytes !== expected.bytes)
        throw new Error('The original provider upload does not match the retained reference; do not repeat the upload or generate video');
      operation.uploadObservation = observed;
      operation.phase = 'uploaded';
      await save();
    }
    if (operation.reference && !operation.mediaId && operation.phase === 'prepared') {
      const metadata = await tools['files.read']({file: operation.reference, length: 0});
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(metadata.mediaType)) throw new Error('The starting frame must be a retained raster image');
      const upload = (await invoke('media_upload', {filename: metadata.filename, content_type: metadata.mediaType, method: 'upload_url'})).uploads;
      if (!Array.isArray(upload) || upload.length !== 1 || upload[0].method !== 'PUT' || upload[0].content_type !== metadata.mediaType)
        throw new Error('Higgsfield returned an unsupported upload contract');
      operation.phase = 'uploading'; operation.upload = upload[0]; await save();
      const uploader = selectTool(tools, catalog, "web.upload");
      const receipt = await uploader.call({url: upload[0].upload_url, file: operation.reference});
      if (receipt.status !== 200 || !receipt.accepted) throw new Error('Higgsfield reference upload was not confirmed as HTTP 200');
      operation.uploadReceipt = receipt; operation.phase = 'uploaded'; await save();
    }
    if (operation.phase === 'uploaded') {
      const confirmation = await invoke('media_confirm', {type: 'image', media_id: operation.upload.media_id});
      const media = confirmation.results?.find(item => item.media_id === operation.upload.media_id);
      if (!media || media.status !== 'uploaded')
        throw new Error('Higgsfield did not confirm the original uploaded image: ' + JSON.stringify(confirmation));
      operation.mediaId = media.media_id; operation.phase = 'prepared';
      delete operation.upload; await save();
    }
    if (operation.mediaId) operation.request.params.medias = [{value: operation.mediaId, role: 'start_image'}];
    let quoted = await invoke('generate_video', {params: {...operation.request.params, get_cost: true}});
    if (quoted.notice) {
      const notice = quoted.notice, id = notice.data?.preset?.id;
      const contract = await describe('generate_video');
      const params = contract.inputSchema?.properties?.params;
      const variants = params?.anyOf ?? [params];
      if (notice.type !== 'preset_recommendation' || typeof id !== 'string' || !id.trim()
        || notice.data?.retry_literal_with?.declined_preset_id !== id
        || Object.keys(notice.data.retry_literal_with).length !== 1
        || quoted.results?.length || quoted.cost || operation.presetDecision || operation.request.params.declined_preset_id
        || !variants.some(variant => variant?.properties?.declined_preset_id?.type === 'string'))
        throw new Error('Higgsfield returned an unsupported or repeated preset recommendation');
      // The user selected this model and original film plan. A provider preset
      // is a different creative request: retain the notice and choose the
      // advertised literal path without changing the accepted prompt/model.
      operation.presetDecision = {notice, choice: 'literal', reason: 'Keep the selected model and original shot'};
      operation.request.params.declined_preset_id = id;
      await save();
      quoted = await invoke('generate_video', {params: {...operation.request.params, get_cost: true}});
    }
    const credits = quoted.cost?.credits_exact;
    if (quoted.notice || !Number.isFinite(credits) || credits < 0 || quoted.results?.length) throw new Error('Higgsfield did not return a generation-free exact quote');
    const already = project.higgsfieldCredits ?? 0;
    if (already + credits > profile.maxCredits) throw new Error('The quoted video exceeds this project’s selected Higgsfield credit allowance');
    // Reserve the quote before dispatch. Unknown charges keep this reservation;
    // it is not a USD conversion, account invoice or provider price guarantee.
    operation.quote = quoted.cost; operation.phase = 'submitting'; project.higgsfieldCredits = already + credits; await save();
    const completed = await invoke('generate_video', operation.request);
    const job = completed.jobs?.length === 1 ? completed.jobs[0] : undefined;
    if (!job?.job_id || job.status !== 'completed' || job.model !== profile.model || typeof job.result_url !== 'string')
      throw new Error('The original generation returned no matching completed video; inspect its retained call before further submission');
    operation.jobId = job.job_id; operation.phase = 'completed'; operation.resultUrl = job.result_url; await save();
  }
  if (operation.phase !== 'completed' || typeof operation.resultUrl !== 'string')
    throw new Error('The saved shot has no completed generation result; inspect its original call before continuing');
  const downloader = selectTool(tools, catalog, "web.download");
  const asset = await downloader.call({url: operation.resultUrl, filename: operation.jobId + '.mp4'});
  if (asset.mediaType !== 'video/mp4') throw new Error('The original completed job did not download as an MP4');
  return {assets: [{file: asset.file}], provider: {kind: 'higgsfield', connection: profile.connection, model: operation.model,
    jobId: operation.jobId, quote: operation.quote, originalUrl: operation.resultUrl}, billingUnknown: true};
}
