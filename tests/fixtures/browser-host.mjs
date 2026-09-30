import {app, BrowserWindow, desktopCapturer, dialog} from 'electron'
import {createServer} from 'node:http'
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'

// No process-wide debugging endpoint or second Playwright observer: either
// would apply focus emulation to guests and conceal the actual host behavior.
const directory = process.env.BERRY_BROWSER_TEST_DIRECTORY
app.setPath('userData', join(directory, 'profile'))
app.whenReady().then(async () => {
  const {BrowserHost} = await import(pathToFileURL(process.env.BERRY_BROWSER_HOST_MODULE))
  const window = new BrowserWindow({show: false, width: 1200, height: 900,
    webPreferences: {sandbox: true, contextIsolation: true, nodeIntegration: false}})
  await window.loadURL('data:text/html,<title>Independent shell</title><input id="draft" value="untouched">')
  let dialogs = 0
  const original = dialog.showMessageBox
  dialog.showMessageBox = (...args) => {dialogs++; return original(...args)}
  const host = new BrowserHost(window, join(directory, 'guests'))
  const endpoint = await host.listen()
  const control = createServer(async (request, response) => {
    try {
      switch (request.url) {
        case '/show': window.showInactive(); host.present({x: 0, y: 100, width: 900, height: 600}); break
        case '/hide': host.present(null); window.hide(); break
        case '/minimize': window.minimize(); break
        case '/close': await host.close(); response.end('{}'); control.close(); window.destroy(); app.quit(); return
        case '/state': break
        case '/capture': {
          const sources = await desktopCapturer.getSources({types: ['window'], thumbnailSize: {width: 1920, height: 1440}})
          const source = sources.find(source => source.id === window.getMediaSourceId())
          if (!source || source.thumbnail.isEmpty()) throw Error('Native window capture is unavailable')
          writeFileSync(join(directory, 'window.png'), source.thumbnail.toPNG())
          break
        }
        default: response.writeHead(404); response.end(); return
      }
      response.end(JSON.stringify({dialogs, visible: window.isVisible(), focused: window.isFocused(),
        enabled: window.isEnabled(), draft: await window.webContents.executeJavaScript('document.querySelector("#draft").value')}))
    } catch (error) {response.writeHead(500); response.end(JSON.stringify({error: error.message}))}
  })
  await new Promise(resolve => control.listen(0, '127.0.0.1', resolve))
  writeFileSync(join(directory, 'ready.json'), JSON.stringify({endpoint, control: `http://127.0.0.1:${control.address().port}`}))
}).catch(error => {writeFileSync(join(directory, 'error.txt'), error.stack); app.exit(1)})
