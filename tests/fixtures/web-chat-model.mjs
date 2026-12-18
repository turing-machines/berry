import {appendFileSync, existsSync, watch} from 'node:fs'
import {once} from 'node:events'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {toolReceipt} from './openrouter-server.ts'

const echoRelease = Promise.withResolvers()
const stop = content => ({finish: 'stop', delta: {content}})
const call = (name, args) => ({finish: 'tool_calls', delta: {content: '', tool_calls: [
  {index: 0, id: name, type: 'function', function: {name, arguments: JSON.stringify(args)}},
]}})

async function webAnswer(input, messages, last, signal) {
  const current = input.messages.at(-1)
  const task = current?.parts?.find(part => part.text)?.text ?? (current?.parts ? 'List the attached filenames' : current)
  if (task === 'End this chat') return last ? stop('') : call('io_write', {value: 'Goodbye.'})
  if (task.startsWith('Prepare a report') && messages.some(turn => {
    if (turn.role !== 'user' || typeof turn.content !== 'string') return false
    try {return JSON.parse(turn.content).userInput?.includes('April only')} catch {return false}
  })) return stop('Report for April.')
  if (!last) {
    const progress = task.startsWith('Prepare a report') ? 'Preparing report'
      : task === 'Make a checklist' ? 'Preparing checklist' : current?.parts ? 'Inspecting attachments' : null
    return progress ? call('io_write', {value: {progress}}) : stop([...input.conversation.flatMap(turn => turn.messages), ...input.messages].join(' / '))
  }
  const {status, value} = toolReceipt(last.content)
  if (status !== 'completed') throw new Error('Failed ' + last.tool_call_id + ': ' + JSON.stringify(value))
  if (last.tool_call_id === 'io_write') {
    if (task.startsWith('Prepare a report')) {
      if (task.endsWith('clarification')) {
        const gate = process.env.BERRY_TEST_REPORT_GATE
        const events = watch(gate)
        try {
          if (!existsSync(gate + '/accepted')) await once(events, 'change', {signal: AbortSignal.any([signal, AbortSignal.timeout(15000)].filter(Boolean))})
        } finally {events.close()}
      }
      return stop('Report for all months.')
    }
    return current.content ? call('content_read', {operand: current.content}) : call('gen_ui', {input: 'An A2UI checklist'})
  }
  if (last.tool_call_id === 'ui_publish') return stop('Check each packed item.')
  if (last.tool_call_id === 'content_read') {
    const files = value.parts.filter(part => part.file)
    if (task === 'Inspect mixed attachments') {
      const blocks = messages.slice(messages.indexOf(last) + 1).flatMap(item => Array.isArray(item.content) ? item.content : [])
      const images = blocks.filter(block => block.type === 'image_url').map(block => block.image_url.url)
      const digest = images[0] && createHash('sha256').update(Buffer.from(images[0].split(',')[1], 'base64')).digest('hex')
      // A tool receipt describes every retained file. Only native blocks carry the bytes.
      const delivered = images.map(url => url.slice(5, url.indexOf(';')))
      const omitted = files.flatMap(({mediaType}) => {
        const index = delivered.indexOf(mediaType)
        if (index < 0) return [mediaType]
        delivered.splice(index, 1)
        return []
      })
      if (delivered.length) throw new Error('Unexpected image in the provider request')
      return stop(JSON.stringify({digest, omitted}))
    }
    if (task === 'Open the Word document body') return call('archive_read', {file: files[0].file})
    if (task === 'List the attached filenames') return stop(files.map(part => part.filename).join(', '))
    return call('files_read', {file: files[0].file})
  }
  if (last.tool_call_id === 'archive_read') {
    if (value.file) return stop(value.sha256)
    return call('archive_read', {file: value.source, index: value.document.entries.find(entry => entry.name === 'word/document.xml').index})
  }
  if (last.tool_call_id === 'files_read') return stop(value.data ?? value.error)
  const catalogId = value.match(/urn:berry:a2ui:forms:\d+/)?.[0]
  return call('ui_publish', {format: 'a2ui', title: 'Checklist', fallback: 'Pack a bag', actions: [], document: [
    {version: 'v0.9.1', createSurface: {surfaceId: 'list', catalogId}},
    {version: 'v0.9.1', updateComponents: {surfaceId: 'list', components: [
      {id: 'root', component: 'CheckBox', label: 'Pack a bag', value: {path: '/packed'}},
    ]}},
    {version: 'v0.9.1', updateDataModel: {surfaceId: 'list', value: {packed: false}}},
  ]})
}
const send = globalThis.fetch
const refused = new Set()
globalThis.fetch = async (resource, init) => {
  const url = resource instanceof Request ? resource.url : String(resource)
  if (url === 'https://openrouter.ai/api/v1/key') return Response.json({})
  if (url === 'https://api.anthropic.com/v1/models?limit=100') return Response.json({data: [
    {id: 'claude-haiku-4-5-20251001', max_input_tokens: 200000, max_tokens: 64000, capabilities: {effort: {supported: false}}},
  ]})
  const log = process.env.BERRY_TEST_SESSION_REQUESTS
  if (log) {
    const {pathname} = new URL(url)
    if (pathname === '/sessions' || pathname.startsWith('/sessions/'))
      appendFileSync(log, init.method + ' ' + pathname + '\n')
  }
  if (String(resource) === 'https://mcp.exa.ai/mcp') {
    const request = JSON.parse(init.body)
    const result = request.method === 'server/discover'
      ? {resultType: 'complete', supportedVersions: ['2026-07-28'], capabilities: {tools: {}}, serverInfo: {name: 'web', version: '1'}}
      : {resultType: 'complete', ttlMs: 60000, cacheScope: 'private', tools: ['web_search_exa', 'web_fetch_exa'].map(name => ({name, inputSchema: {type: 'object'}}))}
    return Response.json({jsonrpc: '2.0', id: request.id, result})
  }
  if (String(resource) === 'https://openrouter.ai/api/v1/systemone') {
    const {model, questions} = JSON.parse(init.body)
    const choice = Object.hasOwn(questions.$.criteria, 'a2ui.md') ? 'a2ui.md' : 'ui.a2ui'
    const probabilities = Object.fromEntries(Object.keys(questions.$.criteria).map(key => [key, Number(key === choice)]))
    return Response.json({model, answers: {$: {type: 'choice', choice, confidence: 1, probabilities}}, usage: {input_tokens: 32, output_tokens: 1}})
  }
  if (String(resource) !== 'https://openrouter.ai/api/v1/chat/completions') return send(resource, init)
  const {model, messages, tools, response_format} = JSON.parse(init.body)
  const names = tools?.map(tool => tool.function.name) ?? []
  const raw = messages.find(turn => turn.role === 'user').content
  const last = messages.findLast(message => message.role === 'tool')
  const toolCall = (name, args) => call(name, args)
  let response
  if (names.includes('package_list')) {
    const userTurns = messages.filter(m => m.role === 'user')
    let payload = JSON.parse(userTurns[0].content)
    let turnStart = 0
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role !== 'user') continue
      try {
        const parsed = JSON.parse(messages[i].content)
        const fromExchanges = Array.isArray(parsed?.exchanges)
          ? parsed.exchanges.findLast(ex => Array.isArray(ex?.userInput) && ex.userInput.length)?.userInput?.at(-1)
          : undefined
        const update = parsed?.userInput?.at(-1) ?? fromExchanges
        if (typeof update === 'string' || typeof update?.message === 'string') {
          payload = typeof update === 'string' ? {...payload, message: update} : update
          turnStart = i
          break
        }
        if (typeof parsed?.message === 'string') {
          payload = parsed
          turnStart = i
          break
        }
      } catch {}
    }
    const {message, session} = payload
    const portableTools = []
    for (const msg of messages.slice(turnStart)) {
      if (msg.role !== 'user' || typeof msg.content !== 'string') continue
      try {
        const parsed = JSON.parse(msg.content)
        if (!Array.isArray(parsed?.exchanges)) continue
        let exStart = 0
        for (let j = parsed.exchanges.length - 1; j >= 0; j--) {
          if (Array.isArray(parsed.exchanges[j]?.userInput) && parsed.exchanges[j].userInput.length) {exStart = j; break}
        }
        for (const ex of parsed.exchanges.slice(exStart)) {
          for (const [idx, c] of (ex.calls ?? []).entries()) {
            portableTools.push({role: 'tool', tool_call_id: c.binding, content: JSON.stringify(ex.results?.[idx]?.outcome ?? null)})
          }
        }
      } catch {}
    }
    const turnTools = [...portableTools, ...messages.slice(turnStart).filter(m => m.role === 'tool')]
    const turnLast = turnTools.at(-1)
    const result = turnLast && toolReceipt(turnLast.content)
    const sawNote = messages.some(m => typeof m.content === 'string' && m.content.includes('Read my note'))
    if (message === 'Get the Oslo weather from the MCP example server') {
      const server = {command: process.execPath, args: [fileURLToPath(import.meta.resolve('@modelcontextprotocol/sdk/examples/server/mcpServerOutputSchema.js'))]}
      if (!turnLast) response = toolCall('mcp_list', {server})
      else if (result.status !== 'completed') response = stop('MCP failed: ' + JSON.stringify(result.value))
      else if (turnLast.tool_call_id === 'mcp_list') {
        const tool = result.value.tools.find(tool => tool.name === 'get_weather')
        response = tool ? toolCall('mcp_call', {server, tool: tool.name, arguments: {city: 'Oslo', country: 'NO'}}) : stop('Weather tool unavailable.')
      } else if (turnLast.tool_call_id === 'mcp_call') response = toolCall('mcp_close', {server})
      else if (result.value.closed) {
        const reply = turnTools.find(turn => turn.tool_call_id === 'mcp_call')
        const {temperature, conditions} = toolReceipt(reply.content).value.structuredContent
        response = stop('MCP weather: ' + temperature.celsius + ' C, ' + conditions)
      } else response = stop('MCP connection was not closed.')
    } else if (message === 'Save the second PDF page') {
      if (!turnLast) response = toolCall('files_retain', {path: 'report.pdf', filename: 'report.pdf', mediaType: 'application/pdf'})
      else if (result.status !== 'completed') response = stop('PDF operation failed: ' + JSON.stringify(result))
      else if (turnLast.tool_call_id === 'files_retain') response = toolCall('pdf_edit', {file: result.value.file, filename: 'second.pdf', pages: [2]})
      else if (turnLast.tool_call_id === 'pdf_edit') response = toolCall('files_export', {file: result.value.file, path: 'second.pdf'})
      else response = stop('Saved second PDF page.')
    } else if (message === 'Run the gated job' || message === 'To Osaka') {
      const observation = JSON.parse(messages.at(-1).content)
      if (observation.userInput?.includes('To Osaka')) response = stop('Updated destination: Osaka')
      else if (observation.userInput?.some(value => value?.destination)) response = stop('Updated destination: ' + observation.userInput.map(value => value.destination).join(', '))
      else if (observation.toolResults) response = stop('Job result: ' + observation.toolResults[0].outcome.value.stdout.trim())
      else if (turnLast) response = stop('Job already finished.')
      else response = toolCall('computer_exec', {command: 'node', args: ['-e',
        "const fs = require('node:fs'); const w = fs.watch('.', () => { if (fs.existsSync('release')) { w.close(); console.log('released') } }); fs.writeFileSync('waiting', 'ready')"]})
    } else if (message === 'Release echo') {
      echoRelease.resolve()
      response = stop('Released the worker.')
    } else if (message.startsWith('[Background session completed:')) {
      response = stop('Background delivered: ' + (message.match(/async-bg/)?.[0] ?? 'done'))
    } else if (message === 'Start background echo') {
      if (names.includes('session_wait')) response = stop('Blocking wait offered to the assistant')
      else if (!turnLast) response = toolCall('package_read', {name: 'example.echo'})
      else if (turnLast.tool_call_id === 'package_read') {
        const hasInputs = result.value?.input && result.value.entries?.gated
        if (!hasInputs) response = stop('ERROR: package_read missing inputs schema')
        else response = toolCall('package_run', {name: 'example.echo', entry: 'gated', input: {name: 'async-bg'}, title: 'Async background echo'})
      } else if (turnLast.tool_call_id === 'package_run') {
        response = Object.keys(result.value).join() === 'sessionId'
          ? toolCall('watch_session', {sessionId: result.value.sessionId, label: 'example.echo'}) : stop('Unexpected launch fields')
      } else response = stop('Launched background echo.')
    } else if (message.startsWith('File ')) response = stop('Received files: ' + (message.match(/^File [^\n]+/gm) ?? []).join(' | '))
    else if (message === 'show code and diff') response = stop('```ts\nexport const timeout = 30_000;\n```\n\n```diff\n  -const timeout = 10_000;\n  +const timeout = 30_000;\n```')
    else if (message === 'Rename this session') response = turnLast
      ? stop('Renamed to: ' + result.value.title) : toolCall('session_rename', {sessionId: session, title: 'Agent renamed session'})
    else if (message === 'Inspect workspace revision') {
      const updated = messages.some(m => m.role === 'system' && m.content.includes('Revision witness'))
      const prior = messages.some(m => typeof m.content === 'string' && m.content.includes('Agent terminal size:'))
      response = stop(updated
        ? prior ? 'Updated assistant with previous context.' : 'Updated assistant with fresh context.'
        : prior ? 'Original assistant with previous context.' : 'Original assistant with fresh context.')
    }
    else if (message === 'Which agents are installed?') response = turnLast
      ? stop('Installed agents: ' + result.value.items.map(r => r.name).join(', ')) : toolCall('package_list', {runnable: true})
    else if (message === 'Which models are configured?') response = turnLast
      ? stop('Runtime defaults: ' + result.value.models.map(row => row.kind + ' ' + row.model + ' (' + row.provider + ')').join(', '))
      : toolCall('runtime_models_list', {})
    else if (message === 'Select the OpenRouter classifier') response = turnLast
      ? stop('Selected classifier ' + result.value.models[0].model)
      : toolCall('runtime_models_select', {kind: 'classification', provider: 'openrouter', model: 'typesafe/jev-1.13'})
    else if (message === 'Set the call limit to 255') {
      if (!turnLast) response = toolCall('runtime_config_read', {})
      else if (turnLast.tool_call_id === 'runtime_config_read') response = toolCall('runtime_config_update', {expected: result.value.revision, config: {callsPerInput: 255}})
      else response = stop('Runtime call limit is ' + result.value.config.callsPerInput)
    }
    else if (message === 'Show my document') response = turnLast ? stop('Document shared.') : toolCall('show_document', {path: 'panel note.md'})
    else if (message === 'open a terminal and check size') {
      if (!turnLast) response = toolCall('terminal_open', {})
      else if (turnLast.tool_call_id === 'terminal_open') response = toolCall('terminal_type', {
        terminal_id: result.value.terminal_id, chars: `echo ${result.value.rows} ${result.value.cols}`, keys: ['Enter'],
      })
      else response = stop('Agent terminal size: ' + (result.value.lines ?? []).find(l => /^\d+\s+\d+$/.test(l.trim()))?.trim())
    } else if (message === 'run in my terminal') {
      if (!turnLast) response = toolCall('terminal_list', {})
      else if (turnLast.tool_call_id === 'terminal_list') {
        const id = result.value.items[0]?.terminal_id
        response = id
          ? toolCall('terminal_type', {terminal_id: id, chars: 'echo agent-co-owned', keys: ['Enter']})
          : stop('No open terminal found.')
      } else response = stop('Terminal saw: ' + (result.value.lines ?? []).find(l => l.includes('agent-co-owned') && !l.includes('echo'))?.trim())
    } else if (message === 'run the workspace program') {
      if (!turnLast) response = toolCall('computer_exec', {command: 'node', args: ['-p', '6 * 7'], cwd: '.'})
      else response = stop('| Program | Result |\n|---|---|\n| `demo` | **' + result.value.stdout.trim() + '** |')
    } else if (message === 'Read the earlier exchange') {
      if (result?.value.entries.some(row => row.type === 'io.output' && typeof row.content === 'string'
        && row.content.startsWith('Installed agents: '))) response = stop('Read earlier reply.')
      else if (!turnLast || result.value.next) response = toolCall('history_read_entries',
        {sessionId: session, order: 'desc', limit: 100, ...(turnLast && {cursor: result.value.next})})
      else response = stop('Missing reply.')
    } else if (message === 'Revise my note twice') {
      const path = 'note.txt'
      const replacement = Array.from({length: 12}, (_, i) => '+Revision ' + (i + 1)).join('\n')
      if (!turnLast) response = toolCall('files_inspect', {path})
      else if (result.status !== 'completed') response = stop('Revision failed.')
      else if (turnLast.tool_call_id === 'files_inspect') response = toolCall('files_edit', {input: [
        '*** Begin Patch',
        `*** Update File: ${path} ${result.value.version}`,
        '@@',
        '-    Workspace witness',
        replacement,
        '*** End Patch',
      ].join('\n')})
      else if (messages.slice(turnStart).filter(m => m.tool_call_id === 'files_edit').length === 1) response = toolCall('files_edit', {input: [
        '*** Begin Patch',
        `*** Update File: ${path} ${result.value.files[0].version}`,
        '@@',
        '-Revision 10',
        '+Revised ten',
        ' Revision 11',
        '-Revision 12',
        '+Final revision',
        '*** End Patch',
      ].join('\n')})
      else response = stop('Note revised twice.')
    } else if (message === 'Delete it' && sawNote) {
      if (!turnLast) response = toolCall('files_inspect', {path: 'note.txt'})
      else if (turnLast.tool_call_id === 'files_inspect') response = toolCall('files_delete', {path: result.value.path, version: result.value.version})
      else response = stop(result.status === 'completed' ? 'Removed note.txt.' : 'Removal failed.')
    } else if (message === 'Read my note' && !turnLast) response = toolCall('files_read_text', {path: 'note.txt'})
    else if (!turnLast) response = toolCall('package_run', message === 'Start word counter'
      ? {name: 'example.html-word-count'} : {name: 'example.tui-chat', input: message})
    else response = stop(turnLast.tool_call_id === 'package_run' ? result.value.url ?? 'Started session ' + result.value.sessionId : result.value.content)
  } else if (raw === '{"name":"async-bg"}') {
    await echoRelease.promise
    response = stop(JSON.parse(raw).name)
  } else if (names.includes('history_read_entries')) {
    const input = JSON.parse(raw)
    const line = input.messages?.at(-1) ?? input.message
    if (line === 'retry once' && !refused.has(init.body)) {
      refused.add(init.body)
      return Response.json({error: {code: 503, message: 'Private provider detail', metadata: {error_type: 'provider_overloaded'}}},
        {status: 503, headers: {'retry-after': '1'}})
    }
    response = line === 'interrupted' ? {finish: null, delta: {content: ''}}
      : input.messages ? await webAnswer(input, messages, last, init.signal) : stop([...input.conversation.map(turn => turn.message), line].join(' / '))
  } else {
    const system = messages.find(turn => turn.role === 'system')?.content ?? ''
    // Some models receive the result schema in their instructions instead of response_format.
    const suffix = /\n\n[^\n]+\n(\{[^\n]+\})$/.exec(system)
    const schema = suffix && JSON.parse(suffix[1]).properties?.result
    const prompt = schema ? system.slice(0, suffix.index) : system
    const echo = JSON.stringify([prompt.trim(), raw])
    const output = response_format?.json_schema?.schema?.properties?.result ?? schema
    let result
    if (output?.properties?.title) {
      const {message, current} = JSON.parse(raw)
      const topic = {
        'show code and diff': 'Code diff showcase',
        'Start background echo': 'Background echo run',
        'Which agents are installed?': 'Installed agent inventory',
        'Read my note': 'Workspace notes',
        'Run the gated job': 'Workspace job',
        'To Osaka': 'Osaka route planning',
        'open a terminal and check size': 'Terminal size check',
      }[message.split('\n').at(-1)]
      result = {title: topic && topic !== current ? topic : null}
    } else if (output?.anyOf?.some(branch => branch.properties?.openSuppliedLinks)) {
      result = {instruction: JSON.parse(raw).question, openSuppliedLinks: false}
    } else {
      result = tools?.length ? raw : echo
    }
    response = stop(response_format || schema ? JSON.stringify({result}) : result)
  }
  const choice = {index: 0, delta: response.delta, finish_reason: response.finish}
  const usage = names.includes('package_list') ? {prompt_tokens: 12, completion_tokens: 4, total_tokens: 16} : undefined
  return new Response('data: ' + JSON.stringify({id: 'reply', model, choices: [choice], usage}) + '\n\ndata: [DONE]\n\n',
    {headers: {'content-type': 'text/event-stream'}})
}
