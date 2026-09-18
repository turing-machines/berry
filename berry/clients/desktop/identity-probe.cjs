// Asks a sign-in gate which identity of the browser guests it admits. The guests browse under the shell's own name;
// a user agent claiming Chrome while the client hints say Chromium and no Sec-CH-UA header is sent is a
// contradiction gates refuse. Run before touching the identity: `npm run probe:identity` here. Each identity
// takes Google's identifier step with an address nobody owns, in a process of its own so that nothing one
// identity taught the network service reaches the next: "Couldn't find" admits the browser, "may not be
// secure" refuses it. Exits 1 when the honest identity is refused or could not be judged.
const { app, BrowserWindow, session } = require("electron")
const { spawn } = require("node:child_process")
const { version } = require("./package.json")

const ADDRESS = "berry.identity.probe.9f3a@gmail.com"
const GATE = "https://accounts.google.com/signin/v2/identifier?hl=en"
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
// The packaged desktop is named Berry; run unpackaged, Electron names itself, so the shell's token is put back.
const shell = fallback => /\sBerry\//.test(fallback) ? fallback : fallback.replace(/(\(KHTML, like Gecko\)) /, `$1 Berry/${version} `)
const identities = fallback => ({ honest: shell(fallback), "chrome-shaped": shell(fallback).replace(/\s(?:Electron|[Bb]erry[\w-]*)\/\S+/g, "") })

// A probe, not the shell: it runs on developer machines and containers without a GPU or a usable sandbox.
app.commandLine.appendSwitch("no-sandbox")
app.commandLine.appendSwitch("disable-gpu")
app.commandLine.appendSwitch("disable-dev-shm-usage")
app.disableHardwareAcceleration()

async function until(contents, expression, ms) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await contents.executeJavaScript(expression).catch(() => false)) return true
    await sleep(300)
  }
  return false
}

async function ask(name, userAgent) {
  const partition = session.fromPartition(`identity-probe-${name}`)
  partition.setUserAgent(userAgent)
  const window = new BrowserWindow({ show: false, width: 1000, height: 800, webPreferences: { session: partition, sandbox: false, contextIsolation: true, nodeIntegration: false } })
  try {
    await window.loadURL(GATE)
    if (!await until(window.webContents, "!!document.querySelector('#identifierId')", 10_000)) return { name, userAgent, verdict: "unknown", why: "no identifier field" }
    await window.webContents.executeJavaScript("document.querySelector('#identifierId').focus(); true")
    window.webContents.insertText(ADDRESS)
    await sleep(400)
    await window.webContents.executeJavaScript("(document.querySelector('#identifierNext button') || document.querySelector('#identifierNext')).click(); true")
    await until(window.webContents, "/may not be secure|Couldn.t find/i.test(document.body.innerText)", 12_000)
    const text = await window.webContents.executeJavaScript("document.body.innerText")
    const verdict = /may not be secure/i.test(text) ? "refused" : /Couldn.t find/i.test(text) ? "admitted" : "unknown"
    return { name, userAgent, verdict, why: text.replace(/\s+/g, " ").slice(0, 160) }
  } catch (error) {
    return { name, userAgent, verdict: "unknown", why: String(error).slice(0, 160) }
  } finally { window.destroy() }
}

function one(name, userAgent) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [__filename, "--identity", name, "--user-agent", userAgent], { stdio: ["ignore", "pipe", "ignore"] })
    let output = ""
    child.stdout.on("data", chunk => { output += chunk })
    child.on("close", () => {
      const line = output.split("\n").find(text => text.startsWith("{"))
      resolve(line ? JSON.parse(line) : { name, userAgent, verdict: "unknown", why: "the probe process said nothing" })
    })
  })
}

app.whenReady().then(async () => {
  const watchdog = setTimeout(() => { console.error("identity probe timed out"); app.exit(2) }, 150_000)
  const at = process.argv.indexOf("--identity")
  if (at >= 0) {
    console.log(JSON.stringify(await ask(process.argv[at + 1], process.argv[process.argv.indexOf("--user-agent") + 1])))
    clearTimeout(watchdog)
    app.exit(0)
    return
  }
  const results = []
  for (const [name, userAgent] of Object.entries(identities(app.userAgentFallback))) results.push(await one(name, userAgent))
  clearTimeout(watchdog)
  for (const result of results) console.log(`${result.verdict.padEnd(8)} ${result.name.padEnd(13)} ${result.userAgent}\n         ${result.why}`)
  app.exit(results.find(result => result.name === "honest")?.verdict === "admitted" ? 0 : 1)
})
