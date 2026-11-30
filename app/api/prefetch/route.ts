import { NextRequest } from 'next/server'
import { getStatuses, queueSummaries } from '@/lib/prefetch'

const MAX_IDS = 50
const VIDEO_ID_PATTERN = /^[\w-]{11}$/

function sanitizeIds(input: unknown): string[] {
  if (!Array.isArray(input)) return []
  return input
    .filter((id): id is string => typeof id === 'string' && VIDEO_ID_PATTERN.test(id))
    .slice(0, MAX_IDS)
}

// Queue summaries for videos that are not saved yet (runs in the background), return statuses.
export async function POST(req: NextRequest) {
  if (!process.env.OPENAI_API_KEY) {
    return Response.json({ error: 'OPENAI_API_KEY is not configured on the server.' }, { status: 500 })
  }
  const { ids } = await req.json()
  const videoIds = sanitizeIds(ids)
  await queueSummaries(videoIds)
  return Response.json(await getStatuses(videoIds))
}

// Status only, no side effects: GET /api/prefetch?ids=a,b,c
export async function GET(req: NextRequest) {
  const videoIds = sanitizeIds(req.nextUrl.searchParams.get('ids')?.split(','))
  return Response.json(await getStatuses(videoIds))
}
