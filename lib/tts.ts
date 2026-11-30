import OpenAI from 'openai'
import { splitTextIntoChunks } from '@/lib/tts-utils'

export const TTS_MODEL = 'gpt-4o-mini-tts'
export const TTS_VOICE = 'shimmer'
export const TTS_INSTRUCTIONS =
  'Speak in natural, fluent Vietnamese with correct tones (dấu sắc, huyền, hỏi, ngã, nặng). Use a warm, clear, conversational delivery.'

export function synthesizeChunk(openai: OpenAI, input: string): Promise<ArrayBuffer> {
  return openai.audio.speech
    .create({
      model: TTS_MODEL,
      voice: TTS_VOICE,
      input,
      instructions: TTS_INSTRUCTIONS,
      response_format: 'mp3',
    })
    .then((r) => r.arrayBuffer())
}

/** Convert a (markdown) text into ordered mp3 buffers. */
export function synthesizeSpeech(openai: OpenAI, text: string): Promise<ArrayBuffer[]> {
  return Promise.all(splitTextIntoChunks(text).map((chunk) => synthesizeChunk(openai, chunk)))
}
