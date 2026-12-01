import styled from "@emotion/styled"
import {
  type FC,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import { Layout } from "../Constants"
import { useTrackScroll } from "../features/arrange/hooks/useTrackScroll"
import { useSong } from "../hooks/useSong"
import { useStores } from "../hooks/useStores"
import { useTickScroll } from "../hooks/useTickScroll"
import { type AudioClip, type BackingTrack, clipEnd } from "./backingTrack"
import { getSongTempos } from "./songToUstx"
import { secToTick, tickToSec } from "./time"

const HANDLE_PX = 8
const PEAK_BUCKETS = 16000

const peakCache = new WeakMap<AudioBuffer, Float32Array>()

const peaksOf = (buffer: AudioBuffer): Float32Array => {
  let peaks = peakCache.get(buffer)
  if (peaks === undefined) {
    peaks = new Float32Array(PEAK_BUCKETS)
    const data = buffer.getChannelData(0)
    const step = Math.max(1, Math.floor(data.length / PEAK_BUCKETS))
    for (let b = 0; b < PEAK_BUCKETS; b++) {
      let max = 0
      const from = b * step
      const to = Math.min(data.length, from + step)
      for (let i = from; i < to; i++) {
        const v = Math.abs(data[i] ?? 0)
        if (v > max) {
          max = v
        }
      }
      peaks[b] = max
    }
    peakCache.set(buffer, peaks)
  }
  return peaks
}

const BAR_PX = 3
const GAP_PX = 2

const globalPeakCache = new WeakMap<AudioBuffer, number>()

// Spotify-style waveform: vertical rounded bars, mirrored around the centre line.
const Wave: FC<{
  buffer: AudioBuffer
  clip: AudioClip
  width: number
  height: number
}> = ({ buffer, clip, width, height }) => {
  const ref = useRef<HTMLCanvasElement>(null)
  const dpr = window.devicePixelRatio || 1
  const cssW = Math.max(1, Math.min(6000, Math.round(width)))
  const cssH = Math.max(1, Math.round(height))
  useEffect(() => {
    const canvas = ref.current
    const ctx = canvas?.getContext("2d")
    if (canvas == null || ctx == null) {
      return
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, cssW, cssH)
    ctx.fillStyle = "rgba(235,242,255,0.9)"
    const peaks = peaksOf(buffer)
    let top = globalPeakCache.get(buffer)
    if (top === undefined) {
      top = Math.max(1e-6, ...peaks)
      globalPeakCache.set(buffer, top)
    }
    const total = buffer.duration
    const count = Math.max(1, Math.floor(cssW / (BAR_PX + GAP_PX)))
    const mid = cssH / 2
    for (let n = 0; n < count; n++) {
      const t0 = clip.offset + (n / count) * clip.duration
      const t1 = clip.offset + ((n + 1) / count) * clip.duration
      const a = Math.floor((t0 / total) * PEAK_BUCKETS)
      const b = Math.max(a + 1, Math.ceil((t1 / total) * PEAK_BUCKETS))
      let sum = 0
      let seen = 0
      for (let i = a; i < b && i < PEAK_BUCKETS; i++) {
        sum += peaks[i] ?? 0
        seen++
      }
      const level = seen === 0 ? 0 : sum / seen / top
      const barH = Math.max(3, level ** 0.7 * cssH * 0.8)
      const x = n * (BAR_PX + GAP_PX)
      ctx.beginPath()
      ctx.roundRect(x, mid - barH / 2, BAR_PX, barH, BAR_PX / 2)
      ctx.fill()
    }
  }, [buffer, clip.offset, clip.duration, cssW, cssH, dpr])
  return (
    <canvas
      ref={ref}
      width={Math.round(cssW * dpr)}
      height={Math.round(cssH * dpr)}
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        width: cssW,
        height: cssH,
        pointerEvents: "none",
      }}
    />
  )
}

