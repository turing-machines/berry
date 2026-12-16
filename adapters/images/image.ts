import type Sharp from 'sharp'

// libvips loads with the first image that needs work, not with every process
// that imports a model adapter; a host without its native build says so.
let codec: Promise<typeof Sharp> | undefined
const load = () => codec ??= import('sharp').then(module => module.default, error => {
  throw new Error(`Image processing is unavailable on this host: ${error instanceof Error ? error.message : String(error)}`)
})

// One owner of raster image work: decode, orient, resize and encode in process
// with libvips through sharp, on local and hosted runtimes.
// Reading media, preparing assets and fitting observations share it.
export const imageFormats = Object.freeze({jpeg: 'image/jpeg', webp: 'image/webp', png: 'image/png', avif: 'image/avif', gif: 'image/gif', tiff: 'image/tiff'})
export type ImageFormat = keyof typeof imageFormats
export type ImageRegion = Readonly<{left: number; top: number; width: number; height: number}>
// Applied in this order: orientation, rotation, crop, then fitting inside the bounds.
export type ImageEncoding = Readonly<{format: ImageFormat; rotate?: number; crop?: ImageRegion; maxWidth?: number; maxHeight?: number; quality?: number;
  frame?: number; metadata?: 'preserve' | 'strip'; background?: string; canvas?: Readonly<{width: number; height: number}>}>
export type EncodedImage = Readonly<{bytes: Buffer; mediaType: string; width: number; height: number; pages: number}>
export type ImagePixels = Readonly<{bytes: Buffer; width: number; height: number}>

// Decoding is bounded by pixels, not file size: a small file can declare a huge canvas.
const maxInputPixels = 100_000_000

// A vendor document writer needs one oriented RGBA raster, not a second image
// decoder. Preserve transparency and reject sequences instead of flattening them.
export async function decodeImagePixels(input: Uint8Array, maximumPixels: number): Promise<ImagePixels> {
  if (!Number.isSafeInteger(maximumPixels) || maximumPixels < 1 || maximumPixels > maxInputPixels)
    throw new Error('Image decoding requires a bounded positive pixel allowance')
  const sharp = await load(), image = sharp(input, {limitInputPixels: maximumPixels, autoOrient: true, animated: true})
  const metadata = await image.metadata()
  if ((metadata.pages ?? 1) !== 1) throw new Error('Select a single image frame before inserting it into a document')
  const {data, info} = await image.toColourspace('srgb').ensureAlpha().raw().timeout({seconds: 60}).toBuffer({resolveWithObject: true})
  return {bytes: data, width: info.width, height: info.height}
}

export async function encodeImage(input: Uint8Array, encoding: ImageEncoding, signal?: AbortSignal): Promise<EncodedImage> {
  signal?.throwIfAborted()
  const sharp = await load()
  // The vendor's default failure level is the one it advises for untrusted input.
  let image = sharp(input, {limitInputPixels: maxInputPixels, autoOrient: true,
    ...encoding.frame === undefined ? {animated: true} : {page: encoding.frame, pages: 1}})
  const metadata = encoding.frame === undefined ? await image.metadata() : undefined, pages = metadata?.pages ?? 1
  signal?.throwIfAborted()
  // A document transformation keeps all frames unless the caller explicitly
  // selects one. Never flatten a sequence into a tall image or silently keep
  // its first frame. Observation fitting below makes that separate choice.
  if (pages > 1 && !['gif', 'webp', 'tiff'].includes(encoding.format))
    throw new Error('This output format cannot retain all pages or frames; select a frame explicitly')
  if (pages > 1 && encoding.format === 'tiff' && metadata?.delay)
    throw new Error('TIFF cannot retain animation timing; use GIF/WebP or select a frame explicitly')
  // Sharp treats a sequence as one vertical raster. Rotation can reverse page
  // order, and a resampling kernel can mix pixels across page boundaries. A
  // successful codec call is not proof of independent frames (2026-10-24).
  if (pages > 1 && ((encoding.rotate ?? 0) % 360 !== 0 || (metadata?.orientation ?? 1) !== 1))
    throw new Error('Sequence rotation or orientation requires an explicitly selected frame')
  if (encoding.metadata !== 'strip') image = image.keepMetadata()
  if (encoding.rotate) image = image.rotate(encoding.rotate, {background: encoding.background ?? '#ffffff'})
  if (encoding.crop) image = image.extract(encoding.crop)
  if (encoding.canvas && (encoding.maxWidth !== undefined || encoding.maxHeight !== undefined || pages > 1))
    throw new Error('A fitted canvas requires one frame and owns its resize bounds')
  if (encoding.canvas) image = image.resize({...encoding.canvas, fit: 'contain', position: 'left top', withoutEnlargement: true,
    background: encoding.background ?? '#ffffff'})
  else if (encoding.maxWidth !== undefined || encoding.maxHeight !== undefined) image = image.resize({fit: 'inside', withoutEnlargement: true,
    // The vendor's nearest-neighbour kernel samples each frame independently.
    // Do not restore an interpolating kernel without a frame-isolation witness.
    ...(pages > 1 ? {kernel: 'nearest'} : {}),
    ...(encoding.maxWidth === undefined ? {} : {width: encoding.maxWidth}), ...(encoding.maxHeight === undefined ? {} : {height: encoding.maxHeight})})
  const quality = encoding.quality ?? 82
  // A renderer's transparent tile needs its canvas background to be visible
  // independently of the receiving UI/model. Ordinary image conversion keeps
  // alpha unless requested; JPEG always needs a background and defaults white.
  if (encoding.background !== undefined || encoding.format === 'jpeg') image = image.flatten({background: encoding.background ?? '#ffffff'})
  image = encoding.format === 'jpeg' ? image.jpeg({quality, mozjpeg: true})
    : encoding.format === 'webp' ? image.webp({quality}) : encoding.format === 'avif' ? image.avif({quality})
      : encoding.format === 'gif' ? image.gif() : encoding.format === 'tiff' ? image.tiff({compression: 'lzw'}) : image.png({compressionLevel: 9})
  // libvips bounds native execution; its timeout excludes the libuv queue.
  // Cancellation forbids publishing a result even if native work has finished.
  const {data, info} = await image.timeout({seconds: 60}).toBuffer({resolveWithObject: true})
  signal?.throwIfAborted()
  return {bytes: data, mediaType: imageFormats[encoding.format], width: info.width, height: info.pageHeight ?? info.height, pages: info.pages ?? 1}
}

