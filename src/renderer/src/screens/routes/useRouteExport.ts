import { useCallback } from 'react'
import { useToasts } from '../../components/Toasts'
import { describeError } from '../../lib/format'

/**
 * Экспорт маршрута одним файлом через диалог сохранения (ФТ-11, уже работает
 * в основном процессе): утверждённый вариант, иначе первый.
 */
export function useRouteExport(): (routeId: number) => Promise<void> {
  const toasts = useToasts()
  return useCallback(
    async (routeId: number) => {
      try {
        const result = await window.maytrail.exportRoute(routeId)
        if (result.path !== null) toasts.show({ kind: 'success', text: `Файл сохранён: ${result.path}` })
      } catch (reason) {
        toasts.show({ kind: 'error', text: describeError(reason) })
      }
    },
    [toasts]
  )
}
