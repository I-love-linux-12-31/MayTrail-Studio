import { useState } from 'react'
import type { GpxImportReport, GpxPickedFile } from '@shared/ipc'

// Временный диалог импорта GPX (ФТ-09) для проверки функционала: экран
// «Список маршрутов» с импортом ещё не свёрстан и не согласован (ТЗ, раздел 6),
// поэтому здесь минимальный набор: год, выбор файлов, отчёт импорта.

const CURRENT_YEAR = new Date().getFullYear()
const MIN_YEAR = 1900
const MAX_YEAR = 2100

interface GpxImportDialogProps {
  /** report — результат импорта (для показа треков на карте), null — отмена. */
  onClose: (report: GpxImportReport | null) => void
}

export function GpxImportDialog({ onClose }: GpxImportDialogProps) {
  const [yearText, setYearText] = useState(String(CURRENT_YEAR))
  const [files, setFiles] = useState<GpxPickedFile[]>([])
  const [report, setReport] = useState<GpxImportReport | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function pickFiles(): Promise<void> {
    setError(null)
    try {
      const picked = await window.maytrail.pickGpxFiles()
      if (picked === null) return
      setFiles(picked)
      // Год подсказываем по имени первого файла (MP2024_10.gpx → 2024);
      // назначение года остаётся за пользователем (ФТ-09).
      const detected = detectYear(picked[0].name)
      if (detected !== null) setYearText(String(detected))
    } catch (reason) {
      setError(describeError(reason))
    }
  }

  async function runImport(): Promise<void> {
    const year = Number(yearText)
    if (!Number.isInteger(year) || year < MIN_YEAR || year > MAX_YEAR) {
      setError(`Год должен быть целым числом от ${MIN_YEAR} до ${MAX_YEAR}`)
      return
    }
    setBusy(true)
    setError(null)
    try {
      setReport(await window.maytrail.importGpxFiles(files.map(file => file.path), year))
    } catch (reason) {
      setError(describeError(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop">
      <div className="modal" role="dialog" aria-label="Импорт GPX">
        <div className="modal__header">Импорт GPX</div>
        <div className="modal__body">
          {report === null ? (
            <>
              <div className="import-row">
                <label htmlFor="import-year">Год архива</label>
                <input
                  id="import-year"
                  type="number"
                  min={MIN_YEAR}
                  max={MAX_YEAR}
                  value={yearText}
                  onChange={event => setYearText(event.target.value)}
                />
              </div>
              <p className="import-hint">
                Каждый трек и маршрут файла становится отдельной записью архива выбранного года.
              </p>
              <button type="button" className="btn" onClick={() => void pickFiles()} disabled={busy}>
                Выбрать файлы…
              </button>
              {files.length > 0 && (
                <ul className="import-files">
                  {files.map(file => (
                    <li key={file.path}>{file.name}</li>
                  ))}
                </ul>
              )}
            </>
          ) : (
            <ImportReportView report={report} />
          )}
          {error !== null && <div className="import-error">{error}</div>}
        </div>
        <div className="modal__footer">
          {report === null ? (
            <>
              <button type="button" className="btn" onClick={() => onClose(null)} disabled={busy}>
                Отмена
              </button>
              <button
                type="button"
                className="btn btn--primary"
                onClick={() => void runImport()}
                disabled={busy || files.length === 0}
              >
                {busy ? 'Импорт…' : `Импортировать (${files.length})`}
              </button>
            </>
          ) : (
            <button type="button" className="btn btn--primary" onClick={() => onClose(report)}>
              Готово
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function ImportReportView({ report }: { report: GpxImportReport }) {
  return (
    <div className="import-report">
      <p className="import-report__summary">
        Загружено маршрутов: {report.importedRoutes}; пропущено: {report.skippedRoutes}.
      </p>
      {report.files.map(file => (
        <div key={file.fileName} className="import-report__file">
          <div className="import-report__file-name">{file.fileName}</div>
          {file.error !== null && <div className="import-report__skip">{file.error}</div>}
          {file.routes.map((route, index) => (
            <div
              key={index}
              className={route.imported ? 'import-report__route' : 'import-report__route import-report__route--skipped'}
            >
              {route.imported ? '✓' : '✗'} {route.name} — {route.pointCount}{' '}
              {plural(route.pointCount, 'точка', 'точки', 'точек')}
              {route.imported && route.lengthM !== null && `, ${formatLength(route.lengthM)}`}
              {route.error !== null && ` — ${route.error}`}
            </div>
          ))}
          {file.waypointCount > 0 && (
            <div className="import-report__note">
              Путевых точек (КП) не импортировано: {file.waypointCount}.
            </div>
          )}
        </div>
      ))}
    </div>
  )
}

/** Подсказка года по имени файла: первый год 19xx/20xx, окружённый не-цифрами. */
function detectYear(fileName: string): number | null {
  const match = /(?:^|\D)(19\d{2}|20\d{2})(?:\D|$)/.exec(fileName)
  return match ? Number(match[1]) : null
}

function plural(n: number, one: string, few: string, many: string): string {
  const mod100 = Math.abs(n) % 100
  const mod10 = mod100 % 10
  if (mod100 >= 11 && mod100 <= 14) return many
  if (mod10 === 1) return one
  if (mod10 >= 2 && mod10 <= 4) return few
  return many
}

function formatLength(lengthM: number): string {
  const km = (lengthM / 1000).toLocaleString('ru-RU', { maximumFractionDigits: 1 })
  return `${km} км`
}

function describeError(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}
