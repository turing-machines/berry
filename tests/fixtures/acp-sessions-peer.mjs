// Independent ACP peer and native store, used only in isolated qualification.
import {createInterface} from 'node:readline'
import {readFileSync, writeFileSync, appendFileSync, existsSync} from 'node:fs'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
const home = process.env.HOME, file = join(home, 'sessions.json'), logFile = join(home, 'sessions.log')
const read = () => JSON.parse(readFileSync(file, 'utf8'))
const save = value => writeFileSync(file, JSON.stringify(value))
const log = value => appendFileSync(logFile, JSON.stringify(value) + '\n')
const send = value => process.stdout.write(JSON.stringify({jsonrpc: '2.0', ...value}) + '\n')
const result = (id, result) => send({id, result})
const failure = (id, code) => send({id, error: {code, message: 'Controlled refusal'}})
const update = (id, value) => send({method: 'session/update', params: {sessionId: id, update: value}})
let selected
const scan = randomUUID()
log({method: 'process', cwd: process.cwd()})
for await (const line of createInterface({input: process.stdin})) {
  const request = JSON.parse(line), params = request.params ?? {}
  if (!request.method) {log({response: request.id, result: request.result, error: request.error}); continue}
  log({method: request.method, params})
  if (request.method === 'initialize') {
    result(request.id, {protocolVersion: 1, agentInfo: {name: 'Native session witness', version: '1'}, agentCapabilities: {
      ...(!existsSync(join(home, 'resume-only')) ? {loadSession: true} : {}),
      sessionCapabilities: {...(!existsSync(join(home, 'no-list')) ? {list: {}} : {}), ...(!existsSync(join(home, 'load-only')) ? {resume: {}} : {})},
    }})
  } else if (request.method === 'session/list') {
    while (existsSync(join(home, 'hold-inventory'))) await new Promise(resolve => setTimeout(resolve, 20))
    if (params.cursor !== undefined && !params.cursor.startsWith(scan + ':')) {failure(request.id, -32602); continue}
    const rows = read().filter(item => params.cwd === undefined || item.cwd === params.cwd), offset = Number(params.cursor?.slice(scan.length + 1) ?? 0)
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > rows.length) {failure(request.id, -32602); continue}
    const page = rows.slice(offset, offset + 64)
    result(request.id, {sessions: page.map(({id, cwd, title, updatedAt}) => ({sessionId: id, cwd, title, updatedAt})),
      ...(offset + page.length < rows.length ? {nextCursor: scan + ':' + (offset + page.length)} : {})})
  } else if (request.method === 'session/load' || request.method === 'session/resume') {
    const item = read().find(item => item.id === params.sessionId)
    if (!item || item.cwd !== params.cwd || process.cwd() !== params.cwd) {failure(request.id, -32602); continue}
    if (existsSync(join(home, 'busy'))) {failure(request.id, -32001); continue}
    selected = item.id
    if (request.method === 'session/load') for (const [index, message] of item.messages.entries()) {
      update(item.id, message.update ?? {sessionUpdate: message.role === 'user' ? 'user_message_chunk' : 'agent_message_chunk', messageId: String(index), content: message.content ?? {type: 'text', text: message.text}})
      if (existsSync(join(home, 'lose-load')) && index === 4) process.exit(29)
    }
    result(request.id, {})
  } else if (request.method === 'session/new') {
    const rows = read(), item = {id: randomUUID(), cwd: params.cwd, title: 'New conversation', messages: []}
    rows.push(item); save(rows); selected = item.id; result(request.id, {sessionId: item.id})
  } else if (request.method === 'session/prompt') {
    const rows = read(), item = rows.find(item => item.id === selected)
    if (!item || params.sessionId !== selected) {failure(request.id, -32602); continue}
    const text = params.prompt.filter(part => part.type === 'text').map(part => part.text).join('\n')
    const answer = 'Continued ' + item.title + ' after ' + item.messages.length + ' retained messages: ' + text
    item.messages.push({role: 'user', text}, {role: 'assistant', text: answer}); save(rows)
    if (text === 'lose outcome') process.exit(23)
    update(item.id, {sessionUpdate: 'agent_message_chunk', content: {type: 'text', text: answer}})
    result(request.id, {stopReason: 'end_turn'})
  } else failure(request.id, -32601)
}
