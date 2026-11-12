import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { validateNewPassword } from '@shared/auth'
import type { AppSettings, AppSettingsPatch, TileCacheStats } from '@shared/ipc'
import type { TileLayer } from '@shared/model'
import { Icon, type IconName } from '../../components/Icon'
import { useToasts } from '../../components/Toasts'
import { Button, Callout, IconButton, Modal, Toggle } from '../../components/ui'
import { PASSWORD_HINT, authErrorText } from '../../lib/auth'
import { describeError, formatBytes, formatSpeed } from '../../lib/format'
import { setDarkMapPreference, setThemePreference, useViewPreferences, type ThemePreference } from '../../lib/theme'
import { useWorkspace, type Screen, type SettingsSection } from '../workspace/WorkspaceContext'

// Настройки (ФТ-12–ФТ-15; макеты S1–S4). Работают: скорости, допуски, лимит и
// очистка кэша подложек, смена пароля, оформление. Данные OSM и резервная
// копия — каркас по макету.

const SECTIONS: { id: SettingsSection; title: string; icon: IconName }[] = [
  { id: 'speeds', title: 'Скорости движения', icon: 'gauge' },
  { id: 'snap', title: 'Привязка и выравнивание', icon: 'magnet' },
  { id: 'osm', title: 'Данные OpenStreetMap', icon: 'database' },
  { id: 'cache', title: 'Кэш подложек', icon: 'hardDrive' },
  { id: 'password', title: 'Пароль', icon: 'lock' },
  { id: 'backup', title: 'Резервная копия', icon: 'save' },
  { id: 'appearance', title: 'Оформление', icon: 'sun' },
  { id: 'about', title: 'О программе', icon: 'info' }
]

const DEFAULT_SPEEDS: AppSettingsPatch = { speedAsphalt: 5, speedGround: 4.5, speedTrail: 4, speedUnknown: 4 }

interface SettingsScreenProps {
  section: SettingsSection | null
  back: Screen
}

