import { NextRequest } from 'next/server'
import OpenAI from 'openai'
import { error as logError } from '@/lib/logger'
import { splitTextIntoChunks } from '@/lib/tts-utils'
import { synthesizeChunk, synthesizeSpeech } from '@/lib/tts'
import { extractVideoId } from '@/lib/youtube'
import { saveAudio } from '@/lib/storage'

export { splitTextIntoChunks }

export const maxDuration = 120

const STREAM_CONCURRENCY = 3

function createStreamingResponse(chunks: string[], openai: OpenAI, videoId: string | null) {
  const encoder = new TextEncoder()

  const readable = new ReadableStream({
    async start(controller) {
      const send = (data: Record<string, unknown>) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`))
      }

      try {
        const pending = new Map<number, Promise<ArrayBuffer>>()
        const saved: ArrayBuffer[] = []

        const enqueue = (i: number) => {
          if (i >= chunks.length || pending.has(i)) return
          pending.set(i, synthesizeChunk(openai, chunks[i]))
        }

        for (let i = 0; i < Math.min(STREAM_CONCURRENCY, chunks.length); i++) enqueue(i)

        for (let i = 0; i < chunks.length; i++) {
          const buffer = await pending.get(i)!
          pending.delete(i)
          enqueue(i + STREAM_CONCURRENCY)
          saved.push(buffer)

          const base64 = Buffer.from(buffer).toString('base64')
          send({ type: 'audio', chunk: base64, index: i, total: chunks.length })
        }

        if (videoId) await saveAudio(videoId, saved)
        send({ type: 'done' })
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : 'TTS generation failed'
        send({ type: 'error', message })
      } finally {
        controller.close()
      }
    },
  })

  return new Response(readable, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    },
  })
}

export async function POST(req: NextRequest) {
  const { text, stream: useStream, videoId: rawVideoId } = await req.json()
  const videoId = typeof rawVideoId === 'string' ? extractVideoId(rawVideoId) : null

  if (!text || typeof text !== 'string') {
    return Response.json({ error: 'Text is required' }, { status: 400 })
  }

  const apiKey = process.env.OPENAI_API_KEY
  if (!apiKey) {
    return Response.json(
      { error: 'OPENAI_API_KEY is not configured on the server.' },
      { status: 500 },
    )
  }

  const openai = new OpenAI({ apiKey })
  const chunks = splitTextIntoChunks(text)

  if (useStream) {
    return createStreamingResponse(chunks, openai, videoId)
  }

  try {
    const audioBuffers = await synthesizeSpeech(openai, text)

    if (videoId) await saveAudio(videoId, audioBuffers)

    const totalLength = audioBuffers.reduce((sum, buf) => sum + buf.byteLength, 0)
    const combined = new Uint8Array(totalLength)
    let offset = 0
    for (const buf of audioBuffers) {
      combined.set(new Uint8Array(buf), offset)
      offset += buf.byteLength
    }

    return new Response(combined, {
      headers: {
        'Content-Type': 'audio/mpeg',
        'Content-Length': totalLength.toString(),
      },
    })
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : 'TTS generation failed'
    logError('TTS generation failed', {
      textLength: text.length,
      chunkCount: chunks.length,
      error: error instanceof Error ? error.message : String(error),
    })
    return Response.json({ error: message }, { status: 500 })
  }
}
