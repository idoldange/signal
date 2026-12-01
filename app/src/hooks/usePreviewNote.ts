import { noteOffMidiEvent, noteOnMidiEvent } from "@signal-app/core"
import { useCallback, useEffect } from "react"
import {
  playVocalPreview,
  stopVocalPreview,
  warmVocalPreview,
} from "../arona/vocalPreview"
import { usePianoRoll } from "../features/piano-roll/hooks/usePianoRoll"
import { usePlayer } from "./usePlayer"
import { useStores } from "./useStores"
import { useTrack } from "./useTrack"

const playingNoteRef = {
  current: null as {
    noteNumber: number
    timeout?: NodeJS.Timeout
  } | null,
}

const useStartNote = () => {
  const { synthGroup } = useStores()
  const { sendEvent } = usePlayer()

  return useCallback(
    (
      {
        channel,
        noteNumber,
        velocity,
      }: {
        noteNumber: number
        velocity: number
        channel: number
      },
      delayTime = 0,
    ) => {
      synthGroup.activate()
      sendEvent(noteOnMidiEvent(0, channel, noteNumber, velocity), delayTime)
    },
    [synthGroup, sendEvent],
  )
}

const useStopNote = () => {
  const { sendEvent } = usePlayer()

  return useCallback(
    (
      {
        channel,
        noteNumber,
      }: {
        noteNumber: number
        channel: number
      },
      delayTime = 0,
    ) => {
      sendEvent(noteOffMidiEvent(0, channel, noteNumber, 0), delayTime)
    },
    [sendEvent],
  )
}

export function usePreviewNote() {
  const startNote = useStartNote()
  const stopNote = useStopNote()
  const {
    selectedTrackId,
    addPreviewingNoteNumbers,
    removePreviewingNoteNumbers,
  } = usePianoRoll()
  const { channel, isVocalTrack } = useTrack(selectedTrackId)
  const { songStore } = useStores()

  // Arona vocal track: fetch the voice sample ahead of time so adding a note sounds immediately
  useEffect(() => {
    if (!isVocalTrack) {
      return
    }
    const track = songStore.song.getTrack(selectedTrackId)
    if (track !== undefined) {
      warmVocalPreview(songStore.song, track)
    }
  }, [isVocalTrack, songStore, selectedTrackId])

  const previewNoteOff = useCallback(() => {
    stopVocalPreview()
    if (channel === undefined || playingNoteRef.current === null) {
      return
    }

    const { noteNumber, timeout } = playingNoteRef.current

    // stop any scheduled timeout
    if (timeout !== undefined) {
      clearTimeout(timeout)
    }

    stopNote({ noteNumber, channel })
    removePreviewingNoteNumbers(noteNumber)
    playingNoteRef.current = null
  }, [channel, stopNote, removePreviewingNoteNumbers])

  const previewNoteOn = useCallback(
    (noteNumber: number = 64, duration?: number) => {
      if (channel === undefined) {
        return
      }

      // stop current note immediately if playing
      previewNoteOff()

      // start the new note
      // Arona vocal track: play the generated voice instead of the piano
      const vocalTrack = isVocalTrack
        ? songStore.song.getTrack(selectedTrackId)
        : undefined
      if (
        vocalTrack === undefined ||
        !playVocalPreview(songStore.song, vocalTrack, noteNumber)
      ) {
        startNote({ noteNumber, velocity: 100, channel })
      }
      addPreviewingNoteNumbers(noteNumber)

      // schedule stop if duration is specified
      if (duration !== undefined) {
        const timeout = setTimeout(() => {
          previewNoteOff()
        }, duration)
        playingNoteRef.current = {
          noteNumber,
          timeout,
        }
      } else {
        playingNoteRef.current = { noteNumber }
      }
    },
    [
      channel,
      startNote,
      addPreviewingNoteNumbers,
      previewNoteOff,
      isVocalTrack,
      songStore,
      selectedTrackId,
    ],
  )

  return { previewNoteOn, previewNoteOff }
}