export function SettingsScreen({ section, back }: SettingsScreenProps) {
  const workspace = useWorkspace()
  const scrollRef = useRef<HTMLDivElement>(null)
  const [current, setCurrent] = useState<SettingsSection>(section ?? 'speeds')
  const settings = workspace.settings

  function sectionElement(id: SettingsSection): HTMLElement | null {
    return scrollRef.current?.querySelector<HTMLElement>(`[data-section="${id}"]`) ?? null
  }

  // Открытие на нужном разделе (например, «Изменить скорости» из статистики) —
  // один раз, когда разделы отрисованы.
  const scrolledRef = useRef(false)
  useEffect(() => {
    if (scrolledRef.current || section === null || settings === null) return
    scrolledRef.current = true
    sectionElement(section)?.scrollIntoView({ block: 'start' })
  }, [section, settings])

  function onScroll(): void {
    const container = scrollRef.current
    if (!container) return
    const top = container.getBoundingClientRect().top + 80
    let visible: SettingsSection = SECTIONS[0].id
    for (const item of SECTIONS) {
      const element = sectionElement(item.id)
      if (element && element.getBoundingClientRect().top <= top) visible = item.id
    }
    // Долистали до конца — подсвечиваем последний раздел.
    if (container.scrollTop + container.clientHeight >= container.scrollHeight - 4) visible = SECTIONS[SECTIONS.length - 1].id
    setCurrent(visible)
  }

  return (
    <div className="settings-screen">
      <nav className="settings-nav">
        <div className="settings-nav__head">
          <IconButton icon="chevronLeft" label="Назад" onClick={() => workspace.navigate(back)} />
          <h1 className="settings-nav__title">Настройки</h1>
        </div>
        {SECTIONS.map(item => (
          <button
            key={item.id}
            type="button"
            className={`settings-nav__item${current === item.id ? ' settings-nav__item--active' : ''}`}
            onClick={() => {
              setCurrent(item.id)
              sectionElement(item.id)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
            }}
          >
            <Icon name={item.icon} size={15} />
            {item.title}
          </button>
        ))}
        <div className="settings-nav__footer">MayTrail {workspace.appInfo?.version ?? ''} · Windows 7 SP1+</div>
      </nav>

      <div ref={scrollRef} className="settings-content" onScroll={onScroll}>
        <div className="settings-content__inner">
          {settings === null ? (
            <p className="muted">Загрузка настроек…</p>
          ) : (
            <>
              <SpeedsSection settings={settings} />
              <SnapSection settings={settings} />
              <OsmSection settings={settings} />
              <CacheSection settings={settings} />
              <PasswordSection />
              <BackupSection />
              <AppearanceSection />
              <AboutSection />
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function SettingsSectionBlock({ id, title, description, children }: { id: SettingsSection; title: string; description?: string; children: ReactNode }) {
  return (
    <section className="settings-section" data-section={id}>
      <h2 className="settings-section__title">{title}</h2>
      {description !== undefined && <p className="settings-section__description">{description}</p>}
      <div className="settings-section__rows">{children}</div>
    </section>
  )
}

function SettingRow({ title, hint, children }: { title: string; hint?: ReactNode; children?: ReactNode }) {
  return (
    <div className="setting-row">
      <div className="setting-row__text">
        <div className="setting-row__title">{title}</div>
        {hint !== undefined && <div className="setting-row__hint">{hint}</div>}
      </div>
      {children !== undefined && <div className="setting-row__control">{children}</div>}
    </div>
  )
}

type NumberField = 'speedAsphalt' | 'speedGround' | 'speedTrail' | 'speedUnknown' | 'snapToleranceM' | 'alignToleranceM'

/** Числовая настройка: сохраняется при уходе с поля или Enter, проверку делает основной процесс. */
function NumberSetting({ field, title, hint, unit, settings }: { field: NumberField; title: string; hint: string; unit: string; settings: AppSettings }) {
  const workspace = useWorkspace()
  const value = settings[field]
  const [text, setText] = useState(formatSpeed(value))
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setText(formatSpeed(value))
  }, [value])

  async function commit(): Promise<void> {
    const parsed = Number(text.replace(',', '.').trim())
    if (text.trim() === '' || !Number.isFinite(parsed)) {
      setError('Введите число')
      return
    }
    if (parsed === value) {
      setError(null)
      setText(formatSpeed(value))
      return
    }
    try {
      await workspace.saveSettings({ [field]: parsed })
      setError(null)
    } catch (reason) {
      setError(describeError(reason))
    }
  }

  return (
    <SettingRow title={title} hint={error !== null ? <span className="text-danger">{error}</span> : hint}>
      <span className="input-unit">
        <input
          className={`input setting-row__number${error !== null ? ' input--error' : ''}`}
          inputMode="decimal"
          value={text}
          aria-label={title}
          onChange={event => setText(event.target.value)}
          onBlur={() => void commit()}
          onKeyDown={event => {
            if (event.key === 'Enter') event.currentTarget.blur()
          }}
        />
        <span className="input-unit__unit">{unit}</span>
      </span>
    </SettingRow>
  )
}

function SpeedsSection({ settings }: { settings: AppSettings }) {
  const workspace = useWorkspace()
  const toasts = useToasts()
  return (
    <SettingsSectionBlock
      id="speeds"
      title="Скорости движения"
      description="Время до узлов = длина / скорость по каждому типу покрытия. Изменение сразу пересчитывает время во всех вариантах."
    >
      <NumberSetting field="speedAsphalt" title="Асфальт" hint="Дороги с твёрдым покрытием" unit="км/ч" settings={settings} />
      <NumberSetting field="speedGround" title="Грунт" hint="Грунтовые и лесные дороги" unit="км/ч" settings={settings} />
      <NumberSetting field="speedTrail" title="Тропа" hint="Пешеходные тропы" unit="км/ч" settings={settings} />
      <NumberSetting field="speedUnknown" title="Неизвестно" hint="Если в OSM нет данных о покрытии" unit="км/ч" settings={settings} />
      <div className="setting-row setting-row--action">
        <Button
          variant="ghost"
          icon="refresh"
          onClick={() =>
            workspace
              .saveSettings(DEFAULT_SPEEDS)
              .then(() => toasts.show({ kind: 'success', text: 'Скорости сброшены к значениям по умолчанию' }))
              .catch((reason: unknown) => toasts.show({ kind: 'error', text: describeError(reason) }))
          }
        >
          Сбросить к значениям по умолчанию
        </Button>
      </div>
    </SettingsSectionBlock>
  )
}

function SnapSection({ settings }: { settings: AppSettings }) {
  return (
    <SettingsSectionBlock id="snap" title="Привязка и выравнивание">
      <NumberSetting
        field="snapToleranceM"
        title="Допуск привязки к тропам"
        hint="Если тропа дальше — «Тропа рядом не найдена»"
        unit="м"
        settings={settings}
      />
      <NumberSetting
        field="alignToleranceM"
        title="Допуск сопоставления архива"
        hint="10–100 м; для старых треков низкой точности — больше"
        unit="м"
        settings={settings}
      />
      <SettingRow title="Предлагать перепривязку после сдвига узла" hint="Появится вместе с привязкой к тропам">
        <Toggle checked label="Предлагать перепривязку после сдвига узла" disabled onChange={() => undefined} />
      </SettingRow>
    </SettingsSectionBlock>
  )
}

function OsmSection({ settings }: { settings: AppSettings }) {
  const toasts = useToasts()
  const degrees = (value: number) => `${value.toLocaleString('ru-RU', { minimumFractionDigits: 2 })}°`
  return (
    <SettingsSectionBlock
      id="osm"
      title="Данные OpenStreetMap"
      description="Дороги, тропы и покрытие для привязки и расчётов. Хранятся на компьютере — работают без интернета."
    >
      <SettingRow
        title="Район"
        hint={`${degrees(settings.districtMinLat)}–${degrees(settings.districtMaxLat)} с. ш. · ${degrees(settings.districtMinLng)}–${degrees(settings.districtMaxLng)} в. д. — Екатеринбург и окрестности`}
      >
        <Button onClick={() => toasts.notImplemented('Изменить район')}>Изменить…</Button>
      </SettingRow>
      <SettingRow title="Последнее обновление" hint="Данные ещё не загружались: привязка и покрытие недоступны, рисование и длины работают">
        <Button icon="refresh" onClick={() => toasts.notImplemented('Загрузка данных OSM')}>
          Обновить сейчас
        </Button>
      </SettingRow>
    </SettingsSectionBlock>
  )
}

const CACHE_LIMITS_MB = [512, 1024, 2048, 5120, 10240, 0]

const LAYER_SHORT: Record<TileLayer, string> = { osm: 'OSM', google_sat: 'Google', yandex_sat: 'Яндекс' }

function limitTitle(mb: number): string {
  if (mb === 0) return 'Без ограничения'
  return mb >= 1024 ? `${(mb / 1024).toLocaleString('ru-RU')} ГБ` : `${mb} МБ`
}

function CacheSection({ settings }: { settings: AppSettings }) {
  const workspace = useWorkspace()
  const toasts = useToasts()
  const [stats, setStats] = useState<TileCacheStats | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    window.maytrail
      .getTileCacheStats()
      .then(setStats)
      .catch((reason: unknown) => toasts.show({ kind: 'error', text: describeError(reason) }))
  }, [toasts])

  async function save(patch: AppSettingsPatch): Promise<void> {
    try {
      await workspace.saveSettings(patch)
    } catch (reason) {
      toasts.show({ kind: 'error', text: describeError(reason) })
    }
  }

  async function clear(): Promise<void> {
    setBusy(true)
    try {
      await window.maytrail.clearTileCache()
      setStats(await window.maytrail.getTileCacheStats())
      toasts.show({ kind: 'success', text: 'Кэш подложек очищен' })
    } catch (reason) {
      toasts.show({ kind: 'error', text: describeError(reason) })
    } finally {
      setBusy(false)
      setConfirmClear(false)
    }
  }

  const limitBytes = settings.tileCacheLimitMb * 1024 * 1024
  const scale = limitBytes > 0 ? Math.max(limitBytes, stats?.totalBytes ?? 0) : Math.max(stats?.totalBytes ?? 0, 1)
  const options = CACHE_LIMITS_MB.includes(settings.tileCacheLimitMb)
    ? CACHE_LIMITS_MB
    : [...CACHE_LIMITS_MB.slice(0, -1), settings.tileCacheLimitMb, 0].sort((a, b) => (a === 0 ? 1 : b === 0 ? -1 : a - b))

  return (
    <SettingsSectionBlock
      id="cache"
      title="Кэш подложек"
      description="Просмотренные фрагменты карты сохраняются на диск и показываются без интернета. Непросмотренные — серым."
    >
      <div className="setting-row setting-row--stack">
        <div className="cache-usage__head">
          <span className="setting-row__title">
            {stats === null
              ? 'Подсчёт…'
              : `Занято ${formatBytes(stats.totalBytes)}${settings.tileCacheLimitMb > 0 ? ` из ${limitTitle(settings.tileCacheLimitMb)}` : ''}`}
          </span>
          <span className="mono muted">
            {stats?.sources.map(source => `${LAYER_SHORT[source.layer]} ${formatBytes(source.bytes)}`).join(' · ')}
          </span>
        </div>
        <div className="cache-bar">
          {stats?.sources.map(source => (
            <span
              key={source.layer}
              className={`cache-bar__part cache-bar__part--${source.layer}`}
              style={{ width: `${(source.bytes / scale) * 100}%` }}
              title={`${LAYER_SHORT[source.layer]}: ${formatBytes(source.bytes)}`}
            />
          ))}
        </div>
      </div>
      <SettingRow title="Ограничение объёма" hint="При заполнении удаляются самые давно просмотренные фрагменты">
        <select
          className="select setting-row__select"
          value={settings.tileCacheLimitMb}
          aria-label="Ограничение объёма"
          onChange={event => void save({ tileCacheLimitMb: Number(event.target.value) })}
        >
          {options.map(mb => (
            <option key={mb} value={mb}>
              {limitTitle(mb)}
            </option>
          ))}
        </select>
      </SettingRow>
      <SettingRow title="Переключать на OpenStreetMap при сбое подложки" hint="Если спутник не отвечает, карта сама вернётся на OSM">
        <Toggle
          checked={settings.autoFallbackOsm}
          label="Переключать на OpenStreetMap при сбое подложки"
          onChange={value => void save({ autoFallbackOsm: value })}
        />
      </SettingRow>
      <SettingRow title="Очистить кэш" hint="Карта будет снова загружаться из интернета">
        <Button variant="danger" icon="trash" disabled={busy || stats?.totalTiles === 0} onClick={() => setConfirmClear(true)}>
          Очистить
        </Button>
      </SettingRow>
      <p className="settings-note">
        <Icon name="info" size={14} />
        Перед работой без интернета просмотрите нужный район на всех подложках — так он попадёт в кэш.
      </p>
      {confirmClear && (
        <Modal
          title="Очистить кэш подложек?"
          description="Все сохранённые фрагменты карты будут удалены с диска. Без интернета карта станет серой."
          onClose={() => setConfirmClear(false)}
          dismissible={!busy}
          width={420}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirmClear(false)} disabled={busy}>
                Отмена
              </Button>
              <Button variant="danger" icon="trash" onClick={() => void clear()} disabled={busy}>
                {busy ? 'Очистка…' : 'Очистить'}
              </Button>
            </>
          }
        >
          <p className="muted">
            Освободится {stats !== null ? formatBytes(stats.totalBytes) : '…'}. Маршруты, архив и настройки не
            затрагиваются.
          </p>
        </Modal>
      )}
    </SettingsSectionBlock>
  )
}

