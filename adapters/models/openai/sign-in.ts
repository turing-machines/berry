import {randomBytes} from 'node:crypto'
import {delay} from '../../clock/delay.ts'
import {createRemoteJWKSet, jwtVerify} from 'jose'
import {loopbackLogin} from './loopback-login.ts'
import {boundedResponse} from '../../http/bounded-response.ts'
import {openAIEndpoint} from './client.ts'

export const chatGPTIssuer = 'https://auth.openai.com'
const accounts = chatGPTIssuer + '/api/accounts'
const inference = 'chatgpt.tokens.use.direct'
const keys = createRemoteJWKSet(new URL('/.well-known/jwks.json', chatGPTIssuer))

export type ChatGPTAccount = Readonly<{client: string; subject: string; label: string; access: string; refresh: string; expires: number}>

async function tokens(params: Record<string, string>, signal: AbortSignal) {
  const response = await fetch(accounts + '/oauth/token', {method: 'POST', redirect: 'error',
    body: new URLSearchParams({...params, resource: openAIEndpoint}), signal: AbortSignal.any([signal, AbortSignal.timeout(15000)])})
  if (!response.ok) {await response.body?.cancel(); throw new Error('OpenAI refused authorization. Sign in again.')}
  return boundedResponse(response, 32768, 'Invalid token response').json()
}

function session(data: Record<string, unknown>, previous?: ChatGPTAccount) {
  if (typeof data.access_token !== 'string' || !data.access_token || typeof data.token_type !== 'string' || data.token_type.toLowerCase() !== 'bearer'
    || typeof data.expires_in !== 'number' || !Number.isSafeInteger(data.expires_in) || data.expires_in <= 0
    || !(typeof data.scope === 'string' && data.scope.split(' ').includes(inference) || previous && data.scope === undefined)) {
    throw new Error('ChatGPT plan access was not granted')
  }
  const refresh = data.refresh_token ?? previous?.refresh
  if (typeof refresh !== 'string' || !refresh) throw new Error('OpenAI did not grant offline access')
  return {access: data.access_token, refresh, expires: Date.now() + data.expires_in * 1000}
}

export function chatGPTLogin(host: string, previous?: ChatGPTAccount) {
  const nonce = randomBytes(32).toString('base64url')
  return loopbackLogin({
    path: '/auth/callback',
    authorize({state, challenge, redirect}) {
      const url = new URL(accounts + '/authorize')
      url.search = new URLSearchParams({response_type: 'code', client_id: previous?.client ?? 'dynamic_agent_client',
        ext_agent_host_id: 'urn:uuid:' + host, ...(previous ? previous.label.includes('@') && {login_hint: previous.label} : {agent_name_hint: 'Berry'}),
        redirect_uri: redirect, resource: openAIEndpoint,
        scope: 'openid profile email offline_access resource.invoke ' + inference, state, nonce, code_challenge: challenge, code_challenge_method: 'S256'}).toString()
      return url.href
    },
    accepts(params) {
      return params.getAll('state').length === 1 && (params.has('error') || params.getAll('code').length === 1 && Boolean(params.get('code'))
        && (previous ? !params.has('client_id') || params.get('client_id') === previous.client : params.getAll('client_id').length === 1 && Boolean(params.get('client_id'))))
    },
    async exchange({params, verifier, redirect, signal}) {
      const client = previous?.client ?? params.get('client_id')!
      const data = await tokens({client_id: client, grant_type: 'authorization_code', code: params.get('code')!, code_verifier: verifier, redirect_uri: redirect}, signal)
      const {payload} = await jwtVerify(data.id_token, keys, {issuer: chatGPTIssuer, audience: client, algorithms: ['RS256'], requiredClaims: ['exp', 'sub', 'nonce']})
      if (!payload.sub || payload.nonce !== nonce || previous && previous.subject !== payload.sub) throw new Error('OpenAI returned a different account')
      return {client, subject: payload.sub, label: typeof payload.email === 'string' ? payload.email : 'ChatGPT', ...session(data)}
    },
  })
}

export async function refreshChatGPT(account: ChatGPTAccount, signal: AbortSignal): Promise<ChatGPTAccount> {
  const data = await tokens({client_id: account.client, grant_type: 'refresh_token', refresh_token: account.refresh}, signal)
  return {...account, ...session(data, account)}
}

export async function revokeChatGPT(account: ChatGPTAccount, signal: AbortSignal) {
  const body = new URLSearchParams({client_id: account.client, token_type_hint: 'refresh_token', token: account.refresh})
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await delay(250, signal)
    const response = await fetch(accounts + '/oauth/revoke', {method: 'POST', redirect: 'error', body,
      signal: AbortSignal.any([signal, AbortSignal.timeout(6000)])}).catch(() => undefined)
    await response?.body?.cancel()
    if (response?.status === 200) return
    if (response && response.status < 500) break
  }
  throw new Error('OpenAI did not confirm revocation. Connection kept. Try removing it again.')
}
