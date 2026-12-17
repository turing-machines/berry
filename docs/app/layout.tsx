import './global.css'
import Image from 'next/image'
import {RootProvider} from 'fumadocs-ui/provider/next'
import {DocsLayout} from 'fumadocs-ui/layouts/docs'
import {source} from '@/lib/source'
import type {ReactNode} from 'react'

export const metadata = {
  title: {default: 'Berry Runtime documentation', template: '%s · Berry Docs'},
  robots: 'max-image-preview:large',
  icons: {icon: '/berry.png'},
  description: 'Build and run agents on your computer or on your own servers. Berry Cloud (TBA).',
}

export default function Layout({children}: {children: ReactNode}) {
  return <html lang="en" suppressHydrationWarning><head>
    <link rel="stylesheet" href="/fonts/atkinson.css" />
  </head><body>
    <RootProvider>
      <DocsLayout tree={source.pageTree} nav={{title: <>
        <Image src="/berry.png" width={24} height={24} alt="" className="grayscale dark:invert" />
        Berry <span className="font-normal text-fd-muted-foreground">Docs</span>
      </>}}>
        {children}
      </DocsLayout>
    </RootProvider>
  </body></html>
}
