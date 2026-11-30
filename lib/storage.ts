import { mkdir, readdir, readFile, writeFile } from 'fs/promises'
import { join } from 'path'
import { warn } from '@/lib/logger'

const MAX_FOLDER_NAME = 100
const FETCH_TIMEOUT_MS = 10_000

export function getOutputRoot(): string {
  return process.env.OUTPUT_DIR || join(process.cwd(), 'summaries')
}

export function sanitizeFolderName(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
    .slice(0, MAX_FOLDER_NAME)
    .trim()
  return cleaned
}

interface VideoMeta {
  title: string
  publishedAt: Date
}

const metaCache = new Map<string, VideoMeta>()

async function fetchTitle(videoId: string): Promise<string | null> {
  const res = await fetch(
    `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`,
    { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) },
  )
  if (!res.ok) return null
  return ((await res.json()) as { title?: string }).title ?? null
}

async function fetchPublishedAt(videoId: string): Promise<Date | null> {
  const res = await fetch(`https://www.youtube.com/watch?v=${videoId}`, {
    headers: { 'Accept-Language': 'vi' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  if (!res.ok) return null
  const match = (await res.text()).match(/itemprop="datePublished" content="([^"]+)"/)
  const date = match ? new Date(match[1]) : null
  return date && !Number.isNaN(date.getTime()) ? date : null
}

export async function getVideoMeta(videoId: string): Promise<VideoMeta> {
  const cached = metaCache.get(videoId)
  if (cached) return cached

  const [title, publishedAt] = await Promise.all([
    fetchTitle(videoId).catch(() => null),
    fetchPublishedAt(videoId).catch(() => null),
  ])
  if (!title || !publishedAt) {
    warn('Incomplete video metadata, using fallbacks', { videoId, hasTitle: !!title, hasDate: !!publishedAt })
  }
  const meta = { title: title ?? videoId, publishedAt: publishedAt ?? new Date() }
  // Only cache complete results so a transient failure can be retried
  if (title && publishedAt) metaCache.set(videoId, meta)
  return meta
}

// yyyyMMddHHmmss in local time
function timestampPrefix(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`
}

// Folder name: yyyyMMddHHmmss_<title>_<videoId>. The trailing video ID identifies a fetched video.
async function findVideoDir(videoId: string): Promise<string | null> {
  try {
    const root = getOutputRoot()
    const name = (await readdir(root)).find((d) => d.endsWith(`_${videoId}`))
    return name ? join(root, name) : null
  } catch {
    return null
  }
}

async function videoDirForWrite(videoId: string): Promise<string> {
  const existing = await findVideoDir(videoId)
  if (existing) return existing
  const { title, publishedAt } = await getVideoMeta(videoId)
  const name = sanitizeFolderName(title)
  return join(getOutputRoot(), `${timestampPrefix(publishedAt)}_${name ? `${name}_` : ''}${videoId}`)
}

async function readVideoFile(videoId: string, fileName: string): Promise<Buffer | null> {
  const dir = await findVideoDir(videoId)
  if (!dir) return null
  try {
    return await readFile(join(dir, fileName))
  } catch {
    return null
  }
}

export async function getSavedSummary(videoId: string): Promise<string | null> {
  const data = await readVideoFile(videoId, 'summary.md')
  const text = data?.toString('utf-8') ?? ''
  return text.trim() ? text : null
}

export async function isFullySaved(videoId: string): Promise<boolean> {
  const [summary, audio] = await Promise.all([getSavedSummary(videoId), getSavedAudio(videoId)])
  return summary !== null && audio !== null
}

export async function getSavedAudio(videoId: string): Promise<Buffer | null> {
  return readVideoFile(videoId, 'audio.mp3')
}

async function writeVideoFile(videoId: string, fileName: string, data: string | Buffer): Promise<void> {
  try {
    const dir = await videoDirForWrite(videoId)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, fileName), data)
  } catch (error) {
    warn(`Failed to save ${fileName}`, {
      videoId,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

export async function saveSummary(videoId: string, text: string): Promise<void> {
  if (text.trim()) await writeVideoFile(videoId, 'summary.md', text)
}

export async function saveAudio(videoId: string, buffers: ArrayBuffer[]): Promise<void> {
  if (buffers.length > 0) {
    await writeVideoFile(videoId, 'audio.mp3', Buffer.concat(buffers.map((b) => Buffer.from(b))))
  }
}
