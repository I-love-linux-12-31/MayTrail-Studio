import { useState, type DragEvent } from 'react'
import type { GpxDestination, GpxFileReport, GpxImportReport, GpxPickedFile } from '@shared/ipc'
import { Icon } from '../../components/Icon'
import { useToasts } from '../../components/Toasts'
import { Button, Callout, Modal } from '../../components/ui'
import { describeError, plural } from '../../lib/format'

const MIN_YEAR = 1900
const MAX_YEAR = 2100

interface ImportFile extends GpxPickedFile {
  destination: GpxDestination
  checked: boolean
  yearText: string
  /** Откуда подставлен год: из имени файла или пользователь ввёл сам. */
  yearSource: 'date' | 'name' | 'manual' | 'none'
}

interface GpxImportDialogProps {
  defaultDestination: GpxDestination
  onOpenEditor: (id: number) => void
  onCompare: (id: number) => void
  onClose: (imported: boolean) => void
}

export function GpxImportDialog({ defaultDestination, onClose, onCompare, onOpenEditor }: GpxImportDialogProps) {
  const [files, setFiles] = useState<ImportFile[]>([])
  const [report, setReport] = useState<{ result: GpxImportReport; finishedAt: Date } | null>(
    null
  )
  const [busy, setBusy] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function addFiles(picked: GpxPickedFile[]): void {
    setFiles(current => {
      const known = new Set(current.map(file => file.path))
      const added = picked
        .filter(file => !known.has(file.path))
        .map((file): ImportFile => {
          const year = file.trackYear ?? detectYear(file.name)
          return {
            ...file,
            checked: true,
            destination: defaultDestination,
            yearText: year === null ? '' : String(year),
            yearSource: file.trackYear !== null ? 'date' : year === null ? 'none' : 'name'
          }
        })
      return [...current, ...added]
    })
  }

  async function collect(pick: () => Promise<GpxPickedFile[] | null>): Promise<void> {
    if (busy) return
    setError(null)
    setBusy(true)
    try {
      const picked = await pick()
      if (picked?.length) addFiles(picked)
      else if (picked) setError('В выбранной папке нет файлов GPX')
    } catch (reason) {
      setError(describeError(reason))
    } finally {
      setBusy(false)
    }
  }

  function onDrop(event: DragEvent): void {
    event.preventDefault()
    setDragOver(false)
    const paths = Array.from(event.dataTransfer.files).map(file => (file as File & { path?: string }).path).filter((p): p is string => !!p)
    if (paths.length) void collect(() => window.maytrail.inspectGpxPaths(paths))
  }

  function updateFile(path: string, patch: Partial<ImportFile>): void {
    setFiles(current => current.map(file => (file.path === path ? { ...file, ...patch } : file)))
  }

  const selected = files.filter(file => file.checked)
  const missingYear = selected.filter(file => parseYear(file.yearText) === null)

  async function runImport(): Promise<void> {
    if (selected.length === 0 || missingYear.length > 0) return
    setBusy(true)
    setError(null)
    const groups = new Map<string, { year: number; destination: GpxDestination; paths: string[] }>()
    for (const file of selected) {
      const year = parseYear(file.yearText)!
      const key = `${year}-${file.destination}`
      const group = groups.get(key)
      if (group) group.paths.push(file.path)
      else groups.set(key, { year, destination: file.destination, paths: [file.path] })
    }
    const merged: GpxImportReport = { files: [], importedRoutes: 0, skippedRoutes: 0 }
    try {
      for (const { paths, year, destination } of groups.values()) {
        const part = await window.maytrail.importGpxFiles(paths, year, destination)
        merged.files.push(...part.files)
        merged.importedRoutes += part.importedRoutes
        merged.skippedRoutes += part.skippedRoutes
      }
      const [file] = merged.files
      if (merged.files.length === 1 && file.destination === 'work' && file.routes.length === 1 &&
          file.routes[0].routeId !== null && file.waypointCount === 0 && !file.error) {
        onOpenEditor(file.routes[0].routeId)
        return
      }
      setReport({ result: merged, finishedAt: new Date() })
    } catch (reason) {
      setError(describeError(reason))
      // Часть групп могла загрузиться до ошибки — покажем то, что есть.
      if (merged.files.length > 0) setReport({ result: merged, finishedAt: new Date() })
    } finally {
      setBusy(false)
    }
  }

  if (report !== null) {
    return (
      <ImportReport
        report={report.result}
        finishedAt={report.finishedAt}
        onCompare={onCompare}
        onOpenEditor={onOpenEditor}
        error={error}
        onClose={() => onClose(report.result.importedRoutes > 0)}
      />
    )
  }

  return (
    <Modal
      title="Импорт GPX"
      description="Каждый трек или маршрут GPX будет сохранён отдельно. Для каждого файла выберите «В архив» или «В работу»."
      onClose={() => onClose(false)}
      dismissible={!busy}
      width={624}
      footerNote={
        missingYear.length > 0 ? (
          <span className="text-warn">
            Укажите год для {missingYear.length} {plural(missingYear.length, 'файла', 'файлов', 'файлов')}
          </span>
        ) : undefined
      }
      footer={
        <>
          <Button variant="ghost" onClick={() => onClose(false)} disabled={busy}>
            Отмена
          </Button>
          <Button
            variant="primary"
            icon="upload"
            onClick={() => void runImport()}
            disabled={busy || selected.length === 0 || missingYear.length > 0}
          >
            {busy
              ? 'Импорт…'
              : `Импортировать ${selected.length} ${plural(selected.length, 'файл', 'файла', 'файлов')}`}
          </Button>
        </>
      }
    >
      <div
        className={`dropzone${dragOver ? ' dropzone--over' : ''}`}
        onDragOver={event => {
          event.preventDefault()
          setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
      >
        <Icon name="fileUp" size={18} className="muted" />
        <div className="dropzone__text">
          <div className="dropzone__title">Перетащите файлы .gpx сюда</div>
          <div className="dropzone__hint">или выберите их на диске — можно выбрать несколько файлов или папку с подпапками</div>
        </div>
        <Button small icon="folderOpen" onClick={() => void collect(() => window.maytrail.pickGpxFiles())} disabled={busy}>
          Файлы…
        </Button>
        <Button small icon="folderOpen" onClick={() => void collect(() => window.maytrail.pickGpxFiles(true))} disabled={busy}>
          Папка…
        </Button>
      </div>

      {files.length > 0 && (
        <>
          <div className="import-list__head">
            <span className="section-label">
              {files.length} {plural(files.length, 'файл', 'файла', 'файлов')}
            </span>
            <span className="muted">Год из даты трека, затем из имени файла</span>
          </div>
          <div className="import-list">
            {files.map(file => {
              const yearInvalid = file.checked && parseYear(file.yearText) === null
              return (
                <div key={file.path} className={`import-file${yearInvalid ? ' import-file--invalid' : ''}`}>
                  <input
                    type="checkbox"
                    checked={file.checked}
                    aria-label={`Импортировать ${file.name}`}
                    onChange={event => updateFile(file.path, { checked: event.target.checked })}
                  />
                  <Icon name="fileText" size={16} className="muted" />
                  <div className="import-file__name">
                    <div className="mono">{file.name}</div>
                    <div className="import-file__path" title={file.path}>
                      {file.path}
                    </div>
                  </div>
                  <span className={`import-file__source${file.yearSource === 'none' ? ' text-warn' : ''}`}>
                    {file.yearSource === 'date' ? 'из даты' : file.yearSource === 'name' ? 'из имени' : file.yearSource === 'manual' ? 'вручную' : 'нет года'}
                  </span>
                  <input
                    className={`input import-file__year${yearInvalid ? ' input--error' : ''}`}
                    inputMode="numeric"
                    placeholder="Год?"
                    value={file.yearText}
                    aria-label={`Год для ${file.name}`}
                    onChange={event =>
                      updateFile(file.path, {
                        yearText: event.target.value.replace(/\D/g, '').slice(0, 4),
                        yearSource: 'manual'
                      })
                    }
                  />
                  <select
                    className="select import-file__target"
                    aria-label={`Куда импортировать ${file.name}`}
                    value={file.destination}
                    disabled={busy || !file.checked}
                    onChange={event => updateFile(file.path, { destination: event.target.value as GpxDestination })}
                  >
                    <option value="archive">В архив</option>
                    <option value="work">В работу</option>
                  </select>
                </div>
              )
            })}
          </div>
        </>
      )}

      <p className="modal-note">
        <Icon name="info" size={14} />
        Исходные GPX не изменяются. Путевые точки (КП) не импортируются; выравнивание делается в «Сравнении с
        архивом».
      </p>
      {error !== null && <Callout kind="danger">{error}</Callout>}
    </Modal>
  )
}

interface ImportReportProps {
  onOpenEditor: (id: number) => void
  report: GpxImportReport
  finishedAt: Date
  onCompare: (id: number) => void
  error: string | null
  onClose: () => void
}

/** R4 · Отчёт импорта: что загружено, что пропущено и почему (5.2 ТЗ). */
function ImportReport({ report, finishedAt, onCompare, onOpenEditor, error, onClose }: ImportReportProps) {
  const toasts = useToasts()
  const points = report.files
    .flatMap(file => file.routes)
    .filter(route => route.imported)
    .reduce((sum, route) => sum + route.pointCount, 0)
  const skipped = report.skippedRoutes + report.files.filter(file => file.error !== null).length
  const waypoints = report.files.reduce((sum, file) => sum + file.waypointCount, 0)
  const imported = report.files.flatMap(file => file.routes
    .filter(route => route.imported && route.routeId !== null)
    .map(route => ({ ...route, destination: file.destination })))
  const first = imported.find(route => route.destination === 'work') ?? imported[0]
  const [trackId, setTrackId] = useState(first?.routeId ?? null)
  const selected = imported.find(route => route.routeId === trackId)
  const archiveOnly = report.files.every(file => file.destination === 'archive')
  async function saveReport(): Promise<void> {
    const lines = [`Отчёт импорта GPX · ${finishedAt.toLocaleString('ru-RU')}`, `Загружено: ${report.importedRoutes}, пропущено: ${skipped}, точек: ${points}`]
    for (const file of report.files) {
      lines.push('', `${file.fileName} · ${file.year} · ${destinationLabel(file.destination)}`)
      if (file.error) lines.push(file.error)
      for (const r of file.routes) lines.push(`${r.name} · ${r.imported ? 'загружен' : 'пропущен'} · точек: ${r.pointCount}${r.error ? ' · ' + r.error : ''}`)
      if (file.waypointCount) lines.push(`Пропущено путевых точек: ${file.waypointCount}`)
    }
    if (error) lines.push(error)
    try {
      if (await window.maytrail.saveGpxReport(lines.join('\n'))) toasts.show({ kind: 'success', text: 'Отчёт сохранён' })
    } catch (reason) { toasts.show({ kind: 'error', text: describeError(reason) }) }
  }
  const when = finishedAt.toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })

  return (
    <Modal
      title="Отчёт импорта"
      description={`${when} · ${report.files.length} ${plural(report.files.length, 'файл', 'файла', 'файлов')}`}
      onClose={onClose}
      width={624}
      footer={
        <>
          <Button variant="ghost" icon="download" onClick={() => void saveReport()}>
            Сохранить отчёт…
          </Button>
          {selected && trackId !== null && (selected.destination === 'work'
            ? <Button onClick={() => onOpenEditor(trackId)}>Открыть в редакторе</Button>
            : <Button onClick={() => onCompare(trackId)}>Открыть в сравнении</Button>)}
          <Button variant="primary" onClick={onClose}>
            Готово
          </Button>
        </>
      }
    >
      <div className="stat-cards">
        <div className="stat-card">
          <div className="stat-card__value">
            <Icon name="checkCircle" size={16} className="text-success" />
            {report.importedRoutes}
          </div>
          <div className="stat-card__label">{archiveOnly ? 'загружено в архив' : 'загружено маршрутов'}</div>
        </div>
        <div className="stat-card">
          <div className="stat-card__value">
            <Icon name="xCircle" size={16} className="text-danger" />
            {skipped}
          </div>
          <div className="stat-card__label">пропущено</div>
        </div>
        <div className="stat-card">
          <div className="stat-card__value">
            <Icon name="route" size={16} className="muted" />
            <span className="mono stat-card__number">{points.toLocaleString('ru-RU')}</span>
          </div>
          <div className="stat-card__label">точек без потерь</div>
        </div>
      </div>

      <div className="report-list">
        {report.files.map((file, index) => (
          <ReportRow key={`${file.fileName}-${index}`} file={file} />
        ))}
      </div>

      {imported.length > 1 && <label className="field">{archiveOnly ? 'Трек для сравнения' : 'Открыть маршрут'}
        <select className="select" value={trackId ?? ''} onChange={e => setTrackId(Number(e.target.value))}>
          {imported.map(r => <option key={r.routeId} value={r.routeId!}>{r.year} · {r.name}{!archiveOnly && ` · ${destinationLabel(r.destination)}`}</option>)}
        </select>
      </label>}
      {waypoints > 0 && (
        <Callout>
          Путевых точек (КП, старт, финиш) не импортировано: {waypoints}. Импортируются только треки и маршруты.
        </Callout>
      )}
      {error !== null && <Callout kind="danger">Импорт прерван: {error}</Callout>}
    </Modal>
  )
}

