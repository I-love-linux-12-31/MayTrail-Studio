import { useEffect, useRef } from 'react'
import type { LineString } from '@shared/model'
import { fitToLines } from './MapLayers'
import { useMap } from './MapView'
import { IconButton } from './ui'

/** Кнопки масштаба справа внизу (макеты E1–E9, C1): +, −, показать маршрут целиком. */
export function MapZoomControls({ fitLines }: { fitLines: LineString[] }) {
  const { map } = useMap()
  return (
    <div className="map-zoom floating">
      <IconButton icon="plus" label="Приблизить" onClick={() => map?.zoomIn()} />
      <IconButton icon="minus" label="Отдалить" onClick={() => map?.zoomOut()} />
      <IconButton
        icon="maximize"
        label="Показать маршрут целиком"
        disabled={fitLines.length === 0}
        onClick={() => {
          if (map) fitToLines(map, fitLines)
        }}
      />
    </div>
  )
}

/** Один раз после загрузки подгоняет карту под линии маршрута. */
export function FitOnce({ lines }: { lines: LineString[] | null }) {
  const { map, isCurrent } = useMap()
  const doneRef = useRef(false)

  useEffect(() => {
    if (doneRef.current || !isCurrent(map) || lines === null) return
    doneRef.current = true
    fitToLines(map, lines, { animate: false })
  }, [map, lines, isCurrent])

  return null
}
