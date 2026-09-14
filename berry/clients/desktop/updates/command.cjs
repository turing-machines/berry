const { execFile } = require("node:child_process")

/** No shell, inherited credentials, or unbounded output in update helpers. */
class UpdateCommand {
  #environment
  constructor(environment) {
    this.#environment = Object.fromEntries(["PATH", "SystemRoot", "TEMP", "TMP", "LANG"].flatMap(key => typeof environment[key] === "string" ? [[key, environment[key]]] : []))
  }
  run(executable, args, { cwd, signal, timeout = 120_000 }) {
    return new Promise((resolve, reject) => {
      execFile(executable, args, { cwd, signal, timeout, killSignal: "SIGKILL", windowsHide: true, env: this.#environment, maxBuffer: 64 * 1024 }, (error, stdout, stderr) => {
        if (error) reject(Object.assign(new Error("The update helper did not complete"), { cause: error }))
        else resolve({ stdout, stderr })
      })
    })
  }
}
module.exports = { UpdateCommand }
