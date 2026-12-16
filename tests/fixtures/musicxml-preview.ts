import {archive} from './package-archive.ts'

// An authored MusicXML 3.0 score and ZIP container independent of the product
// writer. Pre-3.1 MXL has no mimetype member. Unknown XML and companion files
// witness preservation across unrelated pitch/lyric changes.
export const musicxmlPreview = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.0 Partwise//EN" "https://www.musicxml.org/dtds/partwise.dtd">
<?score-editor preserve?>
<!--Retained score comment-->
<score-partwise version="3.0" xmlns:extra="urn:berry:fixture">
<work><work-title>Native score</work-title></work>
<identification><creator type="composer">Berry fixture</creator><miscellaneous><miscellaneous-field name="keep">Untouched metadata</miscellaneous-field></miscellaneous></identification>
<part-list><score-part id="P1"><part-name>Piano</part-name><score-instrument id="I1"><instrument-name>Piano</instrument-name></score-instrument></score-part></part-list>
<part id="P1">${Array.from({length: 40}, (_, index) => `<measure number="${index + 1}">${index === 0 ? '<attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>' : ''}
<note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type><lyric><text>${index === 32 ? 'Original lyric' : 'Keep'}</text></lyric></note>
</measure>`).join('\n')}</part>
<extra:state extra:flag="keep"><![CDATA[Opaque <metadata>]]></extra:state>
</score-partwise><!--After score-->`

export const musicxmlChanges = [
  {xpath: '/score-partwise/part[1]/measure[33]/note[1]/pitch/step/text()', expected: 'C', value: 'E'},
  {xpath: '/score-partwise/part[1]/measure[33]/note[1]/lyric/text/text()', expected: 'Original lyric', value: 'Updated lyric'},
] as const
export const mxlContainer = '<container><rootfiles><rootfile full-path="scores/main.musicxml" media-type="application/vnd.recordare.musicxml+xml"/><rootfile full-path="keep.bin"/></rootfiles></container>'
export const mxlPreview = () => Buffer.from(archive([
  {name: 'META-INF/container.xml', content: mxlContainer}, {name: 'scores/main.musicxml', content: musicxmlPreview},
  {name: 'keep.bin', content: Uint8Array.from([0, 255, 13, 10, 1, 2, 3])},
]))
