import type Database from 'better-sqlite3'

// Схема базы. Применённые миграции фиксируются через PRAGMA user_version.
//
// Соглашения:
//  * геометрия — текст GeoJSON LineString с координатами [lng, lat];
//  * boolean — INTEGER 0/1 (SQLite не имеет булева типа);
//  * RTree-таблицы (_rtree) — пространственный индекс по bbox для поиска
//    троп OSM и участков в пределах допуска. Они ведутся вручную в основном
//    процессе (bbox считается из GeoJSON при вставке/обновлении).
//
// Правки вносятся ТОЛЬКО новым элементом массива: уже применённые миграции
// менять нельзя, иначе база существующих пользователей разойдётся со схемой.
const MIGRATIONS: readonly string[] = [
  // --- Версия 1: ядро + OSM-кэш + кэш тайлов + настройки -----------------------
  `
  CREATE TABLE settings (
    id                INTEGER PRIMARY KEY CHECK (id = 1),
    speed_asphalt     REAL    NOT NULL DEFAULT 5.0,
    speed_ground      REAL    NOT NULL DEFAULT 4.5,
    speed_trail       REAL    NOT NULL DEFAULT 4.0,
    speed_unknown     REAL    NOT NULL DEFAULT 4.0,
    snap_tolerance_m  REAL    NOT NULL DEFAULT 25.0,
    align_tolerance_m REAL    NOT NULL DEFAULT 30.0,
    district_min_lat  REAL    NOT NULL DEFAULT 56.37,
    district_min_lng  REAL    NOT NULL DEFAULT 60.14,
    district_max_lat  REAL    NOT NULL DEFAULT 57.06,
    district_max_lng  REAL    NOT NULL DEFAULT 61.12,
    tile_cache_limit_mb INTEGER NOT NULL DEFAULT 512,
    password_hash     TEXT,
    password_salt     TEXT
  );
  INSERT INTO settings (id) VALUES (1);

  CREATE TABLE route (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    name         TEXT    NOT NULL,
    year         INTEGER NOT NULL,
    is_archive   INTEGER NOT NULL DEFAULT 0,
    do_not_snap  INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at   TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE node (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    route_id INTEGER NOT NULL REFERENCES route (id) ON DELETE CASCADE,
    lat      REAL    NOT NULL,
    lng      REAL    NOT NULL
  );
  CREATE INDEX idx_node_route ON node (route_id);

  CREATE TABLE segment (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    route_id      INTEGER NOT NULL REFERENCES route (id) ON DELETE CASCADE,
    start_node_id INTEGER NOT NULL REFERENCES node (id) ON DELETE CASCADE,
    end_node_id   INTEGER NOT NULL REFERENCES node (id) ON DELETE CASCADE,
    geometry      TEXT    NOT NULL,
    length_m      REAL,
    do_not_snap   INTEGER NOT NULL DEFAULT 0,
    state         TEXT    NOT NULL DEFAULT 'not_snapped'
                  CHECK (state IN ('snapped', 'not_snapped', 'snap_outdated', 'not_matched')),
    created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at    TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_segment_route ON segment (route_id);
  CREATE INDEX idx_segment_start ON segment (start_node_id);
  CREATE INDEX idx_segment_end   ON segment (end_node_id);
  -- Пространственный индекс участков: поиск соседних участков других маршрутов (ФТ-10).
  CREATE VIRTUAL TABLE segment_rtree USING rtree (
    id, min_lng, max_lng, min_lat, max_lat
  );

  CREATE TABLE segment_surface (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    segment_id INTEGER NOT NULL REFERENCES segment (id) ON DELETE CASCADE,
    from_m     REAL    NOT NULL,
    to_m       REAL    NOT NULL,
    surface    TEXT    NOT NULL CHECK (surface IN ('asphalt', 'ground', 'trail', 'unknown')),
    source     TEXT    NOT NULL CHECK (source IN ('osm', 'manual'))
  );
  CREATE INDEX idx_segment_surface_segment ON segment_surface (segment_id);

  CREATE TABLE variant (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    route_id   INTEGER NOT NULL REFERENCES route (id) ON DELETE CASCADE,
    name       TEXT,
    status     TEXT    NOT NULL DEFAULT 'draft'
               CHECK (status IN ('draft', 'approved', 'archived')),
    created_at TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_variant_route ON variant (route_id);
  -- «Утверждённый вариант на маршрут один» (ФТ-05) — на уровне базы.
  CREATE UNIQUE INDEX idx_variant_single_approved
    ON variant (route_id) WHERE status = 'approved';

  CREATE TABLE variant_segment (
    variant_id INTEGER NOT NULL REFERENCES variant (id) ON DELETE CASCADE,
    segment_id INTEGER NOT NULL REFERENCES segment (id) ON DELETE CASCADE,
    position   INTEGER NOT NULL,
    PRIMARY KEY (variant_id, segment_id),
    UNIQUE (variant_id, position)
  );

  CREATE TABLE osm_way (
    id       INTEGER PRIMARY KEY,
    osm_id   TEXT    NOT NULL,
    geometry TEXT    NOT NULL,
    tags     TEXT    NOT NULL DEFAULT '{}',
    surface  TEXT    NOT NULL DEFAULT 'unknown'
             CHECK (surface IN ('asphalt', 'ground', 'trail', 'unknown'))
  );
  CREATE INDEX idx_osm_way_osm_id ON osm_way (osm_id);
  -- Пространственный индекс дорог/троп: поиск в пределах допуска привязки (ФТ-06).
  CREATE VIRTUAL TABLE osm_way_rtree USING rtree (
    id, min_lng, max_lng, min_lat, max_lat
  );

  -- Статус локальных данных OSM по району (ФТ-13, 5.1).
  CREATE TABLE osm_meta (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    loaded     INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT
  );
  INSERT INTO osm_meta (id) VALUES (1);

  -- Кэш тайлов (ФТ-15): файлы на диске, в БД — только метаданные.
  CREATE TABLE tile (
    layer       TEXT    NOT NULL,
    z           INTEGER NOT NULL,
    x           INTEGER NOT NULL,
    y           INTEGER NOT NULL,
    ext         TEXT    NOT NULL DEFAULT 'png',
    size_bytes  INTEGER NOT NULL DEFAULT 0,
    accessed_at TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (layer, z, x, y)
  );
  CREATE INDEX idx_tile_accessed ON tile (accessed_at);
  `,
  // --- Версия 2: ключ Tiles API Яндекс.Карт (ФТ-01) ----------------------------
  // Бесплатный ключ выдаётся в Кабинете разработчика Яндекса; без него
  // официальный слой «Яндекс (схема)» не отдаёт тайлы.
  `
  ALTER TABLE settings ADD COLUMN yandex_api_key TEXT NOT NULL DEFAULT '';
  `,
  // --- Версия 3: слой «Яндекс (схема)» отключён, настройка фолбэка, лимит 2 ГБ --
  // Ключ Tiles API больше не нужен ни одному слою, метаданные его тайлов
  // вычищаем (файлы удалит «Очистить весь кэш» в настройках). Фолбэк на OSM
  // (5.3 ТЗ) становится опциональным (по умолчанию включён). Лимит кэша
  // поднимаем со старого дефолта 512 МБ до 2048 МБ: настройки без интерфейса
  // значение менять было нельзя, поэтому 512 здесь — только прежний дефолт.
  `
  ALTER TABLE settings DROP COLUMN yandex_api_key;
  DELETE FROM tile WHERE layer = 'yandex_map';
  ALTER TABLE settings ADD COLUMN auto_fallback_osm INTEGER NOT NULL DEFAULT 1;
  UPDATE settings SET tile_cache_limit_mb = 2048 WHERE tile_cache_limit_mb = 512;
  `,
  `
  ALTER TABLE osm_meta ADD COLUMN district TEXT;
  ALTER TABLE settings ADD COLUMN suggest_resnap INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE segment ADD COLUMN osm_way_id TEXT;
  CREATE TABLE osm_download_part (district TEXT NOT NULL, part INTEGER PRIMARY KEY, ways TEXT NOT NULL);
  `,
  `
  ALTER TABLE osm_way ADD COLUMN for_editor INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE osm_editor_cell (cell TEXT PRIMARY KEY);
  `,
  `
  ALTER TABLE segment ADD COLUMN osm_way_parts TEXT;
  `,
  `
  UPDATE segment SET state = 'not_snapped', osm_way_id = NULL, osm_way_parts = NULL
  WHERE do_not_snap = 1 AND state = 'snap_outdated';
  `,
  `ALTER TABLE variant_segment ADD COLUMN reversed INTEGER NOT NULL DEFAULT 0;`,
  // --- Кэш троп: дорога района отдельно от подгруженной вне района ------------
  // for_editor = 1 — дорога подгружена вне района (при привязке или
  // заблаговременной загрузкой области), in_district = 1 — входит в снимок
  // района. Дорога может быть и тем и другим; очистка «вне района» удаляет
  // только строки с in_district = 0. Раньше признака района не было: строки
  // for_editor = 1 с bbox внутри загруженного района считаем дорогами района.
  `
  ALTER TABLE osm_way ADD COLUMN in_district INTEGER NOT NULL DEFAULT 0;
  UPDATE osm_way SET in_district = 1 WHERE for_editor = 0;
  UPDATE osm_way SET in_district = 1
  WHERE for_editor = 1 AND id IN (
    SELECT r.id FROM osm_way_rtree r, osm_meta m
    WHERE m.id = 1 AND m.loaded = 1 AND m.district IS NOT NULL
      AND r.min_lng <= json_extract(m.district, '$.maxLng') AND r.max_lng >= json_extract(m.district, '$.minLng')
      AND r.min_lat <= json_extract(m.district, '$.maxLat') AND r.max_lat >= json_extract(m.district, '$.minLat')
  );
  `,
  // --- Резервная копия (ФТ-14) --------------------------------------------------
  // backup_reminder_days — через сколько дней без копии напоминать в списке
  // маршрутов (0 — не напоминать). last_backup_* — последняя копия, сохранённая
  // пользователем с этого компьютера; копия их не переносит.
  `
  ALTER TABLE settings ADD COLUMN backup_reminder_days INTEGER NOT NULL DEFAULT 7;
  ALTER TABLE settings ADD COLUMN last_backup_at TEXT;
  ALTER TABLE settings ADD COLUMN last_backup_path TEXT;
  ALTER TABLE settings ADD COLUMN last_backup_bytes INTEGER;
  `,
  // --- Необязательный пароль (ФТ-12) -------------------------------------------
  // password_disabled = 1 — пользователь выбрал работу без пароля (при первом
  // запуске или в настройках): приложение открывается сразу. Пока пароля нет и
  // выбор не сделан (password_hash IS NULL, password_disabled = 0), запуск
  // начинается с экрана A1. Заданный пароль важнее флага. Флаг относится к
  // компьютеру, как и сам пароль: копия его не переносит.
  `ALTER TABLE settings ADD COLUMN password_disabled INTEGER NOT NULL DEFAULT 0;`,
  // --- Выравнивание архивного трека (ФТ-10, макет R1) ----------------------------
  // aligned_at — когда трек выровнен: в сравнении сохранены сдвиг, правка точек
  // или притягивание, либо пользователь отметил трек вручную. NULL — не выровнен.
  // Фильтр «Выровнены» в архиве по годам и подпись трека берутся отсюда.
  `ALTER TABLE route ADD COLUMN aligned_at TEXT;`
]

/** Версия схемы, до которой runMigrations поднимает базу. */
export const SCHEMA_VERSION = MIGRATIONS.length

/**
 * Применяет неприменённые миграции. Безопасно вызывать при каждом запуске.
 * target — только для тестов: база старой версии, как у копии из прошлого выпуска.
 */
export function runMigrations(db: Database.Database, target = SCHEMA_VERSION): void {
  const current = db.pragma('user_version', { simple: true }) as number

  for (let version = current; version < target; version++) {
    const apply = db.transaction(() => {
      db.exec(MIGRATIONS[version])
      db.pragma(`user_version = ${version + 1}`)
    })
    apply()
  }
}
