import type Sharp from 'sharp'

// libvips loads with the first image that needs work, not with every process
// that imports a model adapter; a host without its native build says so.
let codec: Promise<typeof Sharp> | undefined
const load = () => codec ??= import('sharp').then(module => module.default, error => {
  throw new Error(`Image processing is unavailable on this host: ${error instanceof Error ? error.message : String(error)}`)
})

// One owner of raster image work: decode, orient, resize and encode in process
// with libvips through sharp, on the desktop and in hosted runtimes alike.
// Reading media, preparing assets and fitting observations share it.
export const imageFormats = Object.freeze({jpeg: 'image/jpeg', webp: 'image/webp', png: 'image/png', avif: 'image/avif'})
export type ImageFormat = keyof typeof imageFormats
export type ImageRegion = Readonly<{left: number; top: number; width: number; height: number}>
// Applied in this order: orientation, rotation, crop, then fitting inside the bounds.
export type ImageEncoding = Readonly<{format: ImageFormat; rotate?: number; crop?: ImageRegion; maxWidth?: number; maxHeight?: number; quality?: number}>
export type EncodedImage = Readonly<{bytes: Buffer; mediaType: string; width: number; height: number}>

// Decoding is bounded by pixels, not file size: a small file can declare a huge canvas.
const maxInputPixels = 100_000_000

export async function encodeImage(input: Uint8Array, encoding: ImageEncoding): Promise<EncodedImage> {
  const sharp = await load()
  // The vendor's default failure level is the one it advises for untrusted input.
  let image = sharp(input, {limitInputPixels: maxInputPixels, autoOrient: true})
  if (encoding.rotate) image = image.rotate(encoding.rotate, {background: '#ffffff'})
  if (encoding.crop) image = image.extract(encoding.crop)
  if (encoding.maxWidth !== undefined || encoding.maxHeight !== undefined) image = image.resize({fit: 'inside', withoutEnlargement: true,
    ...(encoding.maxWidth === undefined ? {} : {width: encoding.maxWidth}), ...(encoding.maxHeight === undefined ? {} : {height: encoding.maxHeight})})
  const quality = encoding.quality ?? 82
  // JPEG has no transparency; a transparent area shows as white, as on a page.
  image = encoding.format === 'jpeg' ? image.flatten({background: '#ffffff'}).jpeg({quality, mozjpeg: true})
    : encoding.format === 'webp' ? image.webp({quality}) : encoding.format === 'avif' ? image.avif({quality}) : image.png({compressionLevel: 9})
  const {data, info} = await image.toBuffer({resolveWithObject: true})
  return {bytes: data, mediaType: imageFormats[encoding.format], width: info.width, height: info.height}
}

// The largest JPEG within an allowance that a model accepts: the long edge
// starts at maxEdge and shrinks until the bytes fit.
export async function fitImage(input: Uint8Array, maxBytes: number, maxEdge = 2048): Promise<EncodedImage> {
  for (let edge = maxEdge; ; edge = Math.floor(edge * 0.75)) {
    const encoded = await encodeImage(input, {format: 'jpeg', maxWidth: edge, maxHeight: edge, quality: 80})
    if (encoded.bytes.length <= maxBytes) return encoded
    if (edge <= 256) throw new Error(`The image cannot be fitted into ${maxBytes} bytes`)
  }
}

// Pixel size as displayed, after EXIF orientation; reads the header only.
export async function imageDimensions(input: Uint8Array): Promise<Readonly<{width: number; height: number}>> {
  const sharp = await load()
  const {width, height, orientation} = await sharp(input, {limitInputPixels: maxInputPixels}).metadata()
  if (!width || !height) throw new Error('The image has no pixel size')
  return orientation !== undefined && orientation >= 5 ? {width: height, height: width} : {width, height}
}

// Whether bytes declare a raster format this owner decodes.
export const imageMediaType = (mediaType: string) => /^image\/(jpeg|png|webp|gif|avif|tiff|heif|heic)$/i.test(mediaType.split(';')[0]!.trim())
