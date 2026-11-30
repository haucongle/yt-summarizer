import OpenAI from 'openai'
import { summarizeVideo } from '@/lib/summarize'
import { synthesizeSpeech } from '@/lib/tts'
import { getSavedAudio, getSavedSummary, isFullySaved, saveAudio, saveSummary } from '@/lib/storage'
import { warn } from '@/lib/logger'

const CONCURRENCY = 2
const RETRY_FAILED_AFTER_MS = 30 * 60 * 1000

export type SummaryStatus = 'saved' | 'processing' | 'queued' | 'failed' | 'none'

const waiting: string[] = []
const processing = new Map<string, Promise<void>>()
const failedAt = new Map<string, number>()

async function run(videoId: string): Promise<void> {
  try {
    // Resume from whatever is already saved (also covers manual runs while queued)
    let summary = await getSavedSummary(videoId)
    if (!summary) {
      summary = (await summarizeVideo(videoId)).summary
      await saveSummary(videoId, summary)
    }
    if (!(await getSavedAudio(videoId))) {
      const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
      await saveAudio(videoId, await synthesizeSpeech(openai, summary))
    }
  } catch (error) {
    failedAt.set(videoId, Date.now())
    warn('Background summary failed', {
      videoId,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

function pump(): void {
  while (processing.size < CONCURRENCY && waiting.length > 0) {
    const id = waiting.shift()!
    const task = run(id).finally(() => {
      processing.delete(id)
      pump()
    })
    processing.set(id, task)
  }
}

function recentlyFailed(videoId: string): boolean {
  const at = failedAt.get(videoId)
  return at !== undefined && Date.now() - at < RETRY_FAILED_AFTER_MS
}

/** Resolves when a background summary for this video finishes; undefined if none is running. */
export function waitForProcessing(videoId: string): Promise<void> | undefined {
  return processing.get(videoId)
}

/** Queue every video that has no saved summary yet and is not already queued or running. */
export async function queueSummaries(videoIds: string[]): Promise<void> {
  for (const id of new Set(videoIds)) {
    if (processing.has(id) || waiting.includes(id) || recentlyFailed(id)) continue
    if (await isFullySaved(id)) continue
    waiting.push(id)
  }
  pump()
}

export async function getStatuses(videoIds: string[]): Promise<Record<string, SummaryStatus>> {
  const entries = await Promise.all(
    videoIds.map(async (id): Promise<[string, SummaryStatus]> => {
      if (processing.has(id)) return [id, 'processing']
      if (waiting.includes(id)) return [id, 'queued']
      if (await isFullySaved(id)) return [id, 'saved']
      return [id, recentlyFailed(id) ? 'failed' : 'none']
    }),
  )
  return Object.fromEntries(entries)
}
