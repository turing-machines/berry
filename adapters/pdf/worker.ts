import {parentPort, workerData} from 'node:worker_threads'
import {fileURLToPath} from 'node:url'
import {sep} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {AnnotationType, getDocument, GlobalWorkerOptions, type PDFDocumentProxy} from 'pdfjs-dist/legacy/build/pdf.mjs'
import {pdfLimits, type PDFOperation, type PDFResult} from './operation.ts'
import {PDFPageObjects} from './page-objects.ts'
import {pdfLayout} from './layout.ts'
import type {Value} from '../../runtime/memory/value.ts'

const vendor = new URL('./', import.meta.resolve('pdfjs-dist/package.json'))
// PDF.js resolves its default worker beside the importing bundle. The adapter
// owns the vendor files' location in both source and compiled runtimes.
GlobalWorkerOptions.workerSrc = new URL('legacy/build/pdf.worker.mjs', vendor).href
const assets = fileURLToPath(vendor).replaceAll(sep, '/')

const fieldSemantics = (field: Record<string, unknown>, pageIndex = field.pageIndex) => JSON.stringify([
  pageIndex, field.fieldName, field.fieldType, field.rect, field.fieldValue, field.fieldFlags, field.options,
])

// One operation pipeline owns retained bytes. Vendor collaborators own their
// native models: PDF.js for forms/extraction, PDFium for page-content objects.
// Never introduce a second editable Berry document or publication path here.
class PDFDocument {
  #loading
  #bytes: Uint8Array
  constructor(bytes: Uint8Array) {this.#bytes = bytes; this.#loading = this.#open(bytes)}
  #open(bytes: Uint8Array) {
    // PDF.js concatenates asset names and requires a trailing forward slash.
    // Its Node factory reads filesystem paths, so file:// strings are invalid;
    // normalize native separators once, including on Windows and UNC paths.
    return getDocument({data: new Uint8Array(bytes),
      cMapUrl: assets + 'cmaps/', standardFontDataUrl: assets + 'standard_fonts/', wasmUrl: assets + 'wasm/',
      enableXfa: false, stopAtErrors: true, useSystemFonts: false, maxImageSize: 64 * 1024 * 1024})
  }
  async #replace(bytes: Uint8Array) {
    if (!bytes?.byteLength) throw new Error('PDF.js returned no saved document')
    if (bytes.byteLength > pdfLimits.bytes) throw new Error('The saved PDF exceeds the 64 MiB encoded output allowance')
    await this.#loading.destroy()
    this.#bytes = bytes
    this.#loading = this.#open(bytes)
    return this.#loading.promise
  }
  async #fields(document: PDFDocumentProxy, selected?: readonly number[]) {
    // The scripting projection getFieldObjects loses multi-select values and
    // field flags. Read, admission and round-trip checks use the same complete
    // vendor annotation data. Editing checks every page; reading touches only
    // its selected pages, without scanning the rest of a large document.
    const skipped = new Set<number>()
    if (selected) {
      const included = new Set(selected.map(number => number - 1))
      for (let index = 0; index < document.numPages; index++) if (!included.has(index)) skipped.add(index)
    }
    return (await document.getAnnotationsByType(new Set([AnnotationType.WIDGET]), skipped) ?? []) as Record<string, unknown>[]
  }
  async run(operation: PDFOperation) {
    let document = await this.#loading.promise
    const pages = operation.pages ?? (operation.operation === 'read'
      ? Array.from({length: Math.min(document.numPages, pdfLimits.readPages)}, (_, i) => i + 1)
      : operation.operation === 'render' ? [1] : undefined)
    if (pages && (!pages.length || pages.some(page => !Number.isSafeInteger(page) || page < 1 || page > document.numPages)))
      throw new Error('PDF pages must be existing one-based page numbers')
    if (operation.operation === 'read') return this.describe(document, await this.#fields(document, pages!), pages!, operation.objects === true, operation.visuals !== false)
    if (operation.operation === 'render') return this.render(document, pages!, operation.maxEdge ?? 1600)
    let fields = await this.#fields(document)
    if (!pages && !operation.fields?.length && !operation.text?.length && !operation.images?.length)
      throw new Error('PDF editing requires text, image or field changes or an explicit page selection')
    let bytes: Uint8Array | undefined
    const contentPages = new Map<number, ReturnType<PDFPageObjects['inspect']>>()
    if (operation.text?.length || operation.images?.length) {
      const objects = await PDFPageObjects.open(this.#bytes)
      try {
        bytes = await objects.edit(operation.text ?? [], operation.images ?? [])
        for (const number of new Set([...(operation.text ?? []), ...(operation.images ?? [])].map(change => change.page))) contentPages.set(number, objects.inspect(number))
      } finally {objects.close()}
      document = await this.#replace(bytes)
      const saved = await this.#fields(document)
      // Later form edits still address the original operand's widget IDs.
      // Refuse a content rewrite that changes those identities or semantics.
      const identities = (values: Record<string, unknown>[]) => values.map(field => JSON.stringify([field.id, fieldSemantics(field)])).sort()
      if (!isDeepStrictEqual(identities(saved), identities(fields)))
        throw new Error('The content-edited PDF does not preserve the original form fields')
    }
    const widgets = new Map(fields.map(field => [field.id, field]))
    const changed = new Map<string, string>()
    const expected = new Map(fields.map(field => [field.id, field.fieldValue]))
    for (const change of operation.fields ?? []) {
      const widget = widgets.get(change.id)
      if (!widget || widget.readOnly !== false) throw new Error('PDF field widget is absent or read-only: ' + change.id)
      // A missing name does not establish shared identity: two unrelated
      // unnamed widgets must never be mutated as one field.
      if (typeof widget.fieldName !== 'string' || !widget.fieldName)
        throw new Error('PDF field has no unambiguous name: ' + change.id)
      // Widgets with one field name share one value. Two requests for that
      // field are ambiguous, even when they address different radio widgets.
      if (changed.has(widget.fieldName)) throw new Error('A PDF field may be changed only once: ' + change.id)
      changed.set(widget.fieldName, change.id)
      const type = widget.fieldType
      if (!(type === 'Tx' && typeof change.value === 'string'
        || type === 'Btn' && (widget.checkBox || widget.radioButton) && typeof change.value === 'boolean'
        || type === 'Ch' && (typeof change.value === 'string' || Array.isArray(change.value))))
        throw new Error('PDF field value does not match its supported widget type: ' + change.id)
      if (type === 'Tx' && typeof widget.maxLen === 'number' && widget.maxLen > 0 && (change.value as string).length > widget.maxLen)
        throw new Error('PDF text field exceeds its declared maximum length: ' + change.id)
      let value = change.value
      if (type === 'Ch') {
        const values = typeof value === 'string' ? [value] : value as readonly string[]
        const options = (widget.options as {exportValue: string}[]).map(option => option.exportValue)
        // ISO 32000 AcroForm Edit flag (bit 19) allows custom combo text.
        // All other choices must name existing export values. PDF.js does not
        // validate them, and /I serialization requires native option order.
        const editableCombo = widget.combo === true && typeof widget.fieldFlags === 'number' && (widget.fieldFlags & 0x40000) !== 0
        if ((!widget.multiSelect && values.length > 1) || new Set(values).size !== values.length
          || !editableCombo && values.some(value => !options.includes(value)))
          throw new Error('PDF choice values are not valid selections: ' + change.id)
        value = editableCombo ? [...values] : options.filter(option => values.includes(option))
      }
      let fieldValue: unknown = value
      if (type === 'Btn') {
        const selected = widget.radioButton ? widget.buttonValue : widget.exportValue
        if (typeof selected !== 'string') throw new Error('PDF button has no supported export value: ' + change.id)
        // PDF.js can select a radio but cannot clear its stored parent /V.
        // Never accept a widget appearance change as a changed field value.
        if (widget.radioButton && value === false && widget.fieldValue === selected)
          throw new Error('PDF.js cannot clear the selected radio field; select another option instead: ' + change.id)
        fieldValue = value ? selected : widget.radioButton ? widget.fieldValue : 'Off'
      }
      for (const sibling of fields.filter(field => field.fieldName === widget.fieldName)) {
        if (sibling.readOnly !== false || sibling.fieldType !== type)
          throw new Error('PDF field widgets have incompatible constraints: ' + change.id)
        expected.set(sibling.id, fieldValue)
        // Match the vendor AnnotationLayer: one field update reaches all its
        // widgets; radio selection also clears the previous appearance state.
        const stored = type === 'Btn' ? fieldValue === (sibling.radioButton ? sibling.buttonValue : sibling.exportValue) : value
        document.annotationStorage.setValue(sibling.id as string, {value: stored})
      }
    }
    const expectedPages = pages?.length ?? document.numPages
    // PDF.js 6.4.299 extraction ignores existing form-widget changes in
    // annotationStorage (upstream #22132). Serialize and reopen first; never
    // report a combined edit while silently discarding its filled values.
    if (changed.size) {
      bytes = await document.saveDocument()
      document = await this.#replace(bytes)
      const saved = await this.#fields(document)
      // Vendor success is not our success receipt. Reopen the serialized file
      // and check every field, including untouched siblings, before retention.
      if (saved.length !== fields.length || saved.some(field => !expected.has(field.id) || !isDeepStrictEqual(field.fieldValue, expected.get(field.id))))
        throw new Error('The saved PDF does not preserve the requested field values')
      fields = saved
    }
    if (pages) {
      // includePages is a membership filter, not an ordering instruction.
      // Explicit positions preserve order and repeated pages. Explicit null
      // selects this document; omission can silently extract nothing.
      bytes = await document.extractPages(pages.map((page, index) => ({document: null, includePages: [page - 1], pageIndices: [index]})))
      document = await this.#replace(bytes)
      // Extraction renumbers object IDs. Compare native field semantics at
      // the requested page positions, not stale IDs or only the page count.
      const expectedFields = pages.flatMap((page, index) => fields.filter(field => field.pageIndex === page - 1).map(field => fieldSemantics(field, index))).sort()
      const actualFields = (await this.#fields(document)).map(field => fieldSemantics(field)).sort()
      if (!isDeepStrictEqual(actualFields, expectedFields)) throw new Error('The extracted PDF does not preserve the selected fields')
    }
    if (document.numPages !== expectedPages) throw new Error('The saved PDF does not contain the requested pages')
    if (contentPages.size && (changed.size || pages)) {
      const objects = await PDFPageObjects.open(this.#bytes)
      try {
        // Verify the final pipeline output too: a later vendor stage must not
        // discard a preceding text edit, including reordered/repeated pages.
        for (const [number, expected] of contentPages) {
          const positions = pages ? pages.flatMap((page, at) => page === number ? [at + 1] : []) : [number]
          for (const position of positions) if (!isDeepStrictEqual(objects.inspect(position), expected))
            throw new Error('The final PDF does not preserve the edited page content')
        }
      } finally {objects.close()}
    }
    return {document: {pages: document.numPages, changedWidgets: [...changed.values()],
      editedPages: [...contentPages.keys()]} as Value, bytes: bytes!}
  }
  async render(document: PDFDocumentProxy, pages: readonly number[], maxEdge: number) {
    if (pages.length > pdfLimits.renderPages || !Number.isSafeInteger(maxEdge) || maxEdge < 64 || maxEdge > 4096)
      throw new Error('Render at most four PDF pages with a maximum edge between 64 and 4096 pixels')
    // Use PDF.js's own Node canvas factory, including saved form appearances.
    // Rendering and page geometry share the same vendor and coordinate transform.
    type Canvas = HTMLCanvasElement & {toBuffer(format: 'image/png'): Buffer}
    const factory = document.canvasFactory as {create(width: number, height: number): {canvas: Canvas}; destroy(holder: {canvas: Canvas}): void}
    const images: NonNullable<PDFResult['images']>[number][] = []
    let total = 0
    for (const number of pages) {
      const page = await document.getPage(number), original = page.getViewport({scale: 1})
      const requested = maxEdge / Math.max(original.width, original.height)
      const wantedWidth = Math.ceil(original.width * requested), wantedHeight = Math.ceil(original.height * requested)
      // maxEdge is an upper bound. Fit both resource bounds before allocating;
      // a valid high-resolution request must not require a guessed smaller retry.
      const fit = Math.min(1, Math.sqrt(pdfLimits.imagePixels / (wantedWidth * wantedHeight)))
      const width = Math.max(1, Math.floor(wantedWidth * fit)), height = Math.max(1, Math.floor(wantedHeight * fit))
      const viewport = page.getViewport({scale: Math.min(requested, width / original.width, height / original.height)})
      if (!Number.isSafeInteger(width * height) || width * height > pdfLimits.imagePixels) throw new Error('PDF rendering exceeds the pixel allowance')
      const holder = factory.create(width, height)
      try {
        await page.render({canvas: holder.canvas, viewport}).promise
        const bytes = holder.canvas.toBuffer('image/png')
        total += bytes.length
        if (total > pdfLimits.bytes) throw new Error('PDF rendering exceeds the encoded output allowance')
        images.push({page: number, width, height, bytes})
      } finally {factory.destroy(holder); page.cleanup()}
    }
    return {document: {pages: document.numPages, rendered: images.map(({page, width, height}) => ({page, width, height}))} as Value, images}
  }
  async describe(document: PDFDocumentProxy, fields: Record<string, unknown>[], selected: readonly number[], includeObjects: boolean, visuals: boolean) {
    if (selected.length > pdfLimits.readPages) throw new Error('Read at most eight PDF pages per call; continue with the returned nextPage')
    const pages = []
    const visual: number[] = []
    let resultBytes = 0
    const objects = includeObjects ? await PDFPageObjects.open(this.#bytes) : undefined
    try {
      for (const number of selected) {
        const page = await document.getPage(number), viewport = page.getViewport({scale: 1})
        const content = await page.getTextContent({includeMarkedContent: true})
        const layout = pdfLayout(content, await page.getStructTree(), viewport)
        // Inferred rows are not semantic source labels. A financial form's
        // readable text paired inventory values with receivables; provide its
        // original pixels through the same bounded visual-review path.
        if (layout.warnings.some(w => ['no-extractable-text', 'unreliable-text-encoding', 'inferred-table-structure'].includes(w))) visual.push(number)
        const value = {number, width: viewport.width, height: viewport.height, rotation: page.rotate,
          ...layout, ...objects ? objects.inspect(number) : {}}
        resultBytes += Buffer.byteLength(JSON.stringify(value))
        if (resultBytes > pdfLimits.resultBytes) throw new Error('PDF structure exceeds the result allowance; request fewer pages')
        pages.push(value)
        page.cleanup()
      }
    } finally {objects?.close()}
    const metadata = await document.getMetadata()
    const rendered = visuals && visual.length ? await this.render(document, visual.slice(0, pdfLimits.renderPages), 1600) : undefined
    return {document: JSON.parse(JSON.stringify({pages: document.numPages, selected: pages,
      coordinates: 'points, top-left origin, [left, top, right, bottom] after page rotation; editing objects use native PDF coordinates',
      nextPage: Math.max(...selected) < document.numPages ? Math.max(...selected) + 1 : null,
      visualReview: {included: visual.slice(0, pdfLimits.renderPages), remaining: visual.slice(pdfLimits.renderPages)},
      fields, metadata: metadata.info,
      permissions: await document.getPermissions()})) as Value, ...rendered ? {images: rendered.images} : {}}
  }
  close() {return this.#loading.destroy()}
}

const {bytes, operation} = workerData as {bytes: Uint8Array; operation: PDFOperation}
const document = new PDFDocument(bytes)
try {
  const result = await document.run(operation)
  if (Buffer.byteLength(JSON.stringify(result.document)) > pdfLimits.resultBytes)
    throw new Error('PDF inspection exceeds the result allowance')
  // Release the document before reporting success. The host owns cancellation
  // and joins worker exit even when vendor initialization or decoding fails.
  await document.close()
  parentPort!.postMessage({result})
} catch (error) {
  await document.close().catch(() => {})
  parentPort!.postMessage({error: error instanceof Error ? error.message : String(error)})
} finally {parentPort!.close()}
