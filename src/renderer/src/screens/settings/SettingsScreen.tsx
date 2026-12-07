import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { AreaPrefetchForm } from './AreaPrefetchForm'
import { OsmDownloadPanel } from './OsmDownloadPanel'
import type { AppSettings, AppSettingsPatch, BackupRestoreCandidate, TileCacheStats } from '@shared/ipc'
import type { TileLayer } from '@shared/model'
import { Icon, type IconName } from '../../components/Icon'
import { useToasts } from '../../components/Toasts'
import { Button, Callout, IconButton, Modal, Toggle } from '../../components/ui'
import { authErrorText, checkNewPassword, newPasswordHint, type NewPasswordCheck } from '../../lib/auth'
import { backupState, fileName, formatBackupContents, formatBackupDate } from '../../lib/backup'
import { describeError, formatBytes, formatSpeed, plural } from '../../lib/format'
import { setDarkMapPreference, setLargeUiPreference, setThemePreference, useViewPreferences, type ThemePreference } from '../../lib/theme'
import { useWorkspace, type Screen, type SettingsSection } from '../workspace/WorkspaceContext'
// Текст лицензии берётся из файла LICENSE в корне репозитория и встраивается в сборку.
import LICENSE_TEXT from '../../../../../LICENSE?raw'
// Состав сборки и лицензии сторонних компонентов: npm run licenses.
import THIRD_PARTY from '@shared/thirdPartyLicenses.json'

