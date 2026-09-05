const { jsonrepair } = require("jsonrepair")

// Shared by ESM backends, Metro clients, and the CommonJS Electron main process.
exports.parseJson = (text) => {
  try { return JSON.parse(text) } catch (error) {
    try { return JSON.parse(jsonrepair(text)) } catch { throw error }
  }
}