/** Смена пароля (ФТ-12, макет S3): текущий пароль, новый и повтор. */
function PasswordSection() {
  const toasts = useToasts()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [repeat, setRepeat] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [currentError, setCurrentError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const lengthError = validateNewPassword(next)
  const mismatch = repeat !== next
  const showLength = submitted && lengthError !== null
  const showMismatch = mismatch && (submitted || (repeat.length > 0 && repeat.length >= next.length))

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (busy) return
    setSubmitted(true)
    setCurrentError(null)
    if (current === '') {
      setCurrentError('Введите текущий пароль')
      return
    }
    if (lengthError !== null || mismatch) return
    setBusy(true)
    try {
      const result = await window.maytrail.changePassword(current, next)
      if (result.ok) {
        setCurrent('')
        setNext('')
        setRepeat('')
        setSubmitted(false)
        toasts.show({ kind: 'success', text: 'Пароль изменён. Он понадобится при следующем входе.' })
      } else if (result.error === 'wrong_password') {
        setCurrentError('Неверный текущий пароль')
      } else {
        toasts.show({ kind: 'error', text: authErrorText(result.error) })
      }
    } catch (reason) {
      toasts.show({ kind: 'error', text: describeError(reason) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingsSectionBlock id="password" title="Пароль" description="Без верного пароля данные маршрутов недоступны. Пользователь один.">
      <form className="password-form" onSubmit={event => void submit(event)} noValidate>
        <label className="field">
          <span className="field__label">Текущий пароль</span>
          <input
            className={`input${currentError !== null ? ' input--error' : ''}`}
            type="password"
            autoComplete="current-password"
            value={current}
            readOnly={busy}
            onChange={event => {
              setCurrent(event.target.value)
              setCurrentError(null)
            }}
          />
          {currentError !== null && <span className="field__error">{currentError}</span>}
        </label>
        <label className="field">
          <span className="field__label">Новый пароль</span>
          <input
            className={`input${showLength ? ' input--error' : ''}`}
            type="password"
            autoComplete="new-password"
            value={next}
            readOnly={busy}
            onChange={event => setNext(event.target.value)}
          />
          <span className={showLength ? 'field__error' : 'field__hint'}>
            {lengthError === 'too_long' ? authErrorText('too_long') : PASSWORD_HINT}
          </span>
        </label>
        <label className="field">
          <span className="field__label">Повторите новый пароль</span>
          <input
            className={`input${showMismatch ? ' input--error' : ''}`}
            type="password"
            autoComplete="new-password"
            value={repeat}
            readOnly={busy}
            onChange={event => setRepeat(event.target.value)}
          />
          {showMismatch && <span className="field__error">Пароли не совпадают</span>}
        </label>
        <div>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? 'Проверка…' : 'Сменить пароль'}
          </Button>
        </div>
      </form>
    </SettingsSectionBlock>
  )
}

function BackupSection() {
  const toasts = useToasts()
  return (
    <SettingsSectionBlock
      id="backup"
      title="Резервная копия"
      description="Один файл: все маршруты, архив, настройки. Восстанавливается на любом компьютере с MayTrail."
    >
      <SettingRow title="Последняя копия" hint="Копий ещё не было">
        <Button variant="primary" icon="download" onClick={() => toasts.notImplemented('Сохранить резервную копию')}>
          Сохранить копию…
        </Button>
      </SettingRow>
      <SettingRow title="Восстановить из копии" hint="Текущие данные будут заменены — перед этим сохраним их автоматически">
        <Button icon="upload" onClick={() => toasts.notImplemented('Восстановить из копии')}>
          Восстановить…
        </Button>
      </SettingRow>
      <SettingRow title="Напоминать о копии" hint="В списке маршрутов, если копии больше N дней">
        <select className="select setting-row__select" disabled defaultValue="7" aria-label="Напоминать о копии">
          <option value="7">Каждые 7 дней</option>
        </select>
      </SettingRow>
      <Callout kind="warning">
        Резервной копии ещё нет. Восстановить забытый пароль нельзя — после передачи приложения копии делает
        организатор; храните их вне этого компьютера.
      </Callout>
    </SettingsSectionBlock>
  )
}

const THEMES: { id: ThemePreference; title: string; icon: IconName }[] = [
  { id: 'light', title: 'Светлая', icon: 'sun' },
  { id: 'dark', title: 'Тёмная', icon: 'moon' },
  { id: 'system', title: 'Как в системе', icon: 'monitor' }
]

function AppearanceSection() {
  const view = useViewPreferences()
  return (
    <SettingsSectionBlock id="appearance" title="Оформление">
      <div className="theme-cards" role="radiogroup" aria-label="Тема">
        {THEMES.map(theme => (
          <label key={theme.id} className={`theme-card${view.theme === theme.id ? ' theme-card--active' : ''}`}>
            <span className={`theme-card__preview theme-card__preview--${theme.id}`}>
              <span className="theme-card__side" />
              <span className="theme-card__lines">
                <span />
                <span />
              </span>
            </span>
            <span className="theme-card__label">
              <input
                type="radio"
                name="theme"
                checked={view.theme === theme.id}
                onChange={() => setThemePreference(theme.id)}
              />
              <Icon name={theme.icon} size={15} />
              {theme.title}
            </span>
          </label>
        ))}
      </div>
      <SettingRow title="Карта в тёмной теме" hint="Подложка OSM приглушается; спутник показывается как есть">
        <Toggle checked={view.darkMap} label="Карта в тёмной теме" onChange={setDarkMapPreference} />
      </SettingRow>
      <SettingRow title="Крупный интерфейс" hint="Шрифты и кнопки на 15 % больше — появится в следующих версиях">
        <Toggle checked={false} label="Крупный интерфейс" disabled onChange={() => undefined} />
      </SettingRow>
    </SettingsSectionBlock>
  )
}

function AboutSection() {
  const workspace = useWorkspace()
  const toasts = useToasts()
  const info = workspace.appInfo
  return (
    <SettingsSectionBlock id="about" title="О программе">
      <SettingRow
        title={`MayTrail ${info?.version ?? ''}`}
        hint="Приложение для разработки маршрутов «Майской прогулки». Windows 7 SP1 и новее, 32 и 64 бита; Linux x64."
      >
        <Button icon="fileText" onClick={() => toasts.notImplemented('Руководство пользователя')}>
          Руководство пользователя
        </Button>
      </SettingRow>
      <SettingRow title="Данные карт" hint="© участники OpenStreetMap (ODbL) · спутниковые снимки — только фон" />
      <SettingRow title="Иконки" hint="В стиле Lucide, лицензия ISC" />
      {info !== null && (
        <SettingRow
          title="Окружение"
          hint={`Electron ${info.electron} · Chromium ${info.chrome} · Node ${info.node} · SQLite ${info.sqlite} · ${info.platform}-${info.arch}`}
        />
      )}
    </SettingsSectionBlock>
  )
}