const SECTIONS: { id: SettingsSection; title: string; icon: IconName }[] = [
  { id: 'speeds', title: 'Скорости движения', icon: 'gauge' },
  { id: 'snap', title: 'Привязка и выравнивание', icon: 'magnet' },
  { id: 'osm', title: 'Данные OpenStreetMap', icon: 'database' },
  { id: 'cache', title: 'Кэш подложек', icon: 'hardDrive' },
  { id: 'offline', title: 'Работа без интернета', icon: 'wifiOff' },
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
        <div className="settings-nav__footer">{workspace.appInfo?.name ?? 'MayTrail Studio'} {workspace.appInfo?.version ?? ''}</div>
      </nav>

      <div ref={scrollRef} className="settings-content" onScroll={onScroll}>
        <div className="settings-content__inner">
          {settings === null ? (
            <p className="muted">Загрузка настроек…</p>
          ) : (
            <>
              <SpeedsSection settings={settings} />
              <SnapSection settings={settings} />
              <OsmDownloadPanel />
              <CacheSection settings={settings} />
              <OfflineSection />
              <PasswordSection />
              <BackupSection settings={settings} />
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
  const workspace = useWorkspace()
  const toasts = useToasts()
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
      <SettingRow title="Предлагать перепривязку после сдвига узла">
        <Toggle checked={settings.suggestResnap} label="Предлагать перепривязку после сдвига узла"
          onChange={value => void workspace.saveSettings({ suggestResnap: value }).catch(e => toasts.show({ text: describeError(e) }))} />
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
        Перед работой без интернета просмотрите нужный район на всех подложках или загрузите его заранее в разделе «Работа без интернета».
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

/** Заблаговременная загрузка троп и подложек для выбранной области (ФТ-06, ФТ-15). */
function OfflineSection() {
  return (
    <SettingsSectionBlock
      id="offline"
      title="Работа без интернета"
      description="Загрузите заранее дороги и тропы OSM и подложки для области прогулки — без сети в ней будут работать карта и привязка к тропам. Загруженные подложки подчиняются лимиту кэша."
    >
      <div className="setting-row setting-row--stack">
        <AreaPrefetchForm initialArea={null} />
      </div>
    </SettingsSectionBlock>
  )
}

/**
 * Пароль входа (ФТ-12, макет S3). Пароль необязателен: без него его можно
 * задать; с ним — сменить (нужен текущий) или отключить (тоже нужен текущий).
 */
function PasswordSection() {
  const workspace = useWorkspace()
  const [disabling, setDisabling] = useState(false)
  return (
    <SettingsSectionBlock
      id="password"
      title="Пароль"
      description="Необязателен: с паролем данные маршрутов недоступны, пока он не введён. Пользователь один."
    >
      {workspace.hasPassword ? (
        <>
          <SettingRow title="Вход по паролю" hint="Включён: маршруты открываются только после ввода пароля">
            <Button icon="lockOpen" onClick={() => setDisabling(true)}>
              Отключить пароль…
            </Button>
          </SettingRow>
          <ChangePasswordForm />
          {disabling && <DisablePasswordDialog onClose={() => setDisabling(false)} />}
        </>
      ) : (
        <>
          <SettingRow title="Вход по паролю" hint="Выключен: приложение открывается сразу, без пароля" />
          <SetPasswordForm />
        </>
      )}
    </SettingsSectionBlock>
  )
}

interface NewPasswordFieldsProps {
  password: string
  repeat: string
  onPassword: (value: string) => void
  onRepeat: (value: string) => void
  check: NewPasswordCheck
  busy: boolean
  label: string
  repeatLabel: string
}

/** Новый пароль и повтор — для задания и смены пароля. */
function NewPasswordFields({ password, repeat, onPassword, onRepeat, check, busy, label, repeatLabel }: NewPasswordFieldsProps) {
  return (
    <>
      <label className="field">
        <span className="field__label">{label}</span>
        <input
          className={`input${check.showLengthError ? ' input--error' : ''}`}
          type="password"
          autoComplete="new-password"
          value={password}
          readOnly={busy}
          onChange={event => onPassword(event.target.value)}
        />
        <span className={check.showLengthError ? 'field__error' : 'field__hint'}>{newPasswordHint(check)}</span>
      </label>
      <label className="field">
        <span className="field__label">{repeatLabel}</span>
        <input
          className={`input${check.showMismatch ? ' input--error' : ''}`}
          type="password"
          autoComplete="new-password"
          value={repeat}
          readOnly={busy}
          onChange={event => onRepeat(event.target.value)}
        />
        {check.showMismatch && <span className="field__error">Пароли не совпадают</span>}
      </label>
    </>
  )
}

/** Приложение работает без пароля: задать пароль (вход начнёт действовать со следующего запуска или блокировки). */
function SetPasswordForm() {
  const workspace = useWorkspace()
  const toasts = useToasts()
  const [next, setNext] = useState('')
  const [repeat, setRepeat] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [busy, setBusy] = useState(false)

  const check = checkNewPassword(next, repeat, submitted)

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (busy) return
    setSubmitted(true)
    if (check.lengthError !== null || check.mismatch) return
    setBusy(true)
    try {
      const result = await window.maytrail.createPassword(next)
      if (result.ok || result.error === 'password_exists') {
        if (result.ok) toasts.show({ kind: 'success', text: 'Пароль задан. Он понадобится при следующем запуске и после блокировки.' })
        else toasts.show({ kind: 'error', text: authErrorText(result.error) })
        // Раздел переключится на смену пароля — эта форма исчезнет.
        workspace.passwordChanged(true)
        return
      }
      toasts.show({ kind: 'error', text: authErrorText(result.error) })
    } catch (reason) {
      toasts.show({ kind: 'error', text: describeError(reason) })
    }
    setBusy(false)
  }

  return (
    <form className="password-form" onSubmit={event => void submit(event)} noValidate>
      <NewPasswordFields
        password={next}
        repeat={repeat}
        onPassword={setNext}
        onRepeat={setRepeat}
        check={check}
        busy={busy}
        label="Новый пароль"
        repeatLabel="Повторите пароль"
      />
      <Callout kind="warning">Восстановить забытый пароль нельзя — храните резервную копию вне этого компьютера.</Callout>
      <div>
        <Button type="submit" variant="primary" icon="lock" disabled={busy}>
          {busy ? 'Сохранение…' : 'Задать пароль'}
        </Button>
      </div>
    </form>
  )
}

/** Смена пароля: текущий пароль, новый и повтор. */
function ChangePasswordForm() {
  const toasts = useToasts()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [repeat, setRepeat] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [currentError, setCurrentError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const check = checkNewPassword(next, repeat, submitted)

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (busy) return
    setSubmitted(true)
    setCurrentError(null)
    if (current === '') {
      setCurrentError('Введите текущий пароль')
      return
    }
    if (check.lengthError !== null || check.mismatch) return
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
      <NewPasswordFields
        password={next}
        repeat={repeat}
        onPassword={setNext}
        onRepeat={setRepeat}
        check={check}
        busy={busy}
        label="Новый пароль"
        repeatLabel="Повторите новый пароль"
      />
      <div>
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? 'Проверка…' : 'Сменить пароль'}
        </Button>
      </div>
    </form>
  )
}

/** Отключение пароля: подтверждение текущим паролем. */
function DisablePasswordDialog({ onClose }: { onClose: () => void }) {
  const workspace = useWorkspace()
  const toasts = useToasts()
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (busy) return
    if (password === '') {
      setError('Введите текущий пароль')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await window.maytrail.disablePassword(password)
      if (result.ok || result.error === 'no_password') {
        if (result.ok) toasts.show({ kind: 'success', text: 'Пароль отключён. Приложение будет открываться без входа.' })
        // Раздел переключится на «задать пароль» — окно закроется вместе с ним.
        workspace.passwordChanged(false)
        return
      }
      setError(result.error === 'wrong_password' ? 'Неверный пароль' : authErrorText(result.error))
    } catch (reason) {
      setError(describeError(reason))
    }
    setBusy(false)
  }

  return (
    <Modal
      title="Отключить пароль?"
      onClose={onClose}
      dismissible={!busy}
      width={420}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Отмена
          </Button>
          <Button type="submit" form="disable-password-form" variant="danger" icon="lockOpen" disabled={busy}>
            {busy ? 'Проверка…' : 'Отключить пароль'}
          </Button>
        </>
      }
    >
      <form id="disable-password-form" className="password-form" onSubmit={event => void submit(event)} noValidate>
        <p className="muted">
          Приложение будет открываться сразу: маршруты увидит любой, кто запустит MayTrail на этом компьютере.
          Блокировка станет недоступна. Задать пароль снова можно в этом же разделе.
        </p>
        <label className="field">
          <span className="field__label">Текущий пароль</span>
          <input
            className={`input${error !== null ? ' input--error' : ''}`}
            type="password"
            autoComplete="current-password"
            value={password}
            readOnly={busy}
            aria-invalid={error !== null}
            onChange={event => {
              setPassword(event.target.value)
              setError(null)
            }}
          />
          {error !== null && (
            <span className="field__error" role="alert">
              {error}
            </span>
          )}
        </label>
      </form>
    </Modal>
  )
}

