import {publication} from '@/lib/source'

export const dynamic = 'force-static'
export function GET() { return Response.json(publication) }
