import {readFile} from 'node:fs/promises'
import {ImageResponse} from 'next/og'
import {source, publication} from '@/lib/source'

export const dynamic = 'force-static'
export const dynamicParams = false
export function generateStaticParams() { return source.generateParams() }

export async function GET(_request: Request, {params}: {params: Promise<{slug: string[]}>}) {
  const page = source.getPage((await params).slug)
  if (!page) return new Response(null, {status: 404})
  const {title, description} = page.data
  const icon = await readFile('public/berry.png', 'base64')
  return new ImageResponse(
    <div style={{display: 'flex', flexDirection: 'column', justifyContent: 'space-between', padding: 72,
      background: '#fafafa', color: '#18181b', width: '100%', height: '100%'}}>
      <div style={{display: 'flex', alignItems: 'center', fontSize: 36}}>
        <img src={'data:image/png;base64,' + icon} width={60} height={60} alt="" />
        <span style={{marginLeft: 14, fontWeight: 700}}>Berry Docs</span>
        <span style={{marginLeft: 'auto', color: '#52525b', fontSize: 28}}>{new URL(publication.documentationOrigin).hostname}</span>
      </div>
      <div style={{display: 'flex', flexDirection: 'column'}}>
        <div style={{fontWeight: 700, fontSize: title.length > 29 ? 64 : 80, lineHeight: 1.08}}>{title}</div>
        <div style={{marginTop: 28, fontSize: 36, color: '#52525b', lineHeight: 1.3}}>{description}</div>
      </div>
    </div>, {width: 1200, height: 630},
  )
}
