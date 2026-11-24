import { useCallback, useEffect, useState } from 'react'
import type { TrailCacheScope, TrailCacheStats } from '@shared/offline'
import { useToasts } from '../../components/Toasts'
import { Button, Modal } from '../../components/ui'
import { describeError, formatBytes, plural } from '../../lib/format'

// Кэш троп для привязки (ФТ-06, ФТ-13): состав и очистка. Строки раздела
// «Данные OpenStreetMap» настроек.

const CONFIRM: Record<TrailCacheScope, { title: string; description: string; action: string }> = {
  outside: {
    title: 'Очистить дополнительно загруженные тропы?',
    description: 'Удалятся дороги и тропы, загруженные вне снимка района — при привязке и заблаговременной загрузке ' +
      'области. При следующей привязке там они загрузятся снова — понадобится интернет. Снимок района не изменится.',
    action: 'Очистить'
  },
  all: {
    title: 'Удалить все данные OpenStreetMap?',
    description: 'Удалятся снимок района, дополнительно загруженные тропы и незавершённая загрузка. Без интернета ' +
      'привязка к тропам станет недоступна, пока данные не загрузятся снова. Привязанные участки не изменятся.',
    action: 'Удалить'
  }
}

function ways(count: number): string {
  return `${count.toLocaleString('ru-RU')} ${plural(count, 'дорога', 'дороги', 'дорог')}`
}

function area(km2: number): string {
  return `${km2.toLocaleString('ru-RU', { maximumFractionDigits: km2 < 10 ? 1 : 0 })} км²`
}

export function TrailCacheRows({ downloading }: { downloading: boolean }) {
  const toasts = useToasts()
  const [stats, setStats] = useState<TrailCacheStats | null>(null)
  const [confirm, setConfirm] = useState<TrailCacheScope | null>(null)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(() => {
    window.maytrail.getTrailCacheStats().then(setStats)
      .catch((reason: unknown) => toasts.show({ kind: 'error', text: describeError(reason) }))
  }, [toasts])

  useEffect(refresh, [refresh, downloading])
  useEffect(() => window.maytrail.onOsmLinesChanged(refresh), [refresh])
  // Пока идёт загрузка района или области, очистка недоступна — ждём окончания.
  useEffect(() => {
    if (!stats?.busy) return
    const timer = setTimeout(refresh, 1500)
    return () => clearTimeout(timer)
  }, [stats, refresh])

  async function clear(scope: TrailCacheScope): Promise<void> {
    setBusy(true)
    try {
      setStats(await window.maytrail.clearTrailCache(scope))
      toasts.show({ kind: 'success', text: scope === 'all' ? 'Данные OpenStreetMap удалены' : 'Дополнительно загруженные тропы удалены' })
    } catch (reason) {
      toasts.show({ kind: 'error', text: describeError(reason) })
    } finally {
      setBusy(false)
      setConfirm(null)
    }
  }

  const locked = busy || stats === null || stats.busy
  const emptyOutside = stats !== null && stats.outside.ways === 0 && stats.outside.cells === 0
  const emptyAll = stats !== null && emptyOutside && stats.totalWays === 0 && stats.pendingParts === 0
  const dialog = confirm !== null ? CONFIRM[confirm] : null

  return <>
    <div className="setting-row">
      <div className="setting-row__text">
        <div className="setting-row__title">Кэш троп для привязки</div>
        <div className="setting-row__hint">
          {stats === null ? 'Подсчёт…' : <>
            В снимке района — {ways(stats.district.ways)} · загружено дополнительно — {ways(stats.outside.ways)}
            {stats.outside.areaKm2 > 0 && <> на {area(stats.outside.areaKm2)}</>}
            {' · '}{formatBytes(stats.bytes + stats.pendingBytes)}
            {stats.pendingParts > 0 && <> · незавершённая загрузка: {stats.pendingParts} {plural(stats.pendingParts, 'часть', 'части', 'частей')}</>}
          </>}
        </div>
      </div>
    </div>
    <div className="setting-row">
      <div className="setting-row__text">
        <div className="setting-row__title">Загруженные дополнительно</div>
        <div className="setting-row__hint">Вне снимка района: при привязке и заблаговременной загрузке области</div>
      </div>
      <div className="setting-row__control">
        <Button disabled={locked || emptyOutside} onClick={() => setConfirm('outside')}>Очистить</Button>
      </div>
    </div>
    <div className="setting-row">
      <div className="setting-row__text">
        <div className="setting-row__title">Все данные OpenStreetMap</div>
        <div className="setting-row__hint">
          {stats?.busy ? 'Недоступно, пока идёт загрузка района или области' : 'Снимок района, загруженное дополнительно и незавершённая загрузка'}
        </div>
      </div>
      <div className="setting-row__control">
        <Button variant="danger" icon="trash" disabled={locked || emptyAll} onClick={() => setConfirm('all')}>Удалить…</Button>
      </div>
    </div>
    {confirm !== null && dialog !== null && (
      <Modal title={dialog.title} description={dialog.description} onClose={() => setConfirm(null)} dismissible={!busy} width={440}
        footer={<>
          <Button variant="ghost" onClick={() => setConfirm(null)} disabled={busy}>Отмена</Button>
          <Button variant="danger" icon="trash" data-initial-focus onClick={() => void clear(confirm)} disabled={busy}>
            {busy ? 'Удаление…' : dialog.action}
          </Button>
        </>}>
        {stats !== null && <p className="muted">
          {confirm === 'all'
            ? <>Освободится около {formatBytes(stats.bytes + stats.pendingBytes)}: {ways(stats.totalWays)}.</>
            : <>Удалится {ways(stats.outside.ways)}{stats.outside.areaKm2 > 0 && <> на {area(stats.outside.areaKm2)}</>}.</>}
        </p>}
      </Modal>
    )}
  </>
}