function destinationLabel(destination: GpxDestination): string {
  return destination === 'work' ? 'В работу' : 'В архив'
}

function ReportRow({ file }: { file: GpxFileReport }) {
  const imported = file.routes.filter(route => route.imported)
  const failedRoutes = file.routes.filter(route => !route.imported)
  const ok = file.error === null && imported.length > 0
  const reason = file.error ?? failedRoutes.map(route => `${route.name}: ${route.error ?? 'пропущен'}`).join('; ')

  return (
    <div className={`report-row${ok ? '' : ' report-row--failed'}`}>
      <Icon name={ok ? 'checkCircle' : 'xCircle'} size={16} className={ok ? 'text-success' : 'text-danger'} />
      <div className="report-row__body">
        <div className="mono">{file.fileName}</div>
        {imported.length > 0 && <div className="report-row__detail">{imported.map(route => route.name).join(', ')}</div>}
        {reason !== '' && <div className="report-row__detail report-row__detail--error">{reason}</div>}
      </div>
      <div className="report-row__meta">
        {ok
          ? `${imported.length} ${plural(imported.length, 'запись', 'записи', 'записей')} · ${file.year} · ${destinationLabel(file.destination)}`
          : 'пропущен'}
      </div>
    </div>
  )
}

/** Подсказка года по имени файла: первый год 19xx/20xx, окружённый не-цифрами. */
function detectYear(fileName: string): number | null {
  const match = /(?:^|\D)(19\d{2}|20\d{2})(?:\D|$)/.exec(fileName)
  return match ? Number(match[1]) : null
}

function parseYear(text: string): number | null {
  const year = Number(text)
  return text !== '' && Number.isInteger(year) && year >= MIN_YEAR && year <= MAX_YEAR ? year : null
}
