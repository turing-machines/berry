import {readFileSync} from 'node:fs'

const bytes = (name: string) => readFileSync(new URL('./images/' + name, import.meta.url))

// Authored solid-color fixtures: Pillow / pillow-heif wrote TIFF, HEIC, JP2
// and TGA; ImageMagick wrote PSD, PSB and JXL. The saved image is red; the
// second TIFF/HEIC image is blue. No camera or third-party artwork is retained.
export const imagePreviews = Object.fromEntries(([
  ['pages.tiff', 64, 48, 2], ['tiles.heic', 64, 48, 2], ['photo.jp2', 64, 48, 1], ['texture.tga', 64, 48, 1],
  ['cmyk.tiff', 64, 48, 1], ['rotated.tiff', 48, 64, 1], ['artwork.psd', 64, 48, 1], ['artwork.psb', 64, 48, 1], ['photo.jxl', 64, 48, 1],
  ['photo.heif', 64, 48, 2, 'tiles.heic'], ['layers.psd', 64, 48, 1],
] satisfies readonly [string, number, number, number, string?][]).map(([name, width, height, frames, source = name]) => [name, {bytes: bytes(source), width, height, frames}]))

export const refusedImagePreviews = {
  'broken.tiff': Buffer.from('This is not an image.'),
  // A renamed active format must not select another decoder after rejection.
  'active.tiff': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>throw new Error("File script executed")</script><image href="https://invalid.example/image.png"/></svg>'),
  'wide.tiff': bytes('wide.tiff'),
  'many-frames.tiff': bytes('many-frames.tiff'),
}
