import { useState } from 'react'
import type { Route } from '@shared/model'
import type { VariantLayer } from '../../components/MapLayers'
import { useToasts } from '../../components/Toasts'
import { Button, Callout, LineSwatch, Modal, StatusPill } from '../../components/ui'
import { formatKm, plural } from '../../lib/format'

// X1 · Экспорт вариантов (ФТ-11): выбор вариантов и форматов, каждый вариант —
// отдельный файл. Каркас: запись файлов по этому диалогу появится вместе с
// пакетным экспортом; одиночный экспорт уже работает из меню маршрута.

type ExportFormat = 'gpx' | 'kml' | 'kmz'

const FORMATS: { id: ExportFormat; title: string; hint: string }[] = [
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
  const [formats, setFormats] = useState<Set<ExportFormat>>(() => new Set<ExportFormat>(['gpx', 'kml']))
  const [folder, setFolder] = useState('')

  function toggle<T>(set: Set<T>, value: T, update: (next: Set<T>) => void): void {
    const next = new Set(set)
    if (next.has(value)) next.delete(value)
    else next.add(value)
    update(next)
  }

  const chosen = variants.filter(layer => selected.has(layer.stats.variant.id))
  const files = chosen.flatMap(layer =>
    FORMATS.filter(format => formats.has(format.id)).map(format => fileName(route, layer, format.id))
  )
  const drafts = chosen.filter(layer => layer.stats.variant.status !== 'approved')

  return (
    <Modal
      title="Экспорт"
      description="Каждый вариант — отдельный файл. Название маршрута, год и вариант записываются в свойства трека."
      onClose={onClose}
      width={584}
      footerNote="Одиночный файл уже можно сохранить: меню маршрута → «Экспорт…»"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Отмена
          </Button>
          <Button
            variant="primary"
            icon="download"
            disabled={files.length === 0}
            onClick={() => toasts.notImplemented('Экспорт нескольких вариантов')}
          >
            Экспортировать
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
                    type="checkbox"
                    checked={selected.has(layer.stats.variant.id)}
                    onChange={() => toggle(selected, layer.stats.variant.id, setSelected)}
                  />
                  <LineSwatch color={layer.color} />
                  <span className="variant-row__letter">{layer.stats.letter}</span>
                  <span className="check-list__name">{layer.stats.title}</span>
                  <StatusPill status={layer.stats.variant.status} />
                  <span className="mono check-list__value">{formatKm(layer.stats.lengthM)} км</span>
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
                <input type="checkbox" checked={formats.has(format.id)} onChange={() => toggle(formats, format.id, setFormats)} />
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
              value={folder}
              onChange={event => setFolder(event.target.value)}
            />
            <Button icon="folderOpen" onClick={() => toasts.notImplemented('Выбор папки')}>
              Обзор…
            </Button>
          </div>
        </label>

        {files.length > 0 && (
          <div className="file-preview">
            <div className="section-label">
              Будут созданы {files.length} {plural(files.length, 'файл', 'файла', 'файлов')}
            </div>
            {files.map(file => (
              <div key={file} className="mono">
                {file}
              </div>
            ))}
          </div>
        )}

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

/** «Майская прогулка 2027», вариант A «Северный» → «МП-2027_A_Северный.gpx». */
function fileName(route: Route, layer: VariantLayer, extension: ExportFormat): string {
  const abbreviation = route.name
    .split(/\s+/)
    .filter(word => /^\p{L}/u.test(word))
    .map(word => word[0].toUpperCase())
    .join('')
  const title = layer.stats.title.trim().replace(/\s+/g, '-')
  const name = `${abbreviation || 'Маршрут'}-${route.year}_${layer.stats.letter}_${title}.${extension}`
  return name.replace(/[/\\:*?"<>|]/g, '_')
}