const Layer = styled.div`
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  overflow: hidden;
  pointer-events: none;
`

const Row = styled.div`
  position: absolute;
  left: 0;
  right: 0;
  box-sizing: border-box;
  border-bottom: 1px solid var(--color-divider);
  background: rgba(120, 160, 255, 0.06);
`

const ClipBox = styled.div`
  position: absolute;
  box-sizing: border-box;
  border-radius: 4px;
  overflow: hidden;
  pointer-events: auto;
  cursor: grab;
  background: rgba(70, 130, 220, 0.55);
  border: 1px solid rgba(160, 200, 255, 0.9);
  user-select: none;
  touch-action: none;

  &[data-selected="true"] {
    border: 2px solid #ffd54a;
  }
  &[data-muted="true"] {
    opacity: 0.4;
  }
`

const Label = styled.div`
  position: absolute;
  left: 6px;
  top: 2px;
  right: 6px;
  font-size: 0.7rem;
  color: #fff;
  text-shadow: 0 0 3px #000;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
`

const Handle = styled.div`
  position: absolute;
  top: 0;
  bottom: 0;
  width: ${HANDLE_PX}px;
  cursor: ew-resize;
  background: rgba(255, 255, 255, 0.18);

  &:hover {
    background: rgba(255, 255, 255, 0.45);
  }
`

type Selected = { trackId: number; clipId: number } | null

