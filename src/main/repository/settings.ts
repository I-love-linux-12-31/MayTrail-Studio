import type { Settings } from '@shared/model'
import { openDatabase } from '../database'

// Доступ к настройкам (ФТ-12, ФТ-13). В таблице settings всегда одна строка с id = 1.

interface SettingsRow {
  id: 1
  speed_asphalt: number
  speed_ground: number
  speed_trail: number
  speed_unknown: number
  snap_tolerance_m: number
  align_tolerance_m: number
  district_min_lat: number
  district_min_lng: number
  district_max_lat: number
  district_max_lng: number
  tile_cache_limit_mb: number
  yandex_api_key: string
  password_hash: string | null
  password_salt: string | null
}

type SettingsField = keyof Omit<Settings, 'id'>

const COLUMN_BY_FIELD: Record<SettingsField, string> = {
  speedAsphalt: 'speed_asphalt',
  speedGround: 'speed_ground',
  speedTrail: 'speed_trail',
  speedUnknown: 'speed_unknown',
  snapToleranceM: 'snap_tolerance_m',
  alignToleranceM: 'align_tolerance_m',
  districtMinLat: 'district_min_lat',
  districtMinLng: 'district_min_lng',
  districtMaxLat: 'district_max_lat',
  districtMaxLng: 'district_max_lng',
  tileCacheLimitMb: 'tile_cache_limit_mb',
  yandexApiKey: 'yandex_api_key',
  passwordHash: 'password_hash',
  passwordSalt: 'password_salt'
}

function mapSettings(row: SettingsRow): Settings {
  return {
    id: row.id,
    speedAsphalt: row.speed_asphalt,
    speedGround: row.speed_ground,
    speedTrail: row.speed_trail,
    speedUnknown: row.speed_unknown,
    snapToleranceM: row.snap_tolerance_m,
    alignToleranceM: row.align_tolerance_m,
    districtMinLat: row.district_min_lat,
    districtMinLng: row.district_min_lng,
    districtMaxLat: row.district_max_lat,
    districtMaxLng: row.district_max_lng,
    tileCacheLimitMb: row.tile_cache_limit_mb,
    yandexApiKey: row.yandex_api_key,
    passwordHash: row.password_hash,
    passwordSalt: row.password_salt
  }
}

/** Частичное обновление настроек; неуказанные поля не меняются. */
export type SettingsPatch = Partial<Omit<Settings, 'id'>>

export function getSettings(): Settings {
  const row = openDatabase().prepare('SELECT * FROM settings WHERE id = 1').get() as SettingsRow
  return mapSettings(row)
}

export function updateSettings(patch: SettingsPatch): Settings {
  const fields = Object.keys(patch) as SettingsField[]
  if (fields.length === 0) return getSettings()
  const setClause = fields.map((field) => `${COLUMN_BY_FIELD[field]} = ?`).join(', ')
  const values = fields.map((field) => patch[field] as string | number | null)
  openDatabase().prepare(`UPDATE settings SET ${setClause} WHERE id = 1`).run(...values)
  return getSettings()
}
