import {MediaType} from './media-type.ts'

export type FileKind = 'pdf' | 'document' | 'spreadsheet' | 'presentation' | 'archive' | 'model' | 'book' | 'database' | 'code' | 'text' | 'image' | 'audio' | 'video' | 'file'
export type FileFormat = Readonly<{extensions: readonly string[]; mediaTypes: readonly [string, ...string[]]; kind: FileKind; container?: 'application/zip'; text?: true; preview?: 'markdown' | 'mermaid' | 'plot' | 'image' | 'archive' | 'model' | 'book'}>

// Shared format knowledge describes bytes and display hints, not decoder
// availability. A format may have multiple externally supplied MIME types;
// the first is preferred when inferring metadata from a name. Keep them in
// this one descriptor: do not rewrite retained MIME or grow a second lookup.
// Workspace reads, attachment labels and viewers must not grow
// their own extension tables. A renderer still has to validate its input.
export const fileFormats: readonly FileFormat[] = [
  {extensions: ['png'], mediaTypes: ['image/png'], kind: 'image'},
  {extensions: ['jpg', 'jpeg'], mediaTypes: ['image/jpeg'], kind: 'image'},
  {extensions: ['gif'], mediaTypes: ['image/gif'], kind: 'image'},
  {extensions: ['webp'], mediaTypes: ['image/webp'], kind: 'image'},
  {extensions: ['avif'], mediaTypes: ['image/avif'], kind: 'image'},
  {extensions: ['bmp'], mediaTypes: ['image/bmp'], kind: 'image'},
  {extensions: ['ico'], mediaTypes: ['image/x-icon'], kind: 'image'},
  {extensions: ['svg'], mediaTypes: ['image/svg+xml'], kind: 'image'},
  {extensions: ['heic'], mediaTypes: ['image/heic'], kind: 'image', preview: 'image'},
  {extensions: ['heif'], mediaTypes: ['image/heif'], kind: 'image', preview: 'image'},
  {extensions: ['tif', 'tiff'], mediaTypes: ['image/tiff'], kind: 'image', preview: 'image'},
  {extensions: ['psd'], mediaTypes: ['image/vnd.adobe.photoshop'], kind: 'image', preview: 'image'},
  {extensions: ['psb'], mediaTypes: ['image/vnd.adobe.photoshop'], kind: 'image', preview: 'image'},
  {extensions: ['jp2'], mediaTypes: ['image/jp2'], kind: 'image', preview: 'image'},
  {extensions: ['jxl'], mediaTypes: ['image/jxl'], kind: 'image', preview: 'image'},
  {extensions: ['tga'], mediaTypes: ['image/x-tga'], kind: 'image', preview: 'image'},
  {extensions: ['mp3'], mediaTypes: ['audio/mpeg'], kind: 'audio'},
  {extensions: ['wav'], mediaTypes: ['audio/wav'], kind: 'audio'},
  {extensions: ['ogg', 'oga', 'opus'], mediaTypes: ['audio/ogg'], kind: 'audio'},
  {extensions: ['m4a'], mediaTypes: ['audio/mp4'], kind: 'audio'},
  {extensions: ['aac'], mediaTypes: ['audio/aac'], kind: 'audio'},
  {extensions: ['flac'], mediaTypes: ['audio/flac'], kind: 'audio'},
  {extensions: ['weba'], mediaTypes: ['audio/webm'], kind: 'audio'},
  {extensions: ['mp4', 'm4v'], mediaTypes: ['video/mp4'], kind: 'video'},
  {extensions: ['webm'], mediaTypes: ['video/webm'], kind: 'video'},
  {extensions: ['ogv'], mediaTypes: ['video/ogg'], kind: 'video'},
  {extensions: ['mov'], mediaTypes: ['video/quicktime'], kind: 'video'},
  {extensions: ['avi'], mediaTypes: ['video/x-msvideo'], kind: 'video'},
  {extensions: ['mkv'], mediaTypes: ['video/x-matroska'], kind: 'video'},
  {extensions: ['pdf'], mediaTypes: ['application/pdf'], kind: 'pdf'},
  {extensions: ['ics'], mediaTypes: ['text/calendar'], kind: 'document'},
  {extensions: ['vcf'], mediaTypes: ['text/vcard', 'text/x-vcard'], kind: 'document'},
  {extensions: ['eml'], mediaTypes: ['message/rfc822'], kind: 'document'},
  {extensions: ['mid', 'midi'], mediaTypes: ['audio/midi', 'audio/x-midi'], kind: 'audio'},
  {extensions: ['musicxml'], mediaTypes: ['application/vnd.recordare.musicxml+xml'], kind: 'document'},
  {extensions: ['mxl'], mediaTypes: ['application/vnd.recordare.musicxml'], container: 'application/zip', kind: 'document'},
  {extensions: ['sqlite', 'sqlite3', 'db'], mediaTypes: ['application/vnd.sqlite3'], kind: 'database'},
  {extensions: ['parquet'], mediaTypes: ['application/vnd.apache.parquet'], kind: 'database'},
  {extensions: ['arrow'], mediaTypes: ['application/vnd.apache.arrow.file'], kind: 'database'},
  {extensions: ['arrows'], mediaTypes: ['application/vnd.apache.arrow.stream'], kind: 'database'},
  {extensions: ['epub'], mediaTypes: ['application/epub+zip'], container: 'application/zip', kind: 'book', preview: 'book'},
  {extensions: ['fb2'], mediaTypes: ['application/x-fictionbook+xml'], kind: 'book', preview: 'book'},
  {extensions: ['mobi', 'azw'], mediaTypes: ['application/x-mobipocket-ebook'], kind: 'book', preview: 'book'},
  {extensions: ['azw3'], mediaTypes: ['application/vnd.amazon.mobi8-ebook'], kind: 'book', preview: 'book'},
  {extensions: ['doc'], mediaTypes: ['application/msword'], kind: 'document'},
  {extensions: ['docx'], mediaTypes: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'], container: 'application/zip', kind: 'document'},
  {extensions: ['docm'], mediaTypes: ['application/vnd.ms-word.document.macroenabled.12'], container: 'application/zip', kind: 'document'},
  {extensions: ['dotx'], mediaTypes: ['application/vnd.openxmlformats-officedocument.wordprocessingml.template'], container: 'application/zip', kind: 'document'},
  {extensions: ['odt'], mediaTypes: ['application/vnd.oasis.opendocument.text'], container: 'application/zip', kind: 'document'},
  {extensions: ['fodt'], mediaTypes: ['application/vnd.oasis.opendocument.text-flat-xml'], kind: 'document'},
  {extensions: ['rtf'], mediaTypes: ['application/rtf'], kind: 'document'},
  {extensions: ['pages'], mediaTypes: ['application/vnd.apple.pages'], kind: 'document'},
  {extensions: ['xls'], mediaTypes: ['application/vnd.ms-excel'], kind: 'spreadsheet'},
  {extensions: ['xlsx'], mediaTypes: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'], container: 'application/zip', kind: 'spreadsheet'},
  {extensions: ['xlsm'], mediaTypes: ['application/vnd.ms-excel.sheet.macroenabled.12'], container: 'application/zip', kind: 'spreadsheet'},
  {extensions: ['xlsb'], mediaTypes: ['application/vnd.ms-excel.sheet.binary.macroenabled.12'], kind: 'spreadsheet'},
  {extensions: ['xltx'], mediaTypes: ['application/vnd.openxmlformats-officedocument.spreadsheetml.template'], container: 'application/zip', kind: 'spreadsheet'},
  {extensions: ['xltm'], mediaTypes: ['application/vnd.ms-excel.template.macroenabled.12'], container: 'application/zip', kind: 'spreadsheet'},
  {extensions: ['ods'], mediaTypes: ['application/vnd.oasis.opendocument.spreadsheet'], container: 'application/zip', kind: 'spreadsheet'},
  {extensions: ['numbers'], mediaTypes: ['application/vnd.apple.numbers'], kind: 'spreadsheet'},
  {extensions: ['csv'], mediaTypes: ['text/csv'], kind: 'spreadsheet', text: true},
  {extensions: ['tsv'], mediaTypes: ['text/tab-separated-values'], kind: 'spreadsheet', text: true},
  {extensions: ['ppt'], mediaTypes: ['application/vnd.ms-powerpoint'], kind: 'presentation'},
  {extensions: ['pptx'], mediaTypes: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'], container: 'application/zip', kind: 'presentation'},
  {extensions: ['pptm'], mediaTypes: ['application/vnd.ms-powerpoint.presentation.macroenabled.12'], container: 'application/zip', kind: 'presentation'},
  {extensions: ['ppsx'], mediaTypes: ['application/vnd.openxmlformats-officedocument.presentationml.slideshow'], container: 'application/zip', kind: 'presentation'},
  {extensions: ['odp'], mediaTypes: ['application/vnd.oasis.opendocument.presentation'], container: 'application/zip', kind: 'presentation'},
  {extensions: ['key'], mediaTypes: ['application/vnd.apple.keynote'], kind: 'presentation'},
  {extensions: ['zip'], mediaTypes: ['application/zip', 'application/x-zip-compressed'], kind: 'archive', preview: 'archive'},
  {extensions: ['gz', 'tgz'], mediaTypes: ['application/gzip', 'application/x-gzip'], kind: 'archive', preview: 'archive'},
  {extensions: ['tar'], mediaTypes: ['application/x-tar'], kind: 'archive', preview: 'archive'},
  {extensions: ['7z'], mediaTypes: ['application/x-7z-compressed'], kind: 'archive', preview: 'archive'},
  {extensions: ['rar'], mediaTypes: ['application/vnd.rar'], kind: 'archive', preview: 'archive'},
  {extensions: ['bz2', 'tbz2', 'tbz'], mediaTypes: ['application/x-bzip2'], kind: 'archive', preview: 'archive'},
  {extensions: ['xz', 'txz'], mediaTypes: ['application/x-xz'], kind: 'archive', preview: 'archive'},
  {extensions: ['zst', 'tzst'], mediaTypes: ['application/zstd'], kind: 'archive', preview: 'archive'},
  {extensions: ['glb'], mediaTypes: ['model/gltf-binary'], kind: 'model', preview: 'model'},
  {extensions: ['blend'], mediaTypes: ['application/x-blender'], kind: 'model'},
  {extensions: ['gltf'], mediaTypes: ['model/gltf+json'], kind: 'model', preview: 'model'},
  {extensions: ['obj'], mediaTypes: ['model/obj'], kind: 'model', preview: 'model'},
  {extensions: ['stl'], mediaTypes: ['model/stl', 'application/sla', 'model/x.stl-ascii', 'model/x.stl-binary'], kind: 'model', preview: 'model'},
  {extensions: ['step', 'stp'], mediaTypes: ['model/step', 'application/step'], kind: 'model', preview: 'model'},
  {extensions: ['iges', 'igs'], mediaTypes: ['model/iges', 'application/iges'], kind: 'model', preview: 'model'},
  {extensions: ['ply'], mediaTypes: ['model/x-ply', 'application/x-ply', 'application/vnd.ply'], kind: 'model', preview: 'model'},
  {extensions: ['off'], mediaTypes: ['application/x-off', 'model/x-geomview-off', 'application/vnd.off'], kind: 'model', preview: 'model'},
  {extensions: ['wrl', 'vrml'], mediaTypes: ['model/vrml'], kind: 'model', preview: 'model'},
  {extensions: ['md', 'markdown'], mediaTypes: ['text/markdown'], kind: 'text', text: true, preview: 'markdown'},
  {extensions: ['mmd', 'mermaid'], mediaTypes: ['text/plain'], kind: 'code', text: true, preview: 'mermaid'},
  {extensions: ['plotly'], mediaTypes: ['application/vnd.plotly.v1+json'], kind: 'document', text: true, preview: 'plot'},
  {extensions: ['txt', 'log'], mediaTypes: ['text/plain'], kind: 'text', text: true},
  {extensions: ['json'], mediaTypes: ['application/json'], kind: 'code', text: true},
  {extensions: ['ipynb'], mediaTypes: ['application/x-ipynb+json', 'application/json'], kind: 'code'},
  {extensions: ['jsonl', 'ndjson'], mediaTypes: ['application/x-ndjson'], kind: 'code', text: true},
  {extensions: ['yaml', 'yml'], mediaTypes: ['application/yaml'], kind: 'code', text: true},
  {extensions: ['js', 'mjs', 'jsx'], mediaTypes: ['text/javascript'], kind: 'code', text: true},
  {extensions: ['html', 'htm'], mediaTypes: ['text/html'], kind: 'code', text: true},
  {extensions: ['css'], mediaTypes: ['text/css'], kind: 'code', text: true},
  {extensions: ['xml'], mediaTypes: ['application/xml'], kind: 'code', text: true},
  {extensions: ['ts', 'tsx', 'py', 'rb', 'rs', 'go', 'java', 'c', 'cpp', 'h', 'cs', 'sh', 'sql', 'toml', 'ini'], mediaTypes: ['text/plain'], kind: 'code', text: true},
]
const extensions = new Map(fileFormats.flatMap(format => format.extensions.map(extension => [extension, format] as const)))
export const fileName = (path: string) => path.split(/[\\/]/).at(-1) ?? path
export const fileExtension = (path: string) => fileName(path).match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase() ?? ''
export const fileFormat = (path: string): FileFormat | undefined => extensions.get(fileExtension(path))

export function mediaFormat(mediaType: string, filename = ''): FileFormat {
  const mime = new MediaType(mediaType), named = fileFormat(filename)
  // A filename may refine a coarse declaration only within its stated family.
  // Windows supplies x-compressed for TGZ, but that type is not a Gzip alias:
  // other archive names must retain their own decoder, and unnamed input has
  // no inferred codec. Specific MIME still wins over a conflicting filename.
  if (named && (named.mediaTypes.includes(mime.essence) || mime.essence === 'application/octet-stream'
    || mime.essence === 'text/plain' && named.text
    || mime.essence === 'application/x-compressed' && named.kind === 'archive')) return named
  const known = fileFormats.find(format => format.mediaTypes.includes(mime.essence) && !format.preview)
    ?? fileFormats.find(format => format.mediaTypes.includes(mime.essence))
  if (known) return known
  const kind = mime.type === 'image' || mime.type === 'audio' || mime.type === 'video' || mime.type === 'model' ? mime.type
    : /spreadsheet|excel|csv/.test(mime.essence) ? 'spreadsheet'
    : /presentation|powerpoint/.test(mime.essence) ? 'presentation'
    : /word|opendocument.text|rtf/.test(mime.essence) ? 'document'
    : /zip|compressed|x-tar/.test(mime.essence) ? 'archive'
    : /json|xml|javascript/.test(mime.essence) ? 'code'
    : mime.type === 'text' ? 'text' : 'file'
  return {extensions: [], mediaTypes: [mime.essence], kind, ...mime.textual && !['image', 'audio', 'video'].includes(kind) ? {text: true} : {}}
}
