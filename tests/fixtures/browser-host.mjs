import {app, BrowserWindow, desktopCapturer, dialog, nativeImage, webContents} from 'electron'
import {createServer} from 'node:http'
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'

// No process-wide debugging endpoint or second Playwright observer: either
// would apply focus emulation to guests and conceal the actual host behavior.
const directory = process.env.BERRY_BROWSER_TEST_DIRECTORY
let focuses = 0, shows = 0
app.on('browser-window-created', (_event, window) => {
  window.on('focus', () => focuses++)
  window.on('show', () => shows++)
})
app.setPath('userData', join(directory, 'profile'))
// Pixel witnesses must be independent of the workstation's monitor ICC profile.
app.commandLine.appendSwitch('force-color-profile', 'srgb')
const {BrowserHost} = await import(pathToFileURL(process.env.BERRY_BROWSER_HOST_MODULE))
BrowserHost.configure(app)
app.whenReady().then(async () => {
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
      const url = new URL(request.url, 'http://localhost')
      switch (url.pathname) {
        case '/show': window.showInactive(); host.present({x: 0, y: 100, width: 900, height: 600}); break
        case '/hide': host.present(null); window.hide(); break
        case '/minimize': window.minimize(); break
        case '/dock': host.present({x: 0, y: 100, width: 900, height: 600}); break
        case '/undock': host.present(null); break
        case '/navigate-in-place': await window.webContents.executeJavaScript("history.pushState(null, '', '#same-document')"); break
        case '/close': await host.close(); response.end('{}'); control.close(); window.destroy(); app.quit(); return
        case '/state': break
        case '/metrics': {
          const page = webContents.getAllWebContents().find(page => /^http:/.test(page.getURL()))
          response.end(JSON.stringify(await page.executeJavaScript('({width:innerWidth,height:innerHeight,fullWidth:document.documentElement.clientWidth,fullHeight:document.documentElement.scrollHeight})'))); return
        }
        case '/image': {
          const file = url.searchParams.get('file')
          if (!file || !/^[\w-]+\.(png|jpeg)$/.test(file)) throw Error('Invalid witness image')
          const image = nativeImage.createFromPath(join(directory, file))
          if (image.isEmpty()) throw Error('Empty witness image')
          const pixels = image.toBitmap(), colors = {background: 0, button: 0, saved: 0, footer: 0}
          const palette = {background: [0x12, 0x34, 0x56], button: [0xe0, 0x20, 0x40],
            saved: [0x12, 0xcd, 0x34], footer: [0xdc, 0x90, 0x30]}
          for (let i = 0; i < pixels.length; i += 4) {
            for (const [name, rgb] of Object.entries(palette)) {
              if (rgb.every((value, index) => Math.abs(value - pixels[i + 2 - index]) < 12)) colors[name]++
            }
          }
          response.end(JSON.stringify({...image.getSize(), colors})); return
        }
        case '/capture': {
          const sources = await desktopCapturer.getSources({types: ['window'], thumbnailSize: {width: 1920, height: 1440}})
          const source = sources.find(source => source.id === window.getMediaSourceId())
          if (!source || source.thumbnail.isEmpty()) throw Error('Native window capture is unavailable')
          writeFileSync(join(directory, 'window.png'), source.thumbnail.toPNG())
          break
        }
        default: response.writeHead(404); response.end(); return
      }
      response.end(JSON.stringify({dialogs, visible: window.isVisible(), minimized: window.isMinimized(), focused: window.isFocused(),
        focuses, shows, windows: BrowserWindow.getAllWindows().length,
        hiddenOwnersVisible: BrowserWindow.getAllWindows().filter(candidate => candidate !== window && candidate.isVisible()).length,
        enabled: window.isEnabled(), draft: await window.webContents.executeJavaScript('document.querySelector("#draft").value')}))
    } catch (error) {response.writeHead(500); response.end(JSON.stringify({error: error.message}))}
  })
  await new Promise(resolve => control.listen(0, '127.0.0.1', resolve))
  writeFileSync(join(directory, 'ready.json'), JSON.stringify({endpoint, control: `http://127.0.0.1:${control.address().port}`}))
}).catch(error => {writeFileSync(join(directory, 'error.txt'), error.stack); app.exit(1)})
