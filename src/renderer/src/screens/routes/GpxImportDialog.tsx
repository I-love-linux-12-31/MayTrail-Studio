import { useState, type DragEvent } from 'react'
import type { GpxFileReport, GpxImportReport, GpxPickedFile } from '@shared/ipc'
import { Icon } from '../../components/Icon'
import { useToasts } from '../../components/Toasts'
import { Button, Callout, Modal } from '../../components/ui'
import { describeError, plural } from '../../lib/format'

// Импорт GPX в архив (ФТ-09, макеты R3 и R4): файлы и годы, затем отчёт
// импорта. Каждый трек и маршрут файла становится записью архива своего года.

const MIN_YEAR = 1900
const MAX_YEAR = 2100

interface ImportFile extends GpxPickedFile {
  checked: boolean
  yearText: string
  /** Откуда подставлен год: из имени файла или пользователь ввёл сам. */
  yearSource: 'name' | 'manual' | 'none'
}

interface GpxImportDialogProps {
  /** imported — в базу что-то загружено, список нужно перечитать. */
  onClose: (imported: boolean) => void
}

export function GpxImportDialog({ onClose }: GpxImportDialogProps) {
  const toasts = useToasts()
  const [files, setFiles] = useState<ImportFile[]>([])
  const [report, setReport] = useState<{ result: GpxImportReport; finishedAt: Date; years: Map<string, number> } | null>(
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
          const year = detectYear(file.name)
          return {
            ...file,
            checked: true,
            yearText: year === null ? '' : String(year),
            yearSource: year === null ? 'none' : 'name'
          }
        })
      return [...current, ...added]
    })
  }

  async function pickFiles(): Promise<void> {
    setError(null)
    try {
      const picked = await window.maytrail.pickGpxFiles()
      if (picked !== null) addFiles(picked)
    } catch (reason) {
      setError(describeError(reason))
    }
  }

  function onDrop(event: DragEvent): void {
    event.preventDefault()
    setDragOver(false)
    // Electron 22 добавляет к File путь на диске; папки и не-GPX пропускаем.
    const dropped = Array.from(event.dataTransfer.files)
      .map(file => ({ name: file.name, path: (file as File & { path?: string }).path ?? '' }))
      .filter(file => file.path !== '' && /\.gpx$/i.test(file.name))
    if (dropped.length === 0) {
      toasts.show({ kind: 'warning', text: 'Перетащите файлы .gpx — папки пока не поддерживаются' })
      return
    }
    addFiles(dropped)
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
    // Основной процесс принимает один год на вызов — импортируем группами по году.
    const byYear = new Map<number, string[]>()
    for (const file of selected) {
      const year = parseYear(file.yearText)!
      byYear.set(year, [...(byYear.get(year) ?? []), file.path])
    }
    const merged: GpxImportReport = { files: [], importedRoutes: 0, skippedRoutes: 0 }
    const years = new Map<string, number>()
    try {
      for (const [year, paths] of byYear) {
        const part = await window.maytrail.importGpxFiles(paths, year)
        merged.files.push(...part.files)
        merged.importedRoutes += part.importedRoutes
        merged.skippedRoutes += part.skippedRoutes
        for (const file of part.files) years.set(file.fileName, year)
      }
      setReport({ result: merged, finishedAt: new Date(), years })
    } catch (reason) {
      setError(describeError(reason))
      // Часть групп могла загрузиться до ошибки — покажем то, что есть.
      if (merged.files.length > 0) setReport({ result: merged, finishedAt: new Date(), years })
    } finally {
      setBusy(false)
    }
  }

  if (report !== null) {
    return (
      <ImportReport
        report={report.result}
        finishedAt={report.finishedAt}
        years={report.years}
        error={error}
        onClose={() => onClose(report.result.importedRoutes > 0)}
      />
    )
  }

  return (
    <Modal
      title="Импорт GPX"
      description="Треки и маршруты (trk, rte). Файл с несколькими маршрутами даст несколько записей архива."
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
          <div className="dropzone__hint">или выберите их на диске — можно несколько сразу</div>
        </div>
        <Button small icon="folderOpen" onClick={() => void pickFiles()} disabled={busy}>
          Выбрать…
        </Button>
      </div>

      {files.length > 0 && (
        <>
          <div className="import-list__head">
            <span className="section-label">
              {files.length} {plural(files.length, 'файл', 'файла', 'файлов')}
            </span>
            <span className="muted">Год по умолчанию — из имени файла</span>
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
                    {file.yearSource === 'name' ? 'из имени' : file.yearSource === 'manual' ? 'вручную' : 'нет года'}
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
                  <select className="select import-file__target" aria-label="Куда импортировать" disabled>
                    <option>В архив</option>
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
  report: GpxImportReport
  finishedAt: Date
  years: Map<string, number>
  error: string | null
  onClose: () => void
}

/** R4 · Отчёт импорта: что загружено, что пропущено и почему (5.2 ТЗ). */
function ImportReport({ report, finishedAt, years, error, onClose }: ImportReportProps) {
  const toasts = useToasts()
  const points = report.files
    .flatMap(file => file.routes)
    .filter(route => route.imported)
    .reduce((sum, route) => sum + route.pointCount, 0)
  const skipped = report.skippedRoutes + report.files.filter(file => file.error !== null).length
  const waypoints = report.files.reduce((sum, file) => sum + file.waypointCount, 0)
  const when = finishedAt.toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })

  return (
    <Modal
      title="Отчёт импорта"
      description={`${when} · ${report.files.length} ${plural(report.files.length, 'файл', 'файла', 'файлов')}`}
      onClose={onClose}
      width={624}
      footer={
        <>
          <Button variant="ghost" icon="download" onClick={() => toasts.notImplemented('Сохранить отчёт')}>
            Сохранить отчёт…
          </Button>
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
          <div className="stat-card__label">загружено в архив</div>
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
          <ReportRow key={`${file.fileName}-${index}`} file={file} year={years.get(file.fileName)} />
        ))}
      </div>

      {waypoints > 0 && (
        <Callout>
          Путевых точек (КП, старт, финиш) не импортировано: {waypoints}. В архиве хранятся только треки и маршруты.
        </Callout>
      )}
      {error !== null && <Callout kind="danger">Импорт прерван: {error}</Callout>}
    </Modal>
  )
}

function ReportRow({ file, year }: { file: GpxFileReport; year: number | undefined }) {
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
          ? `${imported.length} ${plural(imported.length, 'запись', 'записи', 'записей')}${year !== undefined ? ` · ${year}` : ''}`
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
