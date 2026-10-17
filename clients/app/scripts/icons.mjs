// Regenerates the app's icon font from Lucide's published font: exactly the
// glyphs src/ui/glyphs.ts names, with a line box of one em so an icon's size is
// its box on every platform. Subsetting uses fontTools (`pip install fonttools`).
//   node clients/app/scripts/icons.mjs <extracted lucide-static package>
import {spawnSync} from 'node:child_process'
import {copyFileSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {glyphs} from '../src/ui/glyphs.ts'

const source = process.argv[2]
if (!source) throw new Error('Name the extracted lucide-static package directory')
const lucide = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'))
if (lucide.name !== 'lucide-static') throw new Error(`${source} is not the lucide-static package`)
const codepoints = JSON.parse(readFileSync(join(source, 'font/codepoints.json'), 'utf8'))
const names = [...new Set(Object.values(glyphs))].sort()
const missing = names.filter(name => !Number.isInteger(codepoints[name]))
if (missing.length) throw new Error(`Lucide ${lucide.version} has no ${missing.join(', ')}`)
const app = fileURLToPath(new URL('..', import.meta.url))
// The published font sets its Windows ascent above the em; one em everywhere
// keeps the glyph centred in its box. Timestamps stay the source's, so the
// same Lucide release regenerates the same bytes.
// A TrueType rasterizer places an outline so that its left edge lies at the
// glyph's left side bearing. The published font records every outline as
// starting at 0 with a bearing of 0; saving measures the real outlines, so the
// bearing is set from the same measurement. Without it each glyph was drawn
// flush with the left of its box (a 14 px close cross 2.9 px left of centre).
const subset = `
import sys
from fontTools import subset
from fontTools.ttLib import TTFont
source, target, *codes = sys.argv[1:]
font = TTFont(source, recalcTimestamp=False)
options = subset.Options()
options.layout_features = []
options.hinting = False
subsetter = subset.Subsetter(options)
subsetter.populate(unicodes=[int(code) for code in codes])
subsetter.subset(font)
glyf, hmtx = font['glyf'], font['hmtx']
for name in font.getGlyphOrder():
    glyph = glyf[name]
    glyph.recalcBounds(glyf)
    hmtx[name] = hmtx[name][0], glyph.xMin if glyph.numberOfContours else 0
em = font['head'].unitsPerEm
font['hhea'].ascent, font['hhea'].descent, font['hhea'].lineGap = em, 0, 0
metrics = font['OS/2']
metrics.sTypoAscender, metrics.sTypoDescender, metrics.sTypoLineGap = em, 0, 0
metrics.usWinAscent, metrics.usWinDescent = em, 0
metrics.fsSelection |= 1 << 7
font.save(target)
`
// Python runs in the app's own folder: modules beside the downloaded package
// are never on its path.
const result = spawnSync('python3', ['-c', subset, join(source, 'font/lucide.ttf'), join(app, 'assets/icons/lucide.ttf'),
  ...names.map(name => String(codepoints[name]))], {stdio: 'inherit', cwd: app})
if (result.status !== 0) throw new Error('fontTools could not subset the Lucide font')
writeFileSync(join(app, 'src/ui/lucide.json'), JSON.stringify({version: lucide.version,
  glyphs: Object.fromEntries(names.map(name => [name, codepoints[name]]))}, null, 2) + '\n')
copyFileSync(join(source, 'LICENSE'), join(app, 'assets/icons/LICENSE'))
