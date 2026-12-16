import {browserSession, completedValue} from '@berry/sdk'

const view = browserSession()
let position

document.addEventListener('submit', async event => {
  event.preventDefault()
  const form = event.target
  const output = form.querySelector('output')
  const button = form.querySelector('button')
  if (button.disabled) return
  button.disabled = true
  const signal = AbortSignal.timeout(120000)
  try {
    if (!view) throw new Error('Open the private link from the host.')
    const request = crypto.randomUUID()
    output.textContent = 'Working…'
    await view.api.writeSessionInput(view.session, {value: {request, text: new FormData(form).get('text')}, requestId: request}, signal)
    for await (const event of view.api.streamSessionEvents(view.session, {after: position}, signal)) {
      if (event.position) position = event.position
      if (event.type === 'outcome') throw new Error('The session has ended.')
      if (event.type === 'output' && event.value?.request === request) {
        output.textContent = String(completedValue(event.value.outcome))
        return
      }
    }
    throw new Error('Session disconnected before the answer arrived.')
  } catch (error) {output.textContent = error.message}
  finally {button.disabled = false}
})
