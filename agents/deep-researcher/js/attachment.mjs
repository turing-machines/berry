import {valueOf} from './tools.ts'
import {inspectVideo} from './video.ts'
import {inspectMedia, readPdf, readableText, retain, sections, sourceFormat, splitText} from './sources.ts'

// A citation can refer only to decoded bytes, a reader result, or an observation of supplied media.
export async function attachmentSource(part, question, ctx) {
  const file = part.file, keys = [], issues = []
  const metadata = await valueOf(ctx.call('files_read', {file, length: 0}))
  const origin = {filename: metadata.filename, sha256: metadata.sha256}
  const format = sourceFormat(metadata)
  const save = async texts => {keys.push(...await retain(ctx, origin, texts))}

  try {
    if (readableText(format)) {
      await save(await sections(ctx, {...metadata, file}))
    } else if (format.kind === 'pdf') {
      return await readPdf(file, question, origin, ctx)
    } else if (format.container || format.kind === 'archive') {
      const {document} = await valueOf(ctx.call('archive_read', {file}))
      const entries = document.entries.filter(entry => entry.kind === 'file')
      if (!format.container && entries.length) await save(splitText('Archive members:\n' + entries.map(entry => entry.name).join('\n')))
      for (const entry of entries) {
        // Read the document body, slides or sheet data. ZIP relationships and package manifests are not prose.
        if (format.container && !/^(?:word\/(?:document|footnotes|endnotes|header\d+|footer\d+)\.xml|ppt\/(?:slides\/slide|notesSlides\/notesSlide)\d+\.xml|xl\/(?:workbook|sharedStrings|worksheets\/sheet\d+)\.xml|content\.xml)$|\.x?html?$/i.test(entry.name)) continue
        if (entry.encrypted || !entry.readable) {issues.push(entry.name + ' could not be opened.'); continue}
        const memberFormat = sourceFormat({mediaType: 'application/octet-stream', filename: entry.name})
        if (!readableText(memberFormat) && !/\.xhtml$/i.test(entry.name)) {issues.push(entry.name + ' was listed only.'); continue}
        const member = await valueOf(ctx.call('archive_read', {file, index: entry.index}, {permissions: ['archive_read', 'content_retain']}))
        const meta = await valueOf(ctx.call('files_read', {file: member.file, length: 0}))
        // Preserve cell coordinates, shared-string indices and formulas in spreadsheets.
        const prose = format.container && ['document', 'presentation'].includes(format.kind) && /\.xml$/i.test(entry.name)
        const texts = await sections(ctx, {...meta, file: member.file}, undefined, prose)
        await save(texts.map(([first, ...rest]) => [entry.name + '\n' + first, ...rest]))
      }
    } else if (format.mediaTypes.includes('application/vnd.sqlite3')) {
      const {schema} = await valueOf(ctx.call('sqlite_read', {file}))
      await save(splitText(JSON.stringify(schema)))
      for (const table of schema.filter(item => item.type === 'table')) {
        const sql = 'SELECT * FROM "' + table.name.replaceAll('"', '""') + '"'
        const {result} = await valueOf(ctx.call('sqlite_read', {file, query: {sql}, limit: 64}))
        const rows = result.rows.map(row => row.map(cell => cell.type === 'blob' ? '[binary]' : cell.value ?? null))
        await save(splitText(JSON.stringify({table: table.name, columns: result.columns, rows})))
        if (result.truncated) issues.push(table.name + ': only the first ' + rows.length + ' rows were read.')
      }
    } else {
      let probe
      if (['audio', 'video'].includes(format.kind)) {
        try {
          probe = await valueOf(ctx.call('ffmpeg_probe', {file}))
          await save(splitText(JSON.stringify(probe)))
        } catch (error) {issues.push('Media stream metadata: ' + error.message)}
      }
      const duration = Number(probe?.format?.duration)
      const visual = format.kind === 'video' && duration > 0 && Number.isFinite(duration)
        ? await inspectVideo(file, question, origin, ctx, probe, duration)
        : await inspectMedia(part, question, origin, ctx, probe ? [{data: probe}] : [])
      keys.push(...visual.sections)
      issues.push(...visual.issues)
    }
  } catch (error) {issues.push(error.message)}
  if (!keys.length && !issues.length) issues.push('No readable content was found.')
  return {...origin, sections: keys, issues}
}