const REMINDER_OPTIONS: { days: number; title: string }[] = [
  { days: 7, title: 'Каждые 7 дней' },
  { days: 14, title: 'Каждые 14 дней' },
  { days: 30, title: 'Каждые 30 дней' },
  { days: 0, title: 'Не напоминать' }
]

/** Резервная копия (ФТ-14, макет S3): сохранение, восстановление, напоминание. */
function BackupSection({ settings }: { settings: AppSettings }) {
  const workspace = useWorkspace()
  const toasts = useToasts()
  const [busy, setBusy] = useState<'save' | 'pick' | 'restore' | null>(null)
  const [candidate, setCandidate] = useState<BackupRestoreCandidate | null>(null)
  const state = backupState(settings)
  const reminders = REMINDER_OPTIONS.some(option => option.days === settings.backupReminderDays)
    ? REMINDER_OPTIONS
    : [...REMINDER_OPTIONS, { days: settings.backupReminderDays, title: `Каждые ${settings.backupReminderDays} дн.` }]

  function reveal(path: string): void {
    window.maytrail.revealBackup(path).catch((reason: unknown) => toasts.show({ kind: 'error', text: describeError(reason) }))
  }

  async function save(): Promise<void> {
    setBusy('save')
    try {
      const info = await window.maytrail.saveBackup()
      if (info === null) return
      await workspace.refreshSettings()
      toasts.show({
        kind: 'success',
        text: `Копия сохранена: ${fileName(info.path)}, ${formatBytes(info.bytes)}`,
        action: { label: 'Показать', onClick: () => reveal(info.path) }
      })
    } catch (reason) {
      toasts.show({ kind: 'error', text: describeError(reason) })
    } finally {
      setBusy(null)
    }
  }

  async function pick(): Promise<void> {
    setBusy('pick')
    try {
      const picked = await window.maytrail.pickBackup()
      if (picked !== null) setCandidate(picked)
    } catch (reason) {
      toasts.show({ kind: 'error', text: describeError(reason) })
    } finally {
      setBusy(null)
    }
  }

  async function restore(): Promise<void> {
    if (candidate === null) return
    setBusy('restore')
    try {
      const result = await window.maytrail.restoreBackup(candidate.backup.path)
      await workspace.refreshSettings()
      toasts.show({
        kind: 'success',
        text: `Данные восстановлены из копии от ${formatBackupDate(result.restored.createdAt)}. Прежние данные сохранены автоматически.`,
        action: { label: 'Показать', onClick: () => reveal(result.safetyCopy) }
      })
      // Открытые прежде маршрут и редактор больше не существуют — показываем восстановленный список.
      workspace.navigate({ name: 'routes' })
    } catch (reason) {
      toasts.show({ kind: 'error', text: describeError(reason) })
      setBusy(null)
    }
  }

  const lastHint =
    settings.lastBackupAt === null ? (
      'Копий ещё не было'
    ) : (
      <>
        {formatBackupDate(settings.lastBackupAt)}
        {settings.lastBackupBytes !== null && ` · ${formatBytes(settings.lastBackupBytes)}`}
        {settings.lastBackupPath !== null && <span className="backup-path"> · {settings.lastBackupPath}</span>}
      </>
    )

  return (
    <SettingsSectionBlock
      id="backup"
      title="Резервная копия"
      description="Один файл: все маршруты, архив, настройки. Восстанавливается на любом компьютере с MayTrail."
    >
      <SettingRow title="Последняя копия" hint={lastHint}>
        <Button variant="primary" icon="download" disabled={busy !== null} onClick={() => void save()}>
          {busy === 'save' ? 'Сохранение…' : 'Сохранить копию…'}
        </Button>
      </SettingRow>
      <SettingRow title="Восстановить из копии" hint="Текущие данные будут заменены — перед этим сохраним их автоматически">
        <Button icon="upload" disabled={busy !== null} onClick={() => void pick()}>
          {busy === 'pick' ? 'Проверка…' : 'Восстановить…'}
        </Button>
      </SettingRow>
      <SettingRow title="Напоминать о копии" hint="В списке маршрутов, если копии нет дольше выбранного срока">
        <select
          className="select setting-row__select"
          value={settings.backupReminderDays}
          aria-label="Напоминать о копии"
          onChange={event =>
            void workspace
              .saveSettings({ backupReminderDays: Number(event.target.value) })
              .catch((reason: unknown) => toasts.show({ kind: 'error', text: describeError(reason) }))
          }
        >
          {reminders.map(option => (
            <option key={option.days} value={option.days}>
              {option.title}
            </option>
          ))}
        </select>
      </SettingRow>
      {state.ageDays === null ? (
        <Callout kind="warning">
          Резервной копии ещё нет.{workspace.hasPassword && ' Восстановить забытый пароль нельзя.'} После передачи
          приложения копии делает организатор — храните их вне этого компьютера.
        </Callout>
      ) : state.overdue ? (
        <Callout kind="warning">
          Последней копии {state.ageDays} {plural(state.ageDays, 'день', 'дня', 'дней')}. После передачи приложения
          копии делает организатор — храните их вне этого компьютера.
        </Callout>
      ) : (
        <Callout kind="info">
          Храните копии вне этого компьютера. Пароль в копию не входит: после восстановления вход остаётся таким,
          как был на компьютере, где копию восстановили, — с паролем или без.
        </Callout>
      )}
      {candidate !== null && (
        <Modal
          title="Восстановить из копии?"
          description={fileName(candidate.backup.path)}
          onClose={() => setCandidate(null)}
          dismissible={busy !== 'restore'}
          width={480}
          footer={
            <>
              <Button variant="ghost" data-initial-focus onClick={() => setCandidate(null)} disabled={busy === 'restore'}>
                Отмена
              </Button>
              <Button variant="danger" icon="upload" onClick={() => void restore()} disabled={busy === 'restore'}>
                {busy === 'restore' ? 'Восстановление…' : 'Заменить данные'}
              </Button>
            </>
          }
        >
          <dl className="backup-compare">
            <div>
              <dt>В копии</dt>
              <dd>{formatBackupContents(candidate.backup)}</dd>
            </div>
            <div>
              <dt>Сейчас</dt>
              <dd>{formatBackupContents(candidate.current)}</dd>
            </div>
          </dl>
          <p className="muted">
            Копия от {formatBackupDate(candidate.backup.createdAt)}
            {candidate.backup.appVersion !== '' && `, MayTrail ${candidate.backup.appVersion}`}, {formatBytes(candidate.backup.bytes)}.
          </p>
          <Callout kind="warning">
            Маршруты, архив и настройки будут заменены данными копии. Перед этим текущие данные сохранятся в папке
            приложения — их можно будет вернуть так же, через «Восстановить…».
          </Callout>
          <p className="muted backup-note">Пароль входа (или работа без него), кэш подложек и данные OpenStreetMap этого компьютера не изменятся.</p>
        </Modal>
      )}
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
      <SettingRow title="Крупный интерфейс" hint="Шрифты, кнопки и панели на 15 % больше; карте остаётся меньше места">
        <Toggle checked={view.largeUi} label="Крупный интерфейс" onChange={setLargeUiPreference} />
      </SettingRow>
    </SettingsSectionBlock>
  )
}

