import {Hono} from 'hono'
import {serve} from '@hono/node-server'
import {readFile} from 'node:fs/promises'

const app = new Hono()
app.get('/', ctx => ctx.redirect('/api/headline', 307))
app.get('/api/headline', async ctx => ctx.html(await readFile('index.html', 'utf8')))
app.get('/action.js', async ctx => ctx.body(await readFile('action.js'), 200, {'content-type': 'text/javascript'}))
serve({fetch: app.fetch, hostname: '127.0.0.1', port: Number(process.env.PORT || 0)})
