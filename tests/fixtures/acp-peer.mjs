// Independent line-protocol peer. No ACP SDK and no model/provider connection.
import {createInterface} from 'node:readline'
import {appendFileSync, existsSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
const log = value => appendFileSync(join(process.env.HOME, 'native.log'), JSON.stringify(value) + '\n')
const send = value => process.stdout.write(JSON.stringify({jsonrpc: '2.0', ...value}) + '\n')
const result = (id, value) => send({id, result: value})
const update = text => send({method: 'session/update', params: {sessionId: native,
  update: {sessionUpdate: 'agent_message_chunk', content: {type: 'text', text}}}})
let native, prompt
log({type: 'process', sentinel: process.env.ACP_TEST_SECRET !== undefined, injected: process.env.NODE_OPTIONS !== undefined,
  providerKey: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'OPENAI_API_KEY'].some(name => process.env[name] !== undefined)})
for await (const line of createInterface({input: process.stdin})) {
  const message = JSON.parse(line)
  if (message.method === 'initialize') result(message.id, {protocolVersion: 1,
    agentCapabilities: existsSync(join(process.env.HOME, 'no-resume')) ? {} : {loadSession: true}, authMethods: []})
  else if (message.method === 'session/new') {
    native = randomUUID()
    writeFileSync(join(process.env.HOME, native + '.json'), JSON.stringify([]))
    send({method: 'session/update', params: {sessionId: native, update: {sessionUpdate: 'available_commands_update', availableCommands: []}}})
    log({type: 'new', native}); result(message.id, {sessionId: native})
  } else if (message.method === 'session/load') {
    native = message.params.sessionId
    const history = JSON.parse(readFileSync(join(process.env.HOME, native + '.json'), 'utf8'))
    log({type: 'load', native}); update('Historical: ' + history.join(', ')); result(message.id, {})
  } else if (message.method === 'session/prompt') {
    prompt = message.id
    const text = message.params.prompt[0].text
    log({type: 'prompt', native: message.params.sessionId, text})
    const file = join(process.env.HOME, native + '.json'), history = JSON.parse(readFileSync(file, 'utf8'))
    history.push(text); writeFileSync(file, JSON.stringify(history))
    if (text === 'auth-required') send({id: prompt, error: {code: -32000, message: 'Native secret must never appear: fixture-private-key', data: {token: 'fixture-private-token'}}})
    else if (text === 'loss') {update('Partial before loss'); process.exit(0)}
    else if (text === 'foreign') {
      send({method: 'session/update', params: {sessionId: 'foreign', update: {sessionUpdate: 'agent_message_chunk', content: {type: 'text', text: 'Wrong session'}}}})
      result(prompt, {stopReason: 'end_turn'})
    } else if (text === 'overflow') update('x'.repeat(300000))
    else if (text === 'hanging') update('Waiting for cancel')
    else if (text === 'permission') send({id: 'approval', method: 'session/request_permission', params: {sessionId: native,
      toolCall: {toolCallId: 'native-operation', title: 'Write a controlled fixture file', status: 'pending', rawInput: {path: 'example.txt'}},
      options: [{optionId: 'yes', kind: 'allow_once', name: 'Write file'}, {optionId: 'no', kind: 'reject_once', name: 'Do not write'},
        {optionId: 'forever', kind: 'allow_always', name: 'Always allow'}]}})
    else {update('Reply '); update(history.length + ': ' + text); result(prompt, {stopReason: 'end_turn'})}
  } else if (message.id === 'approval') {
    log({type: 'permission', outcome: message.result?.outcome})
    update('Permission: ' + (message.result?.outcome?.optionId ?? 'cancelled')); result(prompt, {stopReason: 'end_turn'})
  } else if (message.method === 'session/cancel') {
    log({type: 'cancel', native: message.params.sessionId}); result(prompt, {stopReason: 'cancelled'})
  }
}
