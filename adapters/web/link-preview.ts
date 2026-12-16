export type LinkPreview = Readonly<{
  url: string
  site: string
  title: string
  description: string
  expiresAt: number
  image?: string
  media?: Readonly<{mediaType: string; raw: string; filename: string}>
}>