export const AudioClipLayer: FC<{ firstRow: number }> = ({ firstRow }) => {
  const { backingTracks, player } = useStores()
  const tracks = useSyncExternalStore(
    backingTracks.subscribe,
    backingTracks.getSnapshot,
  )
  const { getSong } = useSong()
  const { transform, scrollLeft } = useTickScroll()
  const { trackHeight, scrollTop } = useTrackScroll()
  const [selected, setSelected] = useState<Selected>(null)
  const layerRef = useRef<HTMLDivElement>(null)

  const convert = useCallback(() => {
    const song = getSong()
    const tempos = getSongTempos(song)
    const ppq = song.timebase
    return {
      secToX: (sec: number) =>
        transform.getX(secToTick(sec, ppq, tempos)) - scrollLeft,
      xToSec: (x: number) =>
        tickToSec(transform.getTick(x + scrollLeft), ppq, tempos),
      playheadSec: () => tickToSec(player.position, ppq, tempos),
    }
  }, [getSong, transform, scrollLeft, player])

  const localX = (clientX: number) =>
    clientX - (layerRef.current?.getBoundingClientRect().left ?? 0)

  const startDrag = (
    e: ReactPointerEvent,
    track: BackingTrack,
    clip: AudioClip,
    mode: "move" | "start" | "end",
  ) => {
    if (e.button !== 0) {
      return
    }
    e.preventDefault()
    e.stopPropagation()
    setSelected({ trackId: track.id, clipId: clip.id })
    const { xToSec } = convert()
    const grab = xToSec(localX(e.clientX))
    const start0 = clip.start
    const end0 = clipEnd(clip)
    const onMove = (ev: PointerEvent) => {
      const delta = xToSec(localX(ev.clientX)) - grab
      if (mode === "move") {
        backingTracks.moveClip(track.id, clip.id, start0 + delta)
      } else if (mode === "start") {
        backingTracks.trimClip(track.id, clip.id, "start", start0 + delta)
      } else {
        backingTracks.trimClip(track.id, clip.id, "end", end0 + delta)
      }
    }
    const onUp = () => {
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
      window.removeEventListener("pointercancel", onUp)
      backingTracks.refreshPlayback()
    }
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onUp)
    window.addEventListener("pointercancel", onUp)
  }

  // S = cut the selected clip at the playhead, Delete = remove it; click elsewhere deselects.
  useEffect(() => {
    if (selected === null) {
      return
    }
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      if (
        el !== null &&
        (el.tagName === "INPUT" ||
          el.tagName === "TEXTAREA" ||
          el.isContentEditable)
      ) {
        return
      }
      if (e.ctrlKey || e.metaKey || e.altKey) {
        return
      }
      if (e.key === "s" || e.key === "S") {
        const id = backingTracks.splitClip(
          selected.trackId,
          selected.clipId,
          convert().playheadSec(),
        )
        if (id !== null) {
          setSelected({ trackId: selected.trackId, clipId: id })
        }
      } else if (e.key === "Delete" || e.key === "Backspace") {
        backingTracks.removeClip(selected.trackId, selected.clipId)
        setSelected(null)
      }
    }
    const onDown = (e: PointerEvent) => {
      if (!(e.target as HTMLElement | null)?.closest("[data-audio-clip]")) {
        setSelected(null)
      }
    }
    window.addEventListener("keydown", onKey)
    window.addEventListener("pointerdown", onDown)
    return () => {
      window.removeEventListener("keydown", onKey)
      window.removeEventListener("pointerdown", onDown)
    }
  }, [selected, backingTracks, convert])

  if (tracks.length === 0) {
    return null
  }
  const { secToX } = convert()

  return (
    <Layer ref={layerRef} style={{ top: Layout.rulerHeight }}>
      {tracks.map((track, i) => {
        const top = (firstRow + i) * trackHeight - scrollTop
        return (
          <Row key={track.id} style={{ top, height: trackHeight }}>
            {track.clips.map((clip) => {
              const left = secToX(clip.start)
              const width = secToX(clipEnd(clip)) - left
              const isSelected =
                selected?.trackId === track.id && selected.clipId === clip.id
              return (
                <ClipBox
                  key={clip.id}
                  data-audio-clip
                  data-selected={isSelected}
                  data-muted={track.muted}
                  title="Drag to move • drag an edge to trim/extend • S or double-click to cut • Delete to remove"
                  style={{
                    left,
                    width: Math.max(2, width),
                    top: 4,
                    height: trackHeight - 8,
                  }}
                  onPointerDown={(e) => startDrag(e, track, clip, "move")}
                  onDoubleClick={(e) => {
                    e.stopPropagation()
                    backingTracks.splitClip(
                      track.id,
                      clip.id,
                      convert().xToSec(localX(e.clientX)),
                    )
                  }}
                >
                  <Wave
                    buffer={track.buffer}
                    clip={clip}
                    width={width}
                    height={trackHeight - 8}
                  />
                  <Label>{track.name}</Label>
                  <Handle
                    style={{ left: 0 }}
                    onPointerDown={(e) => startDrag(e, track, clip, "start")}
                  />
                  <Handle
                    style={{ right: 0 }}
                    onPointerDown={(e) => startDrag(e, track, clip, "end")}
                  />
                </ClipBox>
              )
            })}
          </Row>
        )
      })}
    </Layer>
  )
}

// Left column of the Arrange view: one header per audio track, under the MIDI tracks.
export const AudioTrackHeaders: FC<{
  Header: FC<{ style?: React.CSSProperties; children?: React.ReactNode }>
  height: number
}> = ({ Header, height }) => {
  const { backingTracks } = useStores()
  const tracks = useSyncExternalStore(
    backingTracks.subscribe,
    backingTracks.getSnapshot,
  )
  return (
    <>
      {tracks.map((t) => (
        <Header key={t.id} style={{ height, justifyContent: "space-between" }}>
          <span
            style={{ overflow: "hidden", textOverflow: "ellipsis" }}
            title={t.name}
          >
            ♪ {t.name}
          </span>
          <button
            type="button"
            title={t.muted ? "Unmute" : "Mute"}
            onClick={(e) => {
              e.stopPropagation()
              backingTracks.setMuted(t.id, !t.muted)
            }}
            style={{ marginLeft: 4, opacity: t.muted ? 0.4 : 1 }}
          >
            M
          </button>
        </Header>
      ))}
    </>
  )
}
