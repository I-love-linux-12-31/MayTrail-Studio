import { useState } from 'react'
import { exportFileName } from '@shared/exportNames'
import type { RouteExportFormat } from '@shared/ipc'
import type { Route } from '@shared/model'
import type { VariantLayer } from '../../components/MapLayers'
import { useToasts } from '../../components/Toasts'
import { Button, Callout, LineSwatch, Modal, StatusPill } from '../../components/ui'
import { describeError, formatRouteKm, plural } from '../../lib/format'

const FORMATS: { id: RouteExportFormat; title: string; hint: string }[] = [
  { id: 'gpx', title: 'GPX', hint: 'навигаторы, QGIS' },
  { id: 'kml', title: 'KML', hint: 'Google Earth, онлайн-карты' },
  { id: 'kmz', title: 'KMZ', hint: 'KML в архиве' }
]

interface ExportDialogProps {
  route: Route
  variants: VariantLayer[]
  /** Варианты, отмеченные при открытии; по умолчанию — утверждённый или все. */
  initialVariantIds?: number[]
  onClose: () => void
}

export function ExportDialog({ route, variants, initialVariantIds, onClose }: ExportDialogProps) {
  const toasts = useToasts()
  const approved = variants.filter(layer => layer.stats.variant.status === 'approved')
  const [selected, setSelected] = useState<Set<number>>(
    () =>
      new Set(
        initialVariantIds ??
          (approved.length > 0 ? approved : variants).map(layer => layer.stats.variant.id)
      )
  )
  const [formats, setFormats] = useState<Set<RouteExportFormat>>(() => new Set<RouteExportFormat>(['gpx', 'kml']))
  const [folder, setFolder] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function browse(): Promise<void> {
    try {
      const path = await window.maytrail.pickExportFolder()
      if (path !== null) {
        setFolder(path)
        setError('')
      }
    } catch (reason) {
      setError(describeError(reason))
    }
  }

  async function save(): Promise<void> {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const paths = await window.maytrail.exportVariants({
        routeId: route.id, variantIds: [...selected], formats: [...formats], folder
      })
      toasts.show({ kind: 'success', text: `Файлов сохранено: ${paths.length} · ${folder}` })
      onClose()
    } catch (reason) {
      setError(describeError(reason))
    } finally {
      setBusy(false)
    }
  }

  function toggle<T>(set: Set<T>, value: T, update: (next: Set<T>) => void): void {
    const next = new Set(set)
    if (next.has(value)) next.delete(value)
    else next.add(value)
    update(next)
    setError('')
  }

  const chosen = variants.filter(layer => selected.has(layer.stats.variant.id))
  const files = chosen.flatMap(layer =>
    FORMATS.filter(format => formats.has(format.id)).map(format => exportFileName(route, layer.stats.letter, layer.stats.title, format.id))
  )
  const drafts = chosen.filter(layer => layer.stats.variant.status === 'draft')

  return (
    <Modal
      title="Экспорт"
      description="Каждый вариант — отдельный файл. Название маршрута, год и вариант записываются в свойства трека."
      onClose={onClose}
      width={584}
      dismissible={!busy}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Отмена
          </Button>
          <Button
            variant="primary"
            icon="download"
            disabled={busy || files.length === 0 || !folder.trim()}
            onClick={() => void save()}
          >
            {busy ? 'Сохранение…' : 'Экспортировать'}
          </Button>
        </>
      }
    >
      <div className="form-stack">
        <div className="field">
          <span className="section-label">Варианты</span>
          {variants.length === 0 ? (
            <p className="muted">В маршруте нет вариантов.</p>
          ) : (
            <div className="check-list">
              {variants.map(layer => (
                <label key={layer.stats.variant.id} className="check-list__row">
                  <input
                    type="checkbox" disabled={busy}
                    checked={selected.has(layer.stats.variant.id)}
                    onChange={() => toggle(selected, layer.stats.variant.id, setSelected)}
                  />
                  <LineSwatch color={layer.color} />
                  <span className="variant-row__letter">{layer.stats.letter}</span>
                  <span className="check-list__name">{layer.stats.title}</span>
                  <StatusPill status={layer.stats.variant.status} />
                  <span className="mono check-list__value">{formatRouteKm(layer.stats.lengthM)} км</span>
                </label>
              ))}
            </div>
          )}
        </div>

        <div className="field">
          <span className="section-label">Форматы</span>
          <div className="format-cards">
            {FORMATS.map(format => (
              <label key={format.id} className={`format-card${formats.has(format.id) ? ' format-card--active' : ''}`}>
                <input type="checkbox" disabled={busy} checked={formats.has(format.id)} onChange={() => toggle(formats, format.id, setFormats)} />
                <span>
                  <span className="format-card__title mono">{format.title}</span>
                  <span className="format-card__hint">{format.hint}</span>
                </span>
              </label>
            ))}
          </div>
        </div>

        <label className="field">
          <span className="field__label">Папка</span>
          <div className="input-with-button">
            <input
              className="input"
              placeholder="Выберите папку для файлов"
              disabled={busy}
              value={folder}
              onChange={event => { setFolder(event.target.value); setError('') }}
            />
            <Button icon="folderOpen" disabled={busy} onClick={() => void browse()}>
              Обзор…
            </Button>
          </div>
        </label>

        {files.length > 0 && (
          <div className="file-preview">
            <div className="section-label">
              К сохранению: {files.length} {plural(files.length, 'файл', 'файла', 'файлов')}
            </div>
            {files.map(file => (
              <div key={file} className="mono">
                {file}
              </div>
            ))}
          </div>
        )}

        {error && <p role="alert" className="text-danger">{error}</p>}

        {drafts.length > 0 && (
          <Callout kind="warning">
            {drafts.length === 1 ? `Вариант ${drafts[0].stats.letter} — черновик` : 'Среди выбранных есть черновики'}. Для
            публикации участникам обычно выгружают утверждённый вариант.
          </Callout>
        )}
      </div>
    </Modal>
  )
}
