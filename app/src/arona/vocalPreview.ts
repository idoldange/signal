import type { Song, Track } from "@signal-app/core"
import { isDiscordActivity } from "./activity"
import { activityFetch } from "./activityApi"
import {
  autoTransposeOf,
  DEFAULT_VOCAL_LYRIC,
  vocalGen,
  vocalTrackTranspose,
} from "./vocalTrack"

// Note preview for an Arona vocal track: instead of the piano, play the generated voice.
// The server keeps ONE sample (the default lyric at a fixed base pitch) on disk per voice
// setting (/api/vocal/preview), so after the first time it is only a file read; the sample
// is decoded once here and every pitch is made by changing its playback rate.

interface Sample {
  buffer: AudioBuffer
  baseTone: number
}

const samples = new Map<string, Promise<Sample | null>>()
let ctx: AudioContext | null = null
let current: { src: AudioBufferSourceNode; gain: GainNode } | null = null
let playToken = 0

const audioCtx = () => {
  ctx ??= new AudioContext()
  return ctx
}

const load = (song: Song, track: Track): Promise<Sample | null> => {
  const params = { ...vocalGen.resolved(song, track) }
  const key = JSON.stringify([DEFAULT_VOCAL_LYRIC, params])
  let promise = samples.get(key)
  if (promise === undefined) {
    promise = (async () => {
      try {
        const res = await activityFetch("/api/vocal/preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ lyric: DEFAULT_VOCAL_LYRIC, params }),
        })
        const buffer = await audioCtx().decodeAudioData(
          await res.arrayBuffer(),
        )
        return { buffer, baseTone: Number(res.headers.get("X-Base-Tone") ?? 60) }
      } catch {
        samples.delete(key) // try again next time
        return null
      }
    })()
    samples.set(key, promise)
  }
  return promise
}

// Fetch/decode the sample ahead of time so the first note plays immediately.
export const warmVocalPreview = (song: Song, track: Track) => {
  if (isDiscordActivity) {
    void load(song, track)
  }
}

export const stopVocalPreview = () => {
  playToken++
  if (current === null || ctx === null) {
    return
  }
  const { src, gain } = current
  current = null
  try {
    gain.gain.setTargetAtTime(0, ctx.currentTime, 0.02)
    src.stop(ctx.currentTime + 0.1)
  } catch {
    // already stopped
  }
}

// Returns true when the voice handles this preview (the caller must not play the piano).
export const playVocalPreview = (
  song: Song,
  track: Track,
  noteNumber: number,
): boolean => {
  if (!isDiscordActivity) {
    return false
  }
  stopVocalPreview()
  const token = playToken
  void load(song, track).then((sample) => {
    if (sample === null || token !== playToken) {
      return
    }
    const c = audioCtx()
    void c.resume()
    // what is heard is the note + the track's octave shift (manual = absolute, else the song's auto one)
    const shift = vocalTrackTranspose.get(track) ?? autoTransposeOf(song)
    const rate = Math.min(
      4,
      Math.max(0.25, 2 ** ((noteNumber + shift - sample.baseTone) / 12)),
    )
    const src = c.createBufferSource()
    src.buffer = sample.buffer
    src.playbackRate.value = rate
    const gain = c.createGain()
    gain.gain.value = 0.9
    src.connect(gain).connect(c.destination)
    src.onended = () => {
      if (current?.src === src) {
        current = null
      }
    }
    src.start()
    current = { src, gain }
  })
  return true
}
