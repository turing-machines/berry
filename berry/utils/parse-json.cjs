const { jsonrepair } = require("jsonrepair")

// Shared by ESM backends, Metro clients, and the CommonJS Electron main process.
exports.parseJson = (text, options) => {
  try { return JSON.parse(text) } catch (error) {
    if (options?.repair === false) throw error
    try { return JSON.parse(jsonrepair(text)) } catch { throw error }
  }
}
