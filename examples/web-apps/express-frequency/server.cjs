const {routePath} = require('@berry/sdk/routes')
const express = require('express')
const path = require('node:path')
const {pipeline} = require('node:stream/promises')
const app = express()
app.get('/', (_req, res) => res.redirect('/api/frequency'))
app.get('/api/frequency', (_req, res) => res.sendFile(path.join(__dirname, 'index.html')))
app.post('/api/frequency', async (req, res) => {
  // The browser calls this application's endpoint. Forward the accepted request
  // to the runtime and stream its response back to the same browser.
  const authorization = 'Bearer ' + process.env.BERRY_SERVER_TOKEN
  if (req.get('authorization') !== authorization) return res.sendStatus(403)
  const lifetime = new AbortController()
  res.once('close', () => lifetime.abort())
  const reply = await fetch(process.env.BERRY_RUNTIME_URL + routePath('startSession'), {
    method: 'POST', signal: lifetime.signal, duplex: 'half', body: req,
    headers: {authorization, 'content-type': req.get('content-type') || 'application/octet-stream', accept: 'text/event-stream'}
  })
  res.status(reply.status).set('content-type', reply.headers.get('content-type'))
  await pipeline(reply.body, res, {signal: lifetime.signal})
})
app.get('/action.js', (_req, res) => res.sendFile(path.join(__dirname, 'action.js')))
app.listen(Number(process.env.PORT || 0), '127.0.0.1')
