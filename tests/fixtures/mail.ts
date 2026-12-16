

const webhook = '11111111-1111-1111-1111-111111111111'

const event = (id = 'received-1', recipients = ['runtime@example.com']) => ({id, type: 'email.received', payload: {type: 'email.received', data: {email_id: 'received-1', to: recipients}}})

const signal = () => AbortSignal.timeout(10000)

const reply = (url: string, value: unknown, status = 200) => ({url, status, headers: {}, bytes: Buffer.from(JSON.stringify(value))})

export {webhook, event, signal, reply}
