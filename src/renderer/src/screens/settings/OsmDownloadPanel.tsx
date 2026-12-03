import { useEffect, useState } from 'react'
import type { District, OsmDownloadStatus } from '@shared/osm'
import { Button } from '../../components/ui'
import { TrailCacheRows } from './TrailCacheRows'
import { describeError } from '../../lib/format'
import { useOnline } from '../../lib/useOnline'

const fields = { minLat: 'Южная широта', minLng: 'Западная долгота', maxLat: 'Северная широта', maxLng: 'Восточная долгота' } as const
const keys = Object.keys(fields) as (keyof District)[]
function boundsText(d: District) {
  return `${d.minLat}°, ${d.minLng}° — ${d.maxLat}°, ${d.maxLng}°`
}

export function OsmDownloadPanel() {
  const online = useOnline()
  const [status, setStatus] = useState<OsmDownloadStatus | null>(null)
  const [form, setForm] = useState<string[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      try {
        const next = await window.maytrail.osmStatus()
        if (!cancelled) {
          setStatus(next)
          if (next.running) timer = setTimeout(refresh, 500)
        }
      } catch (e) { if (!cancelled) setError(describeError(e)) }
    }
    void refresh()
    return () => { cancelled = true; clearTimeout(timer) }
  }, [status?.running])

  async function download() {
    if (!status || busy || (!online && !status.running)) return
    setBusy(true)
    setError('')
    try {
      if (status.running) setStatus(await window.maytrail.stopOsm())
      else {
        const d = { ...status.district }
        if (form) keys.forEach((key, i) => { d[key] = form[i].trim() ? Number(form[i].replace(',', '.')) : NaN })
        setStatus(await window.maytrail.downloadOsm(d))
        setForm(null)
      }
    } catch (e) { setError(describeError(e)) }
    finally { setBusy(false) }
  }
  return <section className="settings-section" data-section="osm">
    <h2 className="settings-section__title">Данные OpenStreetMap</h2>
    <p className="settings-section__description">При открытии маршрута в этом районе дороги и тропы загружаются в фоне для привязки без интернета. © Участники OpenStreetMap.</p>
    {status && <div className="settings-section__rows">
      <div className="setting-row"><div><strong>Район загрузки</strong><div>{boundsText(status.district)}</div></div>
        <Button disabled={status.running || busy} onClick={() => setForm(form ? null : keys.map(key => String(status.district[key])))}>{form ? 'Отмена' : 'Изменить…'}</Button>
      </div>
      {form && <div className="setting-row">{keys.map((key, i) => <label className="field" key={key}>{fields[key]}
        <input className="input" value={form[i]} inputMode="decimal" onChange={e => setForm(form.map((v,j) => i === j ? e.target.value : v))} />
      </label>)}</div>}
      <div className="setting-row"><div><strong>Локальные данные</strong>
        <div>{status.updatedAt ? `Обновлены ${status.updatedAt} UTC` : 'Ещё не загружены'}</div>
        {status.loadedDistrict && <small>{boundsText(status.loadedDistrict)}</small>}
        {(status.running || status.completed > 0) && <div role="status">
          {status.requestingDistrict ? 'Запрашиваем весь район…' : `Загружено частей района: ${status.completed} из ${status.total}`}
        </div>}
        {!online && <div role="status">Нет интернета. Обновление OpenStreetMap доступно после подключения.</div>}
        {status.retrying && <div role="status">Серверы временно недоступны. Ожидаем повторного запроса.</div>}
      </div><Button disabled={busy || (!online && !status.running)} onClick={() => void download()}>{status.running ? 'Остановить' : status.completed && !form ? 'Продолжить загрузку' : 'Обновить сейчас'}</Button></div>
      <TrailCacheRows downloading={status.running} />
    </div>}
    {(error || status?.error) && <p role="alert" className="text-danger">{error || status?.error}</p>}
  </section>
}