// The largest JPEG within an allowance that a model accepts: the long edge
// starts at maxEdge and shrinks until the bytes fit.
export type ImageBounds = Readonly<{bytes: number; edge?: number; minimumEdge?: number}>
export async function fitImage(input: Uint8Array, bounds: ImageBounds): Promise<EncodedImage & {content: ImageRegion}> {
  const original = await imageDimensions(input), maximum = bounds.edge ?? 2048, minimum = bounds.minimumEdge ?? 1
  if (!Number.isSafeInteger(bounds.bytes) || bounds.bytes < 1 || !Number.isSafeInteger(maximum) || maximum < minimum
    || !Number.isSafeInteger(minimum) || minimum < 1)
    throw new Error('Invalid image fitting bounds')
  for (let edge = maximum; ; edge = Math.max(minimum, Math.floor(edge * 0.75))) {
    const scale = Math.min(1, edge / Math.max(original.width, original.height))
    const width = Math.max(1, Math.round(original.width * scale)), height = Math.max(1, Math.round(original.height * scale))
    const canvasWidth = Math.max(minimum, width), canvasHeight = Math.max(minimum, height)
    const encoded = await encodeImage(input, {format: 'jpeg', canvas: {width: canvasWidth, height: canvasHeight}, quality: 80, frame: 0, metadata: 'strip'})
    // Top-left padding adds no evidence and never crops or stretches content.
    // Keep its actual content rectangle for mapping native observation coords.
    const actualScale = Math.min(1, canvasWidth / original.width, canvasHeight / original.height)
    const content = {left: 0, top: 0, width: Math.max(1, Math.round(original.width * actualScale)), height: Math.max(1, Math.round(original.height * actualScale))}
    if (encoded.bytes.length <= bounds.bytes) return {...encoded, content}
    if (edge <= Math.max(minimum, 256)) throw new Error(`The image cannot be fitted into ${bounds.bytes} bytes`)
  }
}

// Pixel size as displayed, after EXIF orientation; reads the header only.
export async function imageDimensions(input: Uint8Array, expected?: string): Promise<Readonly<{width: number; height: number}>> {
  const sharp = await load()
  const {width, height, orientation, format, compression} = await sharp(input, {limitInputPixels: maxInputPixels}).metadata()
  if (expected) {
    const mime = expected.split(';')[0]!.trim().toLowerCase()
    const actual = format === 'heif' && compression === 'av1' ? 'avif' : format
    if (mime !== 'image/' + actual && !(actual === 'heif' && mime === 'image/heic')) throw new Error('Image format differs from its declared media type')
  }
  if (!width || !height) throw new Error('The image has no pixel size')
  return orientation !== undefined && orientation >= 5 ? {width: height, height: width} : {width, height}
}

// Whether bytes declare a raster format this owner decodes.
export const imageMediaType = (mediaType: string) => /^image\/(jpeg|png|webp|gif|avif|tiff|heif|heic)$/i.test(mediaType.split(';')[0]!.trim())
