# База данных MayTrail Studio

Описывает схему SQLite, способ хранения данных и слой доступа к базе. Актуально для
схемы из `src/main/schema.ts` и репозиториев из `src/main/repository/`.

## 1. Где лежит база

SQLite через [better-sqlite3](https://github.com/WiseLibs/better-sqlite3) 9.6.0
(SQLite 3.45.x). Файл базы — `maytrail.sqlite` в каталоге данных приложения
(`app.getPath('userData')`):

- Windows: `%APPDATA%\MayTrail Studio\`
- Linux: `~/.config/MayTrail Studio/`

При запуске `src/main/database.ts` открывает файл, включает два прагмы и применяет
миграции:

```ts
db.pragma('journal_mode = WAL')      // меньше блокировок чтения/записи
db.pragma('foreign_keys = ON')       // внешние ключи и ON DELETE CASCADE
runMigrations(db)
```

База используется только основным процессом Electron. Интерфейс (renderer) работает
в песочнице и получает данные через IPC, а не напрямую из SQLite.

## 2. Миграции

Схема — это массив `MIGRATIONS` в `src/main/schema.ts`, каждый элемент — одна
«версия» базы. Номер применённой версии хранится в `PRAGMA user_version`. При
запуске `runMigrations` выполняет все элементы с индексами от текущей версии до
конца, каждую в отдельной транзакции, и поднимает `user_version`.

Правила:

- **Уже применённые миграции менять нельзя** — иначе база существующих пользователей
  разойдётся со схемой.
- Любое изменение схемы добавляется **новым элементом массива**.

## 3. Соглашения

- **Геометрия** — текст GeoJSON. Линии (`segment.geometry`, `osm_way.geometry`) —
  `LineString`, координаты в порядке `[lng, lat]` (стандарт GeoJSON, совпадает с
  Leaflet и Turf.js). Точки (`node`) хранятся скалярными `lat`/`lng`.
- **Boolean** — `INTEGER 0/1`: в SQLite нет булева типа.
- **Даты/время** — `TEXT` в формате `datetime('now')` (UTC). Поля `created_at` и
  `updated_at` обновляются в коде, `updated_at` — при каждой правке.
- **RTree** — виртуальные таблицы `*_rtree` хранят прямоугольник (bbox) объекта и
  служат пространственным индексом. Внешние ключи на виртуальные таблицы не
  действуют, поэтому bbox вставляется и удаляется вручную в репозитории (см. §6).
- **Длины** — метры, `REAL`, могут быть `NULL` (ещё не рассчитаны). Кэш `length_m`
  пересчитывается после правки геометрии (ФТ-07).

## 4. Таблицы

### `settings` — настройки (ФТ-12, ФТ-13)

Одна строка, `id = 1` (единственная разрешённая — `CHECK (id = 1)`).

| Колонка | Тип | Назначение |
|---|---|---|
| `id` | INTEGER PK | всегда 1 |
| `speed_asphalt` / `speed_ground` / `speed_trail` / `speed_unknown` | REAL | скорости по типам покрытия, км/ч |
| `snap_tolerance_m` | REAL | допуск привязки к тропам, м (по умолч. 25) |
| `suggest_resnap` | INTEGER 0/1 | предлагать перепривязку после сдвига узла |
| `align_tolerance_m` | REAL | допуск выравнивания архива, м (по умолч. 30) |
| `district_min_lat` … `district_max_lng` | REAL | границы района для выгрузки OSM |
| `tile_cache_limit_mb` | INTEGER | лимит кэша подложек, МБ (по умолч. 2048 = 2 ГБ; 0 — без ограничения) |
| `auto_fallback_osm` | INTEGER 0/1 | авто-переключение на OSM при недоступности подложки (5.3 ТЗ; по умолч. 1) |
| `backup_reminder_days` | INTEGER | напоминание о резервной копии, дней (по умолч. 7; 0 — не напоминать) |
| `last_backup_at`, `last_backup_path`, `last_backup_bytes` | TEXT / TEXT / INTEGER NULL | последняя копия, сохранённая с этого компьютера (ФТ-14) |
| `password_hash`, `password_salt` | TEXT | пароль входа (ФТ-12), `NULL` — пароль не задан |
| `password_disabled` | INTEGER 0/1 | 1 — пользователь выбрал работу без пароля; 0 при пустом пароле — первый запуск, выбор не сделан. Заданный пароль важнее флага (миграция v11) |

Колонка `yandex_api_key` (миграция v2) удалена в миграции v3 вместе со слоем
«Яндекс (схема)» — ключ больше не нужен ни одному слою.

Колонки резервной копии добавлены миграцией v10. Пароль, `password_disabled`
и `last_backup_*` относятся к компьютеру: в резервную копию они не попадают и при
восстановлении не меняются (`docs/BACKUP.md`).

### `route` — маршрут

Маршрут и архивные треки прошлых лет (архив отличает `is_archive`).

| Колонка | Тип | Назначение |
|---|---|---|
| `id` | INTEGER PK AUTOINCREMENT | |
| `name` | TEXT | название |
| `year` | INTEGER | год (у архива — год трека) |
| `is_archive` | INTEGER 0/1 | архивный маршрут (ФТ-09) |
| `do_not_snap` | INTEGER 0/1 | «не привязывать» для всего маршрута (ФТ-06) |
| `aligned_at` | TEXT NULL | когда архивный трек выровнен (ФТ-10): сохранён сдвиг, правка точек или притягивание в сравнении, либо трек отмечен вручную; NULL — не выровнен. Фильтр «Выровнены» в архиве |
| `created_at`, `updated_at` | TEXT | |

### `node` — узел (ФТ-03)

Точка, где варианты расходятся или сходятся. Один узел — одна координата.

| Колонка | Тип | Назначение |
|---|---|---|
| `id` | INTEGER PK AUTOINCREMENT | |
| `route_id` | INTEGER FK → `route.id` ON DELETE CASCADE | |
| `lat`, `lng` | REAL | координаты |

Индекс: `idx_node_route (route_id)`.

### `segment` — участок (ФТ-02, ФТ-06)

Линия между двумя узлами.

| Колонка | Тип | Назначение |
|---|---|---|
| `id` | INTEGER PK AUTOINCREMENT | |
| `route_id` | INTEGER FK → `route.id` CASCADE | |
| `start_node_id`, `end_node_id` | INTEGER FK → `node.id` CASCADE | концы участка |
| `geometry` | TEXT | GeoJSON `LineString` |
| `length_m` | REAL NULL | длина в метрах (ФТ-07) |
| `do_not_snap` | INTEGER 0/1 | «не привязывать» для участка |
| `osm_way_id` | TEXT NULL | идентификатор дороги, выбранной при привязке |
| `state` | TEXT CHECK | `snapped` / `not_snapped` / `snap_outdated` / `not_matched` |
| `created_at`, `updated_at` | TEXT | |

Индексы: `idx_segment_route`, `idx_segment_start`, `idx_segment_end`.
Пространственный индекс — виртуальная таблица `segment_rtree(id, min_lng, max_lng,
min_lat, max_lat)`, bbox участка. Используется для поиска соседних участков других
маршрутов (ФТ-10).

### `segment_surface` — фрагмент покрытия (ФТ-08)

У участка может быть несколько типов покрытия; `from_m`/`to_m` — от-метки в метрах
от начала участка.

| Колонка | Тип | Назначение |
|---|---|---|
| `id` | INTEGER PK AUTOINCREMENT | |
| `segment_id` | INTEGER FK → `segment.id` CASCADE | |
| `from_m`, `to_m` | REAL | границы фрагмента |
| `surface` | TEXT CHECK | `asphalt` / `ground` / `trail` / `unknown` |
| `source` | TEXT CHECK | `osm` (из OSM) / `manual` (вручную; не сбрасывается при обновлении OSM) |

Индекс: `idx_segment_surface_segment (segment_id)`.

### `variant` — вариант маршрута (ФТ-04, ФТ-05)

Упорядоченный список участков. Статусы: `draft` / `approved` / `archived`.

| Колонка | Тип | Назначение |
|---|---|---|
| `id` | INTEGER PK AUTOINCREMENT | |
| `route_id` | INTEGER FK → `route.id` CASCADE | |
| `name` | TEXT NULL | название варианта |
| `status` | TEXT CHECK | `draft` / `approved` / `archived` |
| `created_at`, `updated_at` | TEXT | |

Индекс: `idx_variant_route (route_id)`.
Частичный уникальный индекс `idx_variant_single_approved ON variant (route_id)
WHERE status = 'approved'` гарантирует «один утверждённый вариант на маршрут»
(ФТ-05) на уровне базы.

### `variant_segment` — участки варианта

Связка многие-ко-многим `variant` ↔ `segment` с порядком.

| Колонка | Тип | Назначение |
|---|---|---|
| `variant_id` | INTEGER FK → `variant.id` CASCADE | часть PK |
| `segment_id` | INTEGER FK → `segment.id` CASCADE | часть PK |
| `position` | INTEGER | порядок от 0 |
| `reversed` | INTEGER | направление обхода при неоднозначных концах, 1 — от конца участка к началу |

`PRIMARY KEY (variant_id, segment_id)`, `UNIQUE (variant_id, position)` — участок
входит в вариант один раз, позиции уникальны.

### `osm_way` — дорога/тропа OSM (ФТ-06, ФТ-08, ФТ-13)

Локальный кэш выгрузки Overpass по району.

| Колонка | Тип | Назначение |
|---|---|---|
| `id` | INTEGER PK | внутренний id |
| `osm_id` | TEXT | идентификатор объекта OSM |
| `geometry` | TEXT | GeoJSON `LineString` |
| `tags` | TEXT | сырые теги OSM (JSON), чтобы перемапить покрытие без повторной выгрузки |
| `surface` | TEXT CHECK | тип покрытия, по умолч. `unknown` |
| `for_editor` | INTEGER 0/1 | подгружена вне района: при привязке или заблаговременной загрузкой области |
| `in_district` | INTEGER 0/1 | входит в снимок района; у дороги на границе района выставлены оба признака |

Индекс: `idx_osm_way_osm_id (osm_id)`.
Обновление района удаляет строки с `for_editor = 0`; очистка «вне района» —
строки с `in_district = 0` (см. `docs/OFFLINE.md`).
Пространственный индекс — `osm_way_rtree(id, min_lng, max_lng, min_lat, max_lat)`
для поиска в пределах допуска привязки (ФТ-06).

### `osm_meta` — статус данных OSM (ФТ-13)

Одна строка, `id = 1`: загружены ли данные по району и когда.

| Колонка | Тип | Назначение |
|---|---|---|
| `id` | INTEGER PK | всегда 1 |
| `loaded` | INTEGER 0/1 | данные загружены |
| `updated_at` | TEXT NULL | время последней выгрузки |
| `district` | TEXT NULL | границы загруженного района в JSON |

### `osm_editor_cell` — проверенные ячейки вне района

Одна колонка `cell` (PK): `gx,gy` — ячейка 1/50°, загруженная целиком;
`fine:x,y` — ячейка 1/400° коридора участка. Для отмеченных ячеек привязка не
запрашивает сеть (`docs/OFFLINE.md`).

### `osm_download_part` — незавершённая загрузка

По одному ответу на часть района. При продолжении приложение запрашивает оставшиеся части. После загрузки последней части оно заменяет дороги и очищает промежуточные записи в одной транзакции.

### `tile` — кэш подложек (ФТ-15)

Файлы PNG/JPG лежат на диске, в БД — только метаданные для LRU-вытеснения и
ограничения объёма. В резервную копию тайлы не входят, как и данные OSM
(`osm_way`, `osm_meta`, `osm_editor_cell`, `osm_download_part`) — см. `docs/BACKUP.md`.

| Колонка | Тип | Назначение |
|---|---|---|
| `layer` | TEXT | слой подложки (`osm` / `google_sat` / `yandex_sat`), часть PK |
| `z`, `x`, `y` | INTEGER | номер тайла, часть PK |
| `ext` | TEXT | расширение файла, по умолч. `png` |
| `size_bytes` | INTEGER | размер файла в байтах |
| `accessed_at` | TEXT | время последнего обращения (для LRU) |

`PRIMARY KEY (layer, z, x, y)`. Индекс: `idx_tile_accessed (accessed_at)`.

## 5. Связи

```
route 1──* node
route 1──* segment          (start/end -> node)
segment 1──* segment_surface
route 1──* variant
variant *──* segment        (через variant_segment, с позицией)
segment 1──1 segment_rtree  (bbox, ведётся вручную)
osm_way 1──1 osm_way_rtree  (bbox, ведётся вручную)
settings 1 строка; osm_meta 1 строка
```

Удаление каскадное: удаление маршрута удаляет узлы, участки, покрытия и варианты;
удаление узла — прилегающие участки; удаление участка — фрагменты покрытия и записи
`variant_segment`; удаление варианта — его `variant_segment`. Единственное
исключение — записи RTree, которые внешние ключи не каскадируют (см. §6).

## 6. Слой доступа к БД

Репозитории лежат в `src/main/repository/` и сопоставляют строки таблиц (snake_case)
с типами доменной модели из `src/shared/model.ts` (camelCase). Имена функций
соответствуют операциям: `get*`, `list*`, `create*`, `update*`, `delete*`.

| Файл | Отвечает за |
|---|---|
| `settings.ts` | `settings` |
| `route.ts` | `route`, `node`, `segment`, `segment_surface` |
| `variant.ts` | `variant`, `variant_segment` |
| `osm.ts` | `osm_way`, `osm_meta` |
| `tile.ts` | `tile` |
| `helpers.ts` | маппинг значений и расчёт bbox |

Ключевые детали реализации:

- **Маппинг.** При чтении: `is_archive`/`do_not_snap`/`auto_fallback_osm` → `boolean`,
  `geometry`/`tags` → `JSON.parse`, перечисления проверяются `CHECK`-ом на уровне
  базы. При записи — обратно.
- **RTree вручную.** При вставке/обновлении участка или osm-объекта bbox считается
  из GeoJSON (`bboxOf`) и записывается в `*_rtree`; при удалении — удаляется из
  `*_rtree` вместе со строкой. `deleteRoute`/`deleteNode` перед каскадным удалением
  чистят `segment_rtree` всех затрагиваемых участков.
- **Транзакции.** Операции, изменяющие несколько таблиц (создание/удаление участка,
  утверждение варианта, замена данных OSM, замена списка участков), оборачиваются в
  `db.transaction(...)`.
- **Утверждение варианта.** `approveVariant` сначала переводит текущий утверждённый
  вариант в `draft`, затем ставит новый в `approved` — так не нарушается частичный
  уникальный индекс «один утверждённый на маршрут».
- **Пространственный поиск.** `findSegmentsInBounds` (ФТ-10) и `listOsmWaysInBounds`
  (ФТ-06) выбирают через `*_rtree` все объекты, чей bbox пересекается с заданным
  прямоугольником; точная проверка близости к линии — вне слоя доступа.

## 7. Пример использования

```ts
import { createRoute, createNode, createSegment, createVariant, setVariantSegments } from '../repository'

const route = createRoute({ name: 'Классика', year: 2027 })
const a = createNode(route.id, 56.83, 60.60)
const b = createNode(route.id, 56.84, 60.61)
const seg = createSegment({
  routeId: route.id,
  startNodeId: a.id,
  endNodeId: b.id,
  geometry: { type: 'LineString', coordinates: [[60.60, 56.83], [60.61, 56.84]] },
  lengthM: 1230
})
const variant = createVariant({ routeId: route.id, name: 'основной' })
setVariantSegments(variant.id, [seg.id])
```
