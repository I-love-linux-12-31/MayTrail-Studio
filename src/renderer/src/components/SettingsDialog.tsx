import { useEffect, useState } from 'react'
import type { TileCacheStats } from '@shared/ipc'
import type { Settings, TileLayer } from '@shared/model'
import { tileLayerDef } from '@shared/tileLayers'

// Временный диалог настроек (ФТ-12, ФТ-13, ФТ-15) для проверки функционала:
// экран настроек ещё не свёрстан и не согласован (ТЗ, раздел 6), поэтому здесь
// минимальный набор — то, что уже работает: лимит и очистка кэша подложек,
// авто-переключение недоступной подложки на OpenStreetMap (5.3 ТЗ).

const MAX_CACHE_LIMIT_MB = 1_000_000

interface SettingsDialogProps {
  /** settings — сохранённые настройки (после «Сохранить»), null — просто закрыли. */
  onClose: (settings: Settings | null) => void
}

export function SettingsDialog({ onClose }: SettingsDialogProps) {
  const [loaded, setLoaded] = useState<Settings | null>(null)
  const [limitText, setLimitText] = useState('')
  const [autoFallback, setAutoFallback] = useState(true)
  const [stats, setStats] = useState<TileCacheStats | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [settings, cacheStats] = await Promise.all([
          window.maytrail.getSettings(),
          window.maytrail.getTileCacheStats()
        ])
        if (cancelled) return
        setLoaded(settings)
        setLimitText(String(settings.tileCacheLimitMb))
        setAutoFallback(settings.autoFallbackOsm)
        setStats(cacheStats)
      } catch (reason) {
        if (!cancelled) setError(describeError(reason))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  async function clearCache(layer?: TileLayer): Promise<void> {
    // Полная очистка необратима — спрашиваем подтверждение; очистка слоя
    // восстановима повторной загрузкой, поэтому выполняется сразу.
    if (layer === undefined && !window.confirm('Удалить весь кэш подложек?')) return
    setError(null)
    setBusy(true)
    try {
      await window.maytrail.clearTileCache(layer)
      setStats(await window.maytrail.getTileCacheStats())
    } catch (reason) {
      setError(describeError(reason))
    } finally {
      setBusy(false)
    }
  }

  async function save(): Promise<void> {
    const limitMb = Number(limitText)
    if (!Number.isInteger(limitMb) || limitMb < 0 || limitMb > MAX_CACHE_LIMIT_MB) {
      setError(`Лимит кэша должен быть целым числом от 0 до ${MAX_CACHE_LIMIT_MB} МБ`)
      return
    }
    setError(null)
    setBusy(true)
    try {
      const updated = await window.maytrail.updateSettings({
        tileCacheLimitMb: limitMb,
        autoFallbackOsm: autoFallback
      })
      onClose(updated)
    } catch (reason) {
      setError(describeError(reason))
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop">
      <div className="modal" role="dialog" aria-label="Настройки">
        <div className="modal__header">Настройки</div>
        <div className="modal__body">
          {loaded === null ? (
            <p className="settings-hint">Загрузка…</p>
          ) : (
            <>
              <div className="import-row">
                <label htmlFor="settings-cache-limit">Лимит кэша подложек, МБ</label>
                <input
                  id="settings-cache-limit"
                  type="number"
                  min={0}
                  max={MAX_CACHE_LIMIT_MB}
                  value={limitText}
                  onChange={event => setLimitText(event.target.value)}
                />
              </div>
              <p className="settings-hint">
                0 — без ограничения. При превышении лимита первыми вытесняются самые давно
                использованные тайлы.
              </p>
              <label className="settings-check">
                <input
                  type="checkbox"
                  checked={autoFallback}
                  onChange={event => setAutoFallback(event.target.checked)}
                />
                Автоматически переключаться на OpenStreetMap, когда подложка недоступна
              </label>
              <div className="settings-cache">
                <div className="settings-cache__title">Кэш подложек</div>
                {stats === null ? (
                  <p className="settings-hint">Загрузка…</p>
                ) : stats.sources.length === 0 ? (
                  <p className="settings-hint">Кэш пуст.</p>
                ) : (
                  <table className="settings-stats">
                    <tbody>
                      {stats.sources.map(source => (
                        <tr key={source.layer}>
                          <td>{tileLayerDef(source.layer).title}</td>
                          <td>
                            {source.tiles} {plural(source.tiles, 'тайл', 'тайла', 'тайлов')}
                          </td>
                          <td>{formatBytes(source.bytes)}</td>
                          <td className="settings-stats__action">
                            <button
                              type="button"
                              className="btn"
                              disabled={busy}
                              onClick={() => void clearCache(source.layer)}
                            >
                              Очистить
                            </button>
                          </td>
                        </tr>
                      ))}
                      <tr className="settings-stats__total">
                        <td>Всего</td>
                        <td>
                          {stats.totalTiles}{' '}
                          {plural(stats.totalTiles, 'тайл', 'тайла', 'тайлов')}
                        </td>
                        <td>{formatBytes(stats.totalBytes)}</td>
                        <td className="settings-stats__action">
                          <button
                            type="button"
                            className="btn"
                            disabled={busy}
                            onClick={() => void clearCache()}
                          >
                            Очистить всё
                          </button>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                )}
              </div>
            </>
          )}
          {error !== null && <div className="import-error">{error}</div>}
        </div>
        <div className="modal__footer">
          <button type="button" className="btn" onClick={() => onClose(null)} disabled={busy}>
            Закрыть
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => void save()}
            disabled={busy || loaded === null}
          >
            Сохранить
          </button>
        </div>
      </div>
    </div>
  )
}

/** Размер в человекочитаемом виде: Б, КБ, МБ, ГБ. */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toLocaleString('ru-RU', { maximumFractionDigits: 1 })} КБ`
  const mb = kb / 1024
  if (mb < 1024) return `${mb.toLocaleString('ru-RU', { maximumFractionDigits: 1 })} МБ`
  return `${(mb / 1024).toLocaleString('ru-RU', { maximumFractionDigits: 2 })} ГБ`
}

function plural(n: number, one: string, few: string, many: string): string {
  const mod100 = Math.abs(n) % 100
  const mod10 = mod100 % 10
  if (mod100 >= 11 && mod100 <= 14) return many
  if (mod10 === 1) return one
  if (mod10 >= 2 && mod10 <= 4) return few
  return many
}

function describeError(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}
