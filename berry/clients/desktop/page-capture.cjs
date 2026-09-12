async function capturePage(guest, params) {
    const format = params.format ?? "png"
    if (!["png", "jpeg"].includes(format)) throw new Error("Desktop screenshots support PNG and JPEG")
    const quality = params.quality ?? 80
    if (!Number.isInteger(quality) || quality < 0 || quality > 100) throw new Error("Screenshot quality must be an integer in 0..100")
    const { cssVisualViewport: view } = await guest.debugger.sendCommand("Page.getLayoutMetrics")
    const clip = params.clip
    if (clip !== undefined && (![clip.x, clip.y, clip.width, clip.height, clip.scale].every(Number.isFinite) || clip.width <= 0 || clip.height <= 0 || clip.scale <= 0)) throw new Error("Screenshot clip must have finite coordinates and positive dimensions and scale")
    // CDP captureScreenshot can hang on embedded guests, including after a
    // successful capture. Electron owns the guest's actual compositor surface.
    let image = await guest.capturePage(undefined, { stayHidden: true, stayAwake: true })
    if (image.isEmpty()) throw new Error("Desktop has no rendered browser image yet")
    if (clip !== undefined) {
      const zoom = guest.getZoomFactor()
      const rect = { x: Math.round((clip.x - view.pageX) * zoom), y: Math.round((clip.y - view.pageY) * zoom), width: Math.round(clip.width * zoom), height: Math.round(clip.height * zoom) }
      const size = image.getSize()
      // CDP clientWidth excludes scrollbars; the captured surface includes them.
      if (rect.x < 0 || rect.y < 0 || rect.x + rect.width > size.width || rect.y + rect.height > size.height) throw new Error("Desktop captures the current viewport; scroll or resize the viewport before capturing this region instead of requesting fullPage")
      if (rect.width < 1 || rect.height < 1) throw new Error("Screenshot clip is smaller than a pixel")
      image = image.crop(rect)
    }
    if (clip !== undefined && clip.scale !== 1) {
      const size = image.getSize()
      const width = Math.max(1, Math.round(size.width * clip.scale)), height = Math.max(1, Math.round(size.height * clip.scale))
      if (width * height > 16_777_216) throw new Error("Scaled screenshot exceeds 16777216 pixels")
      image = image.resize({ width, height })
    }
    return { data: (format === "jpeg" ? image.toJPEG(quality) : image.toPNG()).toString("base64") }
  }

module.exports = { capturePage }