/** Название лицензии и строка авторских прав — первые строки файла LICENSE. */
const LICENSE_NAME = LICENSE_TEXT.split('\n')[0].trim()
const LICENSE_COPYRIGHT = LICENSE_TEXT.match(/^Copyright.*$/m)?.[0].replace(/^Copyright \(c\)/, '©').trim() ?? ''

interface ThirdPartyComponent {
  name: string
  version: string
  license: string
  url: string
  text: string
}

interface ThirdPartyGroup {
  title: string
  note?: string
  components: ThirdPartyComponent[]
}

const THIRD_PARTY_GROUPS: ThirdPartyGroup[] = THIRD_PARTY.groups
const THIRD_PARTY_COUNT = THIRD_PARTY_GROUPS.reduce((sum, group) => sum + group.components.length, 0)

/**
 * Внешняя ссылка: окно приложения сторонние страницы не открывает (ТЗ, Р-9),
 * основной процесс передаёт адрес системному браузеру.
 */
function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="external-link" href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  )
}

function AboutSection() {
  const workspace = useWorkspace()
  const toasts = useToasts()
  const info = workspace.appInfo
  const [licenseOpen, setLicenseOpen] = useState(false)
  const [thirdPartyOpen, setThirdPartyOpen] = useState(false)
  return (
    <SettingsSectionBlock id="about" title="О программе">
      <SettingRow
        title={`${info?.name ?? 'MayTrail Studio'} ${info?.version ?? ''}`}
        hint="Приложение для разработки маршрутов «Майской прогулки»"
      >
        <Button icon="fileText" onClick={() => toasts.notImplemented('Руководство пользователя')}>
          Руководство пользователя
        </Button>
      </SettingRow>
      <SettingRow title="Лицензия" hint={`${LICENSE_NAME} · ${LICENSE_COPYRIGHT}`}>
        <Button icon="fileText" onClick={() => setLicenseOpen(true)}>
          Текст лицензии
        </Button>
      </SettingRow>
      <SettingRow
        title="Данные карт"
        hint={
          <span className="about-credits">
            <span>
              Подложка, дороги и тропы —{' '}
              <ExternalLink href="https://www.openstreetmap.org/copyright">© участники OpenStreetMap</ExternalLink>,
              лицензия ODbL.
            </span>
            <span>
              Спутниковые снимки — <ExternalLink href="https://www.google.com/maps">© Google</ExternalLink> (
              <ExternalLink href="https://www.google.com/intl/ru/help/terms_maps/">условия использования</ExternalLink>) и{' '}
              <ExternalLink href="https://yandex.ru/maps">© Яндекс Карты</ExternalLink> (
              <ExternalLink href="https://yandex.ru/legal/maps_termsofuse/">условия использования</ExternalLink>). Снимки
              служат только фоном: длины, покрытие и привязка считаются по OpenStreetMap.
            </span>
          </span>
        }
      />
      <SettingRow
        title="Иконки"
        hint={
          <>
            <ExternalLink href="https://lucide.dev/">Lucide</ExternalLink>, лицензия{' '}
            <ExternalLink href="https://lucide.dev/license">ISC</ExternalLink>
          </>
        }
      />
      <SettingRow
        title="Сторонние компоненты"
        hint={`Electron, React, Leaflet, Lucide, better-sqlite3 и SQLite — всего ${THIRD_PARTY_COUNT} ${plural(THIRD_PARTY_COUNT, 'компонент', 'компонента', 'компонентов')}: версии, сайты и тексты лицензий`}
      >
        <Button icon="fileText" onClick={() => setThirdPartyOpen(true)}>
          Компоненты и лицензии
        </Button>
      </SettingRow>
      {info !== null && (
        <SettingRow
          title="Окружение"
          hint={`Electron ${info.electron} · Chromium ${info.chrome} · Node ${info.node} · SQLite ${info.sqlite} · ${info.platform}-${info.arch}`}
        />
      )}
      {licenseOpen && (
        <Modal
          title="Лицензия"
          description={`${info?.name ?? 'MayTrail Studio'} распространяется на условиях ${LICENSE_NAME}`}
          width={640}
          onClose={() => setLicenseOpen(false)}
          footer={
            <Button variant="primary" data-initial-focus onClick={() => setLicenseOpen(false)}>
              Закрыть
            </Button>
          }
        >
          <pre className="license-text">{LICENSE_TEXT.trim()}</pre>
        </Modal>
      )}
      {thirdPartyOpen && <ThirdPartyDialog onClose={() => setThirdPartyOpen(false)} />}
    </SettingsSectionBlock>
  )
}

