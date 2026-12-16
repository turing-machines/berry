import {readFile} from 'node:fs/promises'
import {isDeepStrictEqual} from 'node:util'
import {init, type WrappedPdfiumModule} from '@embedpdf/pdfium'
import {pdfLimits, pdfStandardFonts, type PDFImageChange, type PDFTextChange, type PDFTextStyle} from './operation.ts'
import {decodeImagePixels, type ImagePixels} from '../images/image.ts'

type TextAppearance = Readonly<{font: string | null; size: number; matrix: readonly number[]; color: readonly number[] | null; mode: number}>
type PageObject = Readonly<{index: number; type: number; text?: string; bounds?: readonly number[]; appearance?: TextAppearance;
  image?: Readonly<{width: number; height: number; matrix: readonly number[]}>}>

// PDFium owns page-content mutation; PDF.js owns forms and page extraction.
// These are explicit collaborators of PDFDocument, never alternative writers
// for the same operation. In particular, PDFium page import loses shared form
// parents. Do not route forms or extraction through this content-only owner.
export class PDFPageObjects {
  readonly #api: WrappedPdfiumModule
  #document = 0
  #source = 0
  private constructor(api: WrappedPdfiumModule) {this.#api = api}
  static async open(bytes: Uint8Array) {
    // Resolve the pinned local WASM explicitly: no CDN or ambient font service.
    const wasm = await readFile(new URL(import.meta.resolve('@embedpdf/pdfium/pdfium.wasm')))
    const api = await init({wasmBinary: Uint8Array.from(wasm).buffer})
    api.PDFiumExt_Init()
    const owner = new PDFPageObjects(api)
    try {owner.#open(bytes); return owner} catch (error) {owner.close(); throw error}
  }
  #open(bytes: Uint8Array) {
    this.#source = this.#api.pdfium.wasmExports.malloc(bytes.byteLength)
    if (!this.#source) throw new Error('PDFium could not allocate the input document')
    this.#api.pdfium.HEAPU8.set(bytes, this.#source)
    this.#document = this.#api.FPDF_LoadMemDocument(this.#source, bytes.byteLength, '')
    if (!this.#document) throw new Error('PDFium could not open the PDF document')
  }
  #release() {
    if (this.#document) this.#api.FPDF_CloseDocument(this.#document)
    this.#document = 0
    if (this.#source) this.#api.pdfium.wasmExports.free(this.#source)
    this.#source = 0
  }
  close() {this.#release(); this.#api.FPDF_DestroyLibrary()}
  #memory<T>(bytes: number, use: (pointer: number) => T): T {
    const pointer = this.#api.pdfium.wasmExports.malloc(bytes)
    if (!pointer) throw new Error('PDFium could not allocate operation memory')
    try {return use(pointer)} finally {this.#api.pdfium.wasmExports.free(pointer)}
  }
  #page<T>(number: number, use: (page: number) => T): T {
    if (!Number.isSafeInteger(number) || number < 1 || number > this.#api.FPDF_GetPageCount(this.#document))
      throw new Error('PDF page operations require an existing one-based page number')
    const page = this.#api.FPDF_LoadPage(this.#document, number - 1)
    if (!page) throw new Error('PDFium could not open page ' + number)
    try {return use(page)} finally {this.#api.FPDF_ClosePage(page)}
  }
  #matrix(object: number) {
    return this.#memory(24, pointer => {
      if (!this.#api.FPDFPageObj_GetMatrix(object, pointer)) throw new Error('PDFium could not inspect the object matrix')
      return Array.from({length: 6}, (_, at) => this.#api.pdfium.getValue(pointer + at * 4, 'float') as number)
    })
  }
  #setMatrix(object: number, matrix: readonly number[]) {
    if (matrix.length !== 6 || matrix.some(value => !Number.isFinite(value) || Math.abs(value) > 1000000)
      || matrix[0]! * matrix[3]! - matrix[1]! * matrix[2]! === 0)
      throw new Error('PDF placement requires a bounded invertible matrix')
    this.#memory(24, pointer => {
      matrix.forEach((value, at) => this.#api.pdfium.setValue(pointer + 4 * at, value, 'float'))
      if (!this.#api.FPDFPageObj_SetMatrix(object, pointer)) throw new Error('PDFium could not set the object matrix')
    })
  }
  #appearance(object: number): TextAppearance {
    const api = this.#api, font = api.FPDFTextObj_GetFont(object)
    const length = api.FPDFFont_GetBaseFontName(font, 0, 0)
    if (length < 0 || length > 4096) throw new Error('PDFium returned an invalid font name')
    const name = length === 0 ? null : this.#memory(length, pointer => {
      if (api.FPDFFont_GetBaseFontName(font, pointer, length) !== length) throw new Error('PDFium could not inspect the font name')
      return api.pdfium.UTF8ToString(pointer, length)
    })
    return this.#memory(20, pointer => {
      if (!api.FPDFTextObj_GetFontSize(object, pointer))
        throw new Error('PDFium could not inspect the text appearance')
      const color = api.FPDFPageObj_GetFillColor(object, pointer + 4, pointer + 8, pointer + 12, pointer + 16)
        ? [4, 8, 12, 16].map(offset => api.pdfium.getValue(pointer + offset, 'i32') as number) : null
      return {font: name, size: api.pdfium.getValue(pointer, 'float') as number,
        matrix: this.#matrix(object),
        color, mode: api.FPDFTextObj_GetTextRenderMode(object)}
    })
  }
  #objects(page: number): readonly PageObject[] {
    const api = this.#api, textPage = api.FPDFText_LoadPage(page)
    if (!textPage) throw new Error('PDFium could not inspect page text')
    try {
      // Layout extraction invents whitespace between objects. Compare literal
      // object characters, not those generated separators or concatenated runs.
      const strings = new Map<number, string[]>()
      let size = 0
      for (let at = 0; at < api.FPDFText_CountChars(textPage); at++) {
        if (api.FPDFText_IsGenerated(textPage, at) === 1) continue
        const object = api.FPDFText_GetTextObject(textPage, at)
        const value = String.fromCodePoint(api.FPDFText_GetUnicode(textPage, at))
        size += Buffer.byteLength(value)
        if (size > pdfLimits.resultBytes) throw new Error('PDF page text exceeds the result allowance')
        const characters = strings.get(object)
        if (characters) characters.push(value)
        else strings.set(object, [value])
      }
      const count = api.FPDFPage_CountObjects(page)
      if (count < 0 || count > 100000) throw new Error('PDF page object count exceeds the inspection allowance')
      return Array.from({length: count}, (_, index) => {
        const object = api.FPDFPage_GetObject(page, index), type = api.FPDFPageObj_GetType(object)
        if (type !== 1 && type !== 3) return {index, type}
        const bounds = this.#memory(16, pointer => {
          if (!api.FPDFPageObj_GetBounds(object, pointer, pointer + 4, pointer + 8, pointer + 12))
            throw new Error('PDFium could not inspect object bounds')
          return [0, 4, 8, 12].map(offset => api.pdfium.getValue(pointer + offset, 'float') as number)
        })
        if (type === 3) return this.#memory(8, pointer => {
          if (!api.FPDFImageObj_GetImagePixelSize(object, pointer, pointer + 4)) throw new Error('PDFium could not inspect image size')
          return {index, type, bounds, image: {width: api.pdfium.getValue(pointer, 'i32') as number,
            height: api.pdfium.getValue(pointer + 4, 'i32') as number, matrix: this.#matrix(object)}}
        })
        return {index, type, text: strings.get(object)?.join('') ?? '', bounds, appearance: this.#appearance(object)}
      })
    } finally {api.FPDFText_ClosePage(textPage)}
  }
  inspect(number: number) {
    return this.#page(number, page => {
      const objects = this.#objects(page)
      return {textObjects: objects.filter(object => object.type === 1)
        .map(({index, text, bounds, appearance}) => ({index, text: text!, bounds: bounds!, appearance: appearance!})),
      imageObjects: objects.filter(object => object.type === 3).map(({index, bounds, image}) => ({index, bounds: bounds!, ...image!}))}
    })
  }
  #restyle(page: number, index: number | undefined, style: PDFTextStyle) {
    const api = this.#api, previous = index === undefined ? 0 : api.FPDFPage_GetObject(page, index)
    // PDFium has no public font setter. An explicit style replaces the whole
    // glyph run with vendor defaults plus these declared attributes; it never
    // masquerades as preserving the old graphics state or falls back on error.
    // Marks and clipping can affect structure or other objects, so resetting
    // their text object is outside this operation's authority.
    const clip = previous && api.FPDFPageObj_GetClipPath(previous)
    // For a valid object's clip handle PDFium returns -1 when it has no clip
    // data. Zero is different: a referenced clip can contain text, not paths.
    // Do not treat zero paths as proof that removing this clip is harmless.
    if (previous && (api.FPDFPageObj_CountMarks(previous) !== 0 || api.FPDFTextObj_GetTextRenderMode(previous) >= 4
      || !clip || api.FPDFClipPath_CountPaths(clip) !== -1))
      throw new Error('Explicit PDF text styling requires an unmarked, unclipped text object')
    if (!pdfStandardFonts.includes(style.font) || !Number.isFinite(style.size) || style.size <= 0 || style.size > 1000
      || style.color.length !== 3 || style.color.some(value => !Number.isInteger(value) || value < 0 || value > 255))
      throw new Error('PDF text style requires a standard font, positive size, invertible matrix and RGB color')
    const font = api.FPDFText_LoadStandardFont(this.#document, style.font)
    if (!font) throw new Error('PDFium could not load the requested standard font')
    let replacement = 0
    try {
      replacement = api.FPDFPageObj_CreateTextObj(this.#document, font, style.size)
      if (!replacement) throw new Error('PDFium could not create the styled text object')
      this.#setMatrix(replacement, style.matrix)
      if (!api.FPDFPageObj_SetFillColor(replacement, style.color[0]!, style.color[1]!, style.color[2]!, 255))
        throw new Error('PDFium could not set the text color')
      if (previous) {
        if (!api.FPDFPage_RemoveObject(page, previous)) throw new Error('PDFium could not remove the original text object')
        api.FPDFPageObj_Destroy(previous)
      }
      if (!api.FPDFPage_InsertObjectAtIndex(page, replacement, index ?? api.FPDFPage_CountObjects(page))) throw new Error('PDFium could not insert the styled text object')
      replacement = 0 // The page owns the inserted object, including on later failures.
    } finally {
      if (replacement) api.FPDFPageObj_Destroy(replacement)
      api.FPDFFont_Close(font)
    }
  }
  #insertImage(page: number, change: Extract<PDFImageChange, {image: Uint8Array}>, pixels: ImagePixels) {
    const api = this.#api, height = change.width * pixels.height / pixels.width
    if (!Number.isFinite(change.width) || change.width <= 0) throw new Error('PDF image width must be positive')
    let object = api.FPDFPageObj_NewImageObj(this.#document)
    if (!object) throw new Error('PDFium could not create the image object')
    try {
      this.#memory(pixels.bytes.length, pointer => {
        // PDFium accepts straight-alpha BGRA; the shared decoder returns RGBA.
        api.pdfium.HEAPU8.set(pixels.bytes, pointer)
        for (let at = 0; at < pixels.bytes.length; at += 4) {
          api.pdfium.HEAPU8[pointer + at] = pixels.bytes[at + 2]!
          api.pdfium.HEAPU8[pointer + at + 2] = pixels.bytes[at]!
        }
        const bitmap = api.FPDFBitmap_CreateEx(pixels.width, pixels.height, 4, pointer, pixels.width * 4)
        if (!bitmap) throw new Error('PDFium could not create the image bitmap')
        try {
          if (!api.FPDFImageObj_SetBitmap(0, 0, object, bitmap)) throw new Error('PDFium could not embed the image pixels')
        } finally {api.FPDFBitmap_Destroy(bitmap)}
      })
      this.#setMatrix(object, [change.width, 0, 0, height, change.x, change.y])
      if (!api.FPDFPage_InsertObjectAtIndex(page, object, api.FPDFPage_CountObjects(page))) throw new Error('PDFium could not insert the image object')
      object = 0
    } finally {if (object) api.FPDFPageObj_Destroy(object)}
  }
  async edit(changes: readonly PDFTextChange[], images: readonly PDFImageChange[]) {
    const api = this.#api
    if (api.EPDF_IsEncrypted(this.#document) || api.FPDF_GetSignatureCount(this.#document) !== 0)
      throw new Error('PDF page editing requires an unsigned, unencrypted document')
    const decoded = new Map<PDFImageChange, ImagePixels>()
    let pixels = 0
    for (const change of images) if (change.image) {
      const image = await decodeImagePixels(change.image, pdfLimits.imagePixels)
      pixels += image.width * image.height
      if (pixels > pdfLimits.imagePixels) throw new Error('PDF inserted images exceed the combined pixel allowance')
      decoded.set(change, image)
    }
    const expected = new Map<number, {objects: readonly PageObject[]; changed: ReadonlySet<number>}>()
    for (const number of new Set([...changes, ...images].map(change => change.page))) this.#page(number, page => {
      const before = this.#objects(page), selected = new Map<number, PDFTextChange>()
      for (const change of changes.filter(change => change.page === number)) {
        const index = change.index ?? before.length + [...selected.values()].filter(item => item.index === undefined).length
        if (selected.has(index)) throw new Error('A PDF text object may be changed only once')
        const object = before[index]
        if (change.index !== undefined && (!Number.isSafeInteger(index) || !object || object.type !== 1 || object.text !== change.before))
          throw new Error('PDF text object or expected original text does not match the supplied document')
        if (!change.value || /[\u0000-\u001f\u007f]/u.test(change.value) || !change.value.isWellFormed())
          throw new Error('PDF text replacement must be nonempty text without control characters')
        if (Buffer.byteLength(change.value) > pdfLimits.resultBytes) throw new Error('PDF replacement exceeds the text allowance')
        selected.set(index, change)
      }
      for (const [index, change] of selected) this.#memory((change.value.length + 1) * 2, pointer => {
        if (change.style) this.#restyle(page, change.index, change.style)
        api.pdfium.stringToUTF16(change.value, pointer, (change.value.length + 1) * 2)
        // Without an explicit style the existing object retains its font,
        // matrix, paint and marks. Both modes use the same text/save proof.
        if (!api.FPDFText_SetText(api.FPDFPage_GetObject(page, index), pointer))
          throw new Error('PDFium could not replace the text object')
      })
      const changed = new Set(selected.keys())
      for (const change of images.filter(change => change.page === number)) {
        if (change.image) this.#insertImage(page, change, decoded.get(change)!)
        else {
          const object = before[change.index]
          if (changed.has(change.index) || !Number.isSafeInteger(change.index) || object?.type !== 3
            || !isDeepStrictEqual(object.image!.matrix, change.before)) throw new Error('PDF image object or expected placement does not match the supplied document')
          if (!Number.isFinite(change.scale) || change.scale <= 0 || change.scale > 100) throw new Error('PDF image scaling requires a positive factor up to 100')
          this.#setMatrix(api.FPDFPage_GetObject(page, change.index), change.before.map((value, at) => at < 4 ? value * change.scale : value))
          changed.add(change.index)
        }
      }
      if (!api.FPDFPage_GenerateContent(page)) throw new Error('PDFium could not serialize the edited page content')
      const after = this.#objects(page)
      expected.set(number, {changed, objects: after.map(object => {
        const change = selected.get(object.index), style = change?.style
        return change ? {...object, text: change.value, ...style ? {appearance: {
          font: style.font, size: Math.fround(style.size), matrix: style.matrix.map(Math.fround), color: [...style.color, 255], mode: 0,
        }} : {}} : object
      })})
      for (const object of before) if (!changed.has(object.index) && !isDeepStrictEqual(object, after[object.index]))
        throw new Error('PDF page editing changed an unrelated object')
    })
    const writer = api.PDFiumExt_OpenFileWriter()
    if (!writer) throw new Error('PDFium could not open its document writer')
    let bytes: Uint8Array
    try {
      if (!api.PDFiumExt_SaveAsCopy(this.#document, writer)) throw new Error('PDFium could not save the edited document')
      const size = api.PDFiumExt_GetFileWriterSize(writer)
      if (size <= 0 || size > pdfLimits.bytes) throw new Error('The saved PDF exceeds the 64 MiB encoded output allowance')
      bytes = this.#memory(size, pointer => {
        if (api.PDFiumExt_GetFileWriterData(writer, pointer, size) !== size) throw new Error('PDFium returned an incomplete saved document')
        return Uint8Array.from(api.pdfium.HEAPU8.subarray(pointer, pointer + size))
      })
    } finally {api.PDFiumExt_CloseFileWriter(writer)}
    this.#release()
    this.#open(bytes)
    for (const [number, {objects, changed}] of expected) this.#page(number, page => {
      const comparable = (object: PageObject) => changed.has(object.index) && object.type === 1
        ? {index: object.index, type: object.type, text: object.text, appearance: object.appearance} : object
      // FPDFText_SetText can return true while dropping unavailable glyphs.
      // A native success flag is not a receipt for the requested content.
      if (!isDeepStrictEqual(this.#objects(page).map(comparable), objects.map(comparable)))
        throw new Error('The saved PDF does not preserve the requested text objects; the embedded font may lack required glyphs')
    })
    return bytes
  }
}
