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
const configuration = item => ({configOptions: [{id: 'mode', name: 'Mode', type: 'select', currentValue: item.mode ?? 'fast',
  options: [{value: 'fast', name: 'Fast'}, {value: 'careful', name: 'Careful'}]}]})
let selected, login, permission
const needsLogin = () => existsSync(join(home, 'require-login')) && !existsSync(join(home, 'signed-in'))
const scan = randomUUID()
log({method: 'process', cwd: process.cwd(), pid: process.pid})
for await (const line of createInterface({input: process.stdin})) {
  const request = JSON.parse(line), params = request.params ?? {}
  if (!request.method) {
    log({response: request.id, result: request.result, error: request.error})
    if (request.id === 'wrong-login') {
      send({id: 'actual-login', method: 'elicitation/create', params: {requestId: login, mode: 'url', elicitationId: 'native-login',
        message: 'Consent in the native account', url: 'https://example.invalid/login'}})
    } else if (request.id === 'actual-login' && request.result?.action === 'accept') {
      writeFileSync(join(home, 'signed-in'), 'yes'); result(login, {})
    } else if (request.id === 'permission') {
      result(permission, {stopReason: request.result?.outcome?.optionId === 'allow-once' ? 'end_turn' : 'cancelled'})
    }
    continue
  }
  log({method: request.method, params})
  if (request.method === 'initialize') {
    result(request.id, {protocolVersion: 1, agentInfo: {name: 'Native session witness', version: '1'}, authMethods: needsLogin() ? [{id: 'selected', name: 'Selected profile'}] : [], agentCapabilities: {
      ...(!existsSync(join(home, 'resume-only')) ? {loadSession: true} : {}),
      sessionCapabilities: {...(!existsSync(join(home, 'no-list')) ? {list: {}} : {}), ...(!existsSync(join(home, 'load-only')) ? {resume: {}} : {})},
    }})
  } else if (request.method === 'authenticate') {
    if (params.methodId !== 'selected') {failure(request.id, -32602); continue}
    login = request.id
    send({id: 'wrong-login', method: 'elicitation/create', params: {requestId: 'foreign', mode: 'url', elicitationId: 'unrelated',
      message: 'Foreign authentication request', url: 'https://example.invalid/foreign'}})
  } else if (request.method === 'session/list') {
    while (existsSync(join(home, 'hold-inventory'))) await new Promise(resolve => setTimeout(resolve, 20))
    if (params.cursor !== undefined && !params.cursor.startsWith(scan + ':')) {failure(request.id, -32602); continue}
    const rows = read().filter(item => params.cwd === undefined || item.cwd === params.cwd), offset = Number(params.cursor?.slice(scan.length + 1) ?? 0)
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > rows.length) {failure(request.id, -32602); continue}
    const page = rows.slice(offset, offset + 64)
    result(request.id, {sessions: page.map(({id, cwd, title, updatedAt}) => ({sessionId: id, cwd, title, updatedAt})),
      ...(offset + page.length < rows.length ? {nextCursor: scan + ':' + (offset + page.length)} : {})})
  } else if (request.method === 'session/load' || request.method === 'session/resume') {
    if (request.method === 'session/resume' && needsLogin()) {failure(request.id, -32000); continue}
    const item = read().find(item => item.id === params.sessionId)
    if (!item || item.cwd !== params.cwd || process.cwd() !== params.cwd) {failure(request.id, -32602); continue}
    if (existsSync(join(home, 'busy'))) {failure(request.id, -32001); continue}
    selected = item.id
    if (request.method === 'session/load') for (const [index, message] of item.messages.entries()) {
      update(item.id, message.update ?? {sessionUpdate: message.role === 'user' ? 'user_message_chunk' : 'agent_message_chunk', messageId: String(index), content: message.content ?? {type: 'text', text: message.text}})
      if (existsSync(join(home, 'lose-load')) && index === 4) process.exit(29)
    }
    result(request.id, configuration(item))
  } else if (request.method === 'session/new') {
    const rows = read(), item = {id: randomUUID(), cwd: params.cwd, title: 'New conversation', messages: []}
    rows.push(item); save(rows); selected = item.id
    if (existsSync(join(home, 'announce-session'))) update(existsSync(join(home, 'foreign-announcement')) ? 'foreign' : selected,
      {sessionUpdate: 'agent_message_chunk', content: {type: 'text', text: 'Original setup announcement'}})
    result(request.id, {sessionId: item.id, ...configuration(item)})
  } else if (request.method === 'session/set_config_option') {
    const rows = read(), item = rows.find(item => item.id === selected)
    if (!item || params.sessionId !== selected || params.configId !== 'mode' || !['fast', 'careful'].includes(params.value)) {failure(request.id, -32602); continue}
    item.mode = params.value; save(rows); result(request.id, configuration(item))
  } else if (request.method === 'session/prompt') {
    const rows = read(), item = rows.find(item => item.id === selected)
    if (!item || params.sessionId !== selected) {failure(request.id, -32602); continue}
    const text = params.prompt.filter(part => part.type === 'text').map(part => part.text).join('\n')
    if (text === 'approve operation') {
      permission = request.id
      send({id: 'permission', method: 'session/request_permission', params: {sessionId: selected,
        toolCall: {toolCallId: 'operation', title: 'Controlled operation', status: 'pending'},
        options: [{optionId: 'allow-once', name: 'Allow once', kind: 'allow_once'},
          {optionId: 'permanent', name: 'Always', kind: 'allow_always'}]}})
      continue
    }
    const answer = 'Continued ' + item.title + ' after ' + item.messages.length + ' retained messages: ' + text
    item.messages.push({role: 'user', text}, {role: 'assistant', text: answer}); save(rows)
    if (text === 'lose outcome') process.exit(23)
    if (text === 'hold acknowledgement') {
      log({method: 'accepted', session: selected, pid: process.pid})
      await new Promise(resolve => setTimeout(resolve, 30000))
    }
    update(item.id, {sessionUpdate: 'agent_message_chunk', content: {type: 'text', text: answer}})
    result(request.id, {stopReason: 'end_turn'})
    if (text === 'new instruction') setTimeout(() => {
      update(item.id, {sessionUpdate: 'agent_message_chunk', content: {type: 'text', text: 'Original late update'}})
      log({method: 'late-update', session: item.id})
    }, 40)
  } else failure(request.id, -32601)
}
