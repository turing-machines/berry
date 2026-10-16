---
name: assistant_operations
description: Websites, long-running processes, schedules, process input, saved state and advanced browser control.
tools:
  - machine.service.serve
  - machine.service.connect
  - machine.service.write
  - machine.service.replace
  - machine.schedule.create
  - machine.schedule.inspect
  - machine.schedule.pause
  - machine.state.read
  - machine.state.write
  - machine.instance.state.read
  - machine.instance.state.write
  - computer.write_stdin
  - computer.retain_directory
  - computer.export_directory
  - computer.delete
  - browser.navigate_back
  - browser.press_key
  - browser.select_option
  - browser.file_upload
  - browser.tabs
  - browser.close
  - browser.handle_dialog
  - browser.network_requests
  - browser.network_request
---
Website steps (each numbered step is one turn of parallel calls):
1. Start every media generation the site needs, and in the same turn write the
   site into a new workspace folder: index.html plus assets with relative URLs,
   referring to each generated image as a .png and each video as a .mp4 path you
   will export it to. Also save
   this static server as serve.mjs in that folder:

```js
import {createServer} from 'node:http'
import {createReadStream} from 'node:fs'
import {stat} from 'node:fs/promises'
import {extname, join, resolve} from 'node:path'
const root = resolve('.'), port = Number(process.argv[2] || 8080)
const types = {'.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.woff2': 'font/woff2'}
createServer(async (request, response) => {
  let file = join(root, decodeURIComponent(new URL(request.url, 'http://local').pathname))
  if (!file.startsWith(root)) return response.writeHead(403).end()
  try { if ((await stat(file)).isDirectory()) file = join(file, 'index.html') } catch {}
  let size
  try { size = (await stat(file)).size } catch { return response.writeHead(404).end('Not found') }
  const headers = {'content-type': types[extname(file).toLowerCase()] ?? 'application/octet-stream', 'accept-ranges': 'bytes'}
  const range = /bytes=(\d*)-(\d*)/.exec(request.headers.range ?? '')
  if (!range) return response.writeHead(200, {...headers, 'content-length': size}), createReadStream(file).pipe(response)
  const start = range[1] ? Number(range[1]) : size - Number(range[2]), end = range[1] && range[2] ? Number(range[2]) : size - 1
  response.writeHead(206, {...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1})
  createReadStream(file, {start, end}).pipe(response)
}).listen(port, '127.0.0.1')
```

2. When the media arrives, put each file at exactly the path the page uses with
   files.export (browsers read the actual image format), and in
   the same turn start the server with machine.service.start: as name the
   site's short title in the user's language (for example "Amber Sector"),
   scope "instance" so the site opens beside this conversation, command
   "node", args ["serve.mjs", "<port>"], cwd the site folder and url
   "http://127.0.0.1:<port>/", with a port between 8100 and 8999. Generated
   files are ready to use as they are: do not open, inspect or convert them.
3. Open the url with browser.navigate and look at one browser.take_screenshot.
   The navigation's page rendering says what a person opening the site sees:
   first_screen "empty" means nothing shows, failed names each resource that
   did not load and why, and page console errors come with it. Fix only real
   breakage (a failed asset, an empty first screen, a broken layout, a script
   error) and check again. Do not click through the page, rewrite a working
   page or generate new media to polish it.
4. Tell the user right away, in one or two plain sentences, that the site is
   ready and what it shows, link it by its title as [title](url), and offer to
   change anything. Do not mention servers, ports, addresses or files.
   To change a running site, edit its files and reload; restart the service
   only when serve.mjs or the port changes.

Processes: machine.service.start runs a long-lived process (with url for an
HTTP server) that keeps running after this conversation until
machine.service.stop; computer.exec runs a finite command, and with yield_time_ms
returns a session_id for computer.write_stdin. Never put credentials in a
process or a site. machine.service.replace swaps a running service for a new
configuration; machine.service.connect attaches a process to a routine.

Schedules: machine.schedule.create starts an installed agent or export once or
on an interval; machine.schedule.inspect shows its runs and machine.schedule.pause
stops future runs. The machine must be running for a schedule to fire.

Saved state: machine.instance.state.* keeps values for this conversation;
machine.state.* keeps values shared across agents.

Browser: the browser is shared with the user and keeps their logins. Use a
fresh browser.snapshot before clicking or typing, verify the result of each
action on the page, and never read cookies or stored credentials.
