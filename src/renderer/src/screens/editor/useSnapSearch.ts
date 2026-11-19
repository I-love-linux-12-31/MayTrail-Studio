import { useCallback, useEffect, useRef, useState } from 'react'
import type { SnapCandidate, SnapProgress } from '@shared/osm'
import { describeError } from '../../lib/format'

type Search = { segmentId: number } & (
  | { phase: 'loading'; progress?: SnapProgress }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; choices: SnapCandidate[]; selected: number | null }
)

export function useSnapSearch(routeId: number) {
  const [snap, setSnap] = useState<Search | null>(null)
  const token = useRef<string | null>(null)
  const cancel = useCallback(() => {
    if (token.current) void window.maytrail.cancelSnap(token.current).catch(() => undefined)
    token.current = null
  }, [])
  useEffect(() => cancel, [cancel, routeId])
  const clearSnap = useCallback(() => {
    cancel()
    setSnap(null)
  }, [cancel])
  const searchSnap = useCallback(async (segmentId: number, mode: 'panel' | 'map' = 'panel') => {
    cancel()
    const request = crypto.randomUUID()
    token.current = request
    setSnap({ segmentId, phase: 'loading' })
    try {
      const choices = await window.maytrail.findSnap(segmentId, request, progress => {
        if (token.current === request) setSnap({ segmentId, phase: 'loading', progress })
      }, mode)
      if (token.current === request) setSnap({ segmentId, phase: 'ready', choices, selected: choices.length === 1 ? 0 : null })
    } catch (error) {
      if (token.current === request) setSnap({ segmentId, phase: 'error', message: describeError(error) })
    } finally {
      if (token.current === request) token.current = null
    }
  }, [cancel])
  function chooseSnap(index: number) {
    setSnap(current => current?.phase === 'ready' ? { ...current, selected: index } : current)
  }
  return { snap, clearSnap, searchSnap, chooseSnap }
}
