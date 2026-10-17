import {memo, useMemo, useState, type ReactNode} from 'react'
import {ScrollView, View} from 'react-native'
import {Text} from '../ui/text.tsx'
import {parseProse, proseLink, type ProseNode} from '../markdown.ts'
import {useStyle} from '../ui/style.tsx'
import {Button} from '../ui/button.tsx'
import {Diagram} from './diagram'
import {Code} from './code'
import {prosePreview} from '../rendering.ts'
import {openExternalLink} from './external-link'
import {useLinkDestination} from '../links.ts'

export const Prose = memo(function Prose({text, embedded = false}: {text: string; embedded?: boolean}) {
  const {color, scaled, font, measure} = useStyle(), tree = useMemo(() => parseProse(text), [text])
  const [linkError, setLinkError] = useState(''), [expanded, setExpanded] = useState(false)
  const preview = useMemo(() => prosePreview(tree), [tree]), destination = useLinkDestination()
  const style = {fontSize: measure.textSize, lineHeight: measure.textLine, color: color.ink, maxWidth: measure.textMeasure}
  const render = (items: readonly ProseNode[]): ReactNode => items.map((node, index) => {
    const children = render(node.children), key = index
    switch (node.type) {
      case 'text': return node.content
      case 'softbreak': case 'hardbreak': return '\n'
      case 'inline': return <Text key={key} selectable style={style}>{children}</Text>
      case 'paragraph': return <Text key={key} selectable style={[style, {marginVertical: scaled(node.hidden ? 0 : 5)}]}>{children}</Text>
      case 'heading': return <Text key={key} accessibilityRole="header" selectable style={[style, {fontSize: scaled(node.tag === 'h1' ? 24 : node.tag === 'h2' ? 20 : 17), fontWeight: font.weight.semibold, marginTop: scaled(16), marginBottom: scaled(8)}]}>{children}</Text>
      case 'strong': case 'em': case 's': return <Text key={key} style={{fontWeight: node.type === 'strong' ? font.weight.bold : font.weight.normal, fontStyle: node.type === 'em' ? 'italic' : 'normal', textDecorationLine: node.type === 's' ? 'line-through' : 'none'}}>{children}</Text>
      case 'code_inline': return <Text key={key} style={{fontFamily: font.mono, backgroundColor: color.fill}}>{node.content}</Text>
      case 'fence': case 'code_block': return node.type === 'fence' && node.info.trim().split(/\s/)[0]?.toLowerCase() === 'mermaid'
        ? <Diagram key={key} source={node.content} complete={!!node.closed} /> : <Code key={key} text={node.content} language={node.info.trim().split(/\s/)[0] ?? ''} embedded={embedded} />
      case 'bullet_list': case 'ordered_list': return <View key={key} style={{gap: scaled(6), marginVertical: scaled(6)}}>{node.children.map((item, at) => <View key={at} style={{flexDirection: 'row', gap: scaled(10), paddingLeft: scaled(6)}}>
        <Text style={style}>{node.type === 'bullet_list' ? '•' : `${Number(node.attrs.start ?? 1) + at}.`}</Text><View style={{flex: 1, minWidth: 0}}>{render(item.children)}</View>
      </View>)}</View>
      case 'blockquote': return <View key={key} style={{paddingLeft: scaled(12), borderLeftWidth: 3, borderColor: color.border, marginVertical: scaled(8)}}>{children}</View>
      case 'hr': return <View key={key} style={{borderTopWidth: 1, borderColor: color.border, marginVertical: scaled(12)}} />
      case 'link': case 'image': {const href = proseLink(node.attrs.href ?? node.attrs.src ?? ''), target = href ? destination(href) : undefined
        return <Text key={key} accessibilityRole={href ? 'link' : 'text'} style={{color: href ? color.accent : color.ink}}
        {...(href ? {onPress: () => {setLinkError(''); if (target) target.open(); else void Promise.resolve(openExternalLink(href)).catch(() => setLinkError('The link could not be opened. Copy its address and try again.'))}} : {})}>{node.type === 'image' ? node.content || 'Open image' : target && node.info === 'auto' ? target.title : children}</Text>}
      case 'table': return <ScrollView key={key} horizontal accessibilityLabel="Table" style={{marginVertical: scaled(10)}}><View>{children}</View></ScrollView>
      case 'thead': case 'tbody': return <View key={key}>{children}</View>
      case 'tr': return <View key={key} style={{flexDirection: 'row'}}>{children}</View>
      case 'th': case 'td': return <View key={key} style={{width: scaled(180), padding: scaled(10), borderWidth: 1, borderColor: color.border, backgroundColor: node.type === 'th' ? color.fill : undefined}}><Text selectable style={style}>{children}</Text></View>
      default: return <Text key={key} selectable style={style}>{node.children.length ? children : node.content}</Text>
    }
  })
  return <View style={{minWidth: 0}}>{!embedded && preview.folded && <Button label={expanded ? 'Collapse answer' : 'Show full answer'} onPress={() => setExpanded(value => !value)} />}{render(embedded || expanded ? tree : preview.nodes)}{!!linkError && <Text accessibilityRole="alert" style={{color: color.danger}}>{linkError}</Text>}</View>
})