/** Сторонние компоненты по группам; текст лицензии раскрывается по щелчку. */
function ThirdPartyDialog({ onClose }: { onClose: () => void }) {
  return (
    <Modal
      title="Сторонние компоненты"
      description="Библиотеки в составе программы и тексты их лицензий"
      width={720}
      onClose={onClose}
      footer={
        <Button variant="primary" data-initial-focus onClick={onClose}>
          Закрыть
        </Button>
      }
    >
      {THIRD_PARTY_GROUPS.map(group => (
        <section key={group.title} className="third-party">
          <h3 className="third-party__title">{group.title}</h3>
          {group.note !== undefined && <p className="third-party__note">{group.note}</p>}
          {group.components.map(component => (
            <details key={component.name} className="third-party__item">
              <summary className="third-party__summary">
                <span className="third-party__name">{component.name}</span>
                {component.version !== '' && <span className="third-party__version mono">{component.version}</span>}
                <span className="third-party__license">{component.license}</span>
              </summary>
              <p className="third-party__site">
                <ExternalLink href={component.url}>{component.url.replace(/^https:\/\//, '').replace(/\/$/, '')}</ExternalLink>
              </p>
              <pre className="license-text">{component.text}</pre>
            </details>
          ))}
        </section>
      ))}
    </Modal>
  )
}
