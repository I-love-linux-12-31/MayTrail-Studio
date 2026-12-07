# Сборка MayTrail Studio

Инструкция для разработчиков: как запустить приложение из исходников, собрать установщики и выпустить релиз.

## 1. Что нужно установить

| Инструмент | Версия | Зачем |
|---|---|---|
| [Node.js](https://nodejs.org/) | 24 LTS (см. `.nvmrc`); подойдёт 20.19+ или 22.12+ | инструменты сборки |
| npm | идёт вместе с Node.js | зависимости |
| Git | любая актуальная | исходный код |

Для сборки `.rpm` нужен `rpmbuild`: `sudo dnf install rpm-build` (Fedora) или `sudo apt install rpm` (Ubuntu/Debian). Остальные Linux-пакеты собираются без него.

Компилятор C++ и Python **не нужны**: модуль SQLite (`better-sqlite3`) скачивается уже собранным под Electron 22. Они понадобятся только если готовый бинарник недоступен (нет интернета, экзотическая платформа) — тогда нужны Python 3 и Visual Studio Build Tools (Windows) или `gcc`/`make` (Linux).

Node.js нужен только для сборки. В готовом приложении работает свой Node 16.17 из Electron 22, ставить его пользователю не надо.

## 2. Запуск из исходников

```bash
git clone https://github.com/I-love-linux-12-31/MayTrail-Studio.git
cd MayTrail-Studio
npm ci
npm run dev
```

`npm ci` ставит зависимости строго по `package-lock.json` и скачивает Electron 22.3.27 и `better-sqlite3` под него. `npm run dev` открывает окно приложения; правки интерфейса применяются на лету, правки `src/main` и `src/preload` перезапускают приложение.

Данные приложения (файл `maytrail.sqlite`) лежат в каталоге пользователя:

- Windows: `%APPDATA%\MayTrail Studio\`
- Linux: `~/.config/MayTrail Studio/`

## 3. Команды

| Команда | Что делает |
|---|---|
| `npm run dev` | запуск в режиме разработки |
| `npm run typecheck` | проверка типов TypeScript |
| `npm run build` | проверка типов + сборка в `out/` |
| `npm run preview` | запуск собранного `out/` без dev-сервера |
| `npm run dist:win:x64` | установщик для 64-битной Windows |
| `npm run dist:win:ia32` | установщик для 32-битной Windows |
| `npm run dist:linux` | пакеты для Linux x64: AppImage, deb, rpm, tar.gz |
| `npm run dist:linux:rpm` | только rpm-пакет для Linux x64 |
| `npm run dist:dir` | распакованное приложение без установщика (для быстрой проверки) |
| `npm run licenses` | обновить список сторонних компонентов и их лицензий (`src/shared/thirdPartyLicenses.json`) |

## 4. Сборка установщиков

Каждая команда `dist:*` сама запускает `npm run build`, затем упаковывает приложение через electron-builder. Результат — в каталоге `release/`:

| Платформа | Файл |
|---|---|
| Windows 7 SP1 и новее, 64 бита | `MayTrail-Studio-<версия>-win-x64-setup.exe` |
| Windows 7 SP1 и новее, 32 бита | `MayTrail-Studio-<версия>-win-ia32-setup.exe` |
| Linux x64 | `MayTrail-Studio-<версия>-linux-x86_64.AppImage`, `maytrail-studio_<версия>_amd64.deb`, `maytrail-studio-<версия>.x86_64.rpm`, `MayTrail-Studio-<версия>-linux-x64.tar.gz` |

Установщики Windows удобнее собирать на Windows. Linux-пакеты собираются на Linux. Сборка Windows-установщика на Linux тоже работает, но electron-builder может попросить установить Wine. Проще всего собирать всё сразу через GitHub Actions (раздел 6).

**Важно после сборки под другую архитектуру.** Перед упаковкой electron-builder пересобирает модуль SQLite прямо в `node_modules` под целевую платформу. После `dist:win:ia32` или сборки Windows на Linux команда `npm run dev` упадёт с ошибкой `NODE_MODULE_VERSION` или `not a valid Win32 application`. Чтобы вернуть модуль под свою систему, выполните:

```bash
npx electron-builder install-app-deps
```

rpm-пакет ставится так же, как deb: в `/opt/MayTrail Studio/` с ярлыком в меню приложений. Установка: `sudo dnf install ./maytrail-studio-<версия>.x86_64.rpm`.

### Логотип и иконки

Всё лежит в каталоге `build/`:

| Файл | Где используется |
|---|---|
| `build/icon.svg` | исходник логотипа, из него получены все остальные файлы |
| `build/icon.ico` | Windows: иконка exe, ярлыков на рабочем столе и в «Пуске», окна и панели задач (16–256 px) |
| `build/icons/<N>x<N>.png` | Linux: иконка в .desktop-ярлыке deb/rpm/AppImage (16–512 px); `256x256.png` ещё и иконка окна (`src/main/index.ts`) |

После правки логотипа PNG пересоздаются из SVG (нужен Inkscape):

```bash
for s in 16 24 32 48 64 128 256 512; do inkscape build/icon.svg --export-type=png --export-width=$s --export-height=$s --export-filename=build/icons/${s}x${s}.png; done
```

`build/icon.ico` собирается из тех же PNG 16–256 px, например: `magick build/icons/{16x16,24x24,32x32,48x48,64x64,128x128,256x256}.png build/icon.ico`.

## 5. Ограничения платформы

Минимальная система по ТЗ — Windows 7 SP1. Отсюда жёсткие рамки:

- **Electron зафиксирован на 22.3.27.** Это последняя ветка, работающая на Windows 7/8/8.1. Не обновляйте Electron и не запускайте `npm audit fix --force`: он поднимет Electron до актуальной версии, и приложение перестанет запускаться на Windows 7. Предупреждения `npm audit` про Electron ожидаемы: у Electron 22 нет обновлений безопасности, поэтому приложение не открывает сторонние страницы (ТЗ, Р-9).
- **Интерфейс работает в Chromium 108.** Vite собирает код под `chrome108`, а TypeScript разрешает только API до ES2022. Не используйте CSS nesting (нужен Chrome 112), `Array.prototype.toSorted` (Chrome 110) и другие возможности новее Chrome 108. Перед добавлением библиотеки проверьте, что она работает в Chromium 108.
- **Основной процесс работает на Node 16.17.** В нём нет глобального `fetch`. Для HTTP-запросов используйте `net.request` из Electron или модуль `https`.
- **32-битного Linux нет.** Electron перестал выпускать сборки linux-ia32 начиная с версии 19, поэтому для Linux собирается только x64.
- **Лицензии сторонних компонентов.** Раздел «О программе» показывает состав сборки и тексты лицензий из `src/shared/thirdPartyLicenses.json`. После добавления, удаления или обновления зависимостей запустите `npm run licenses` и закоммитьте файл. Скрипт `scripts/third-party-licenses.mjs` берёт Electron, библиотеки интерфейса (список `RENDERER_PACKAGES` — пополните его, если в интерфейс добавится библиотека), иконки Lucide (`scripts/third-party/lucide-LICENSE.txt`) и всё дерево зависимостей better-sqlite3, которое попадает в `app.asar`.
- **TLS на Windows 7.** Chromium 108 проверяет сертификаты системным верификатором, а хранилище корней Windows 7 SP1 устарело. Поэтому `src/main/index.ts` включает встроенный верификатор Chromium (`--enable-features=ChromeRootStoreUsed` на Windows до app ready) — якоря доверия зашиты в бинарник Electron.

## 6. Автоматическая сборка релизов (GitHub Actions)

Workflow `.github/workflows/release.yml` собирает установщики параллельно на трёх машинах: Windows x64, Windows x86 (32 бита), Linux x64 (AppImage, deb, rpm, tar.gz). Готовые файлы прикрепляются к релизу.

### Как выпустить релиз

1. Убедитесь, что нужные изменения влиты в ветку, из которой выпускаете релиз (обычно `main`).
2. GitHub → **Releases** → **Draft a new release**.
3. В **Choose a tag** введите новый тег в формате `vX.Y.Z`, например `v0.2.0`, и выберите ветку.
4. Заполните описание и нажмите **Publish release**.

То же из терминала:

```bash
gh release create v0.2.0 --target main --generate-notes
```

После публикации на вкладке **Actions** запускается workflow **Release**. Через 10–15 минут установщики появляются в разделе **Assets** релиза.

Версию приложения берёт из тега: `v0.2.0` превращается в `0.2.0` и попадает в свойства программы и в имена файлов. Если тег не похож на `X.Y.Z`, сборка остановится с ошибкой. Пре-релизы (флажок **Set as a pre-release**) собираются так же. Черновики (draft) сборку не запускают, она начнётся в момент публикации.

### Проверочная сборка без релиза

**Actions** → **Release** → **Run workflow**: собираются те же пакеты. Их можно скачать внизу страницы запуска, в разделе **Artifacts**. К релизам они не прикрепляются.

### Если сборка упала

Откройте запуск на вкладке **Actions**: каждая платформа — отдельная задача, остальные доделываются. Исправив причину, перезапустите упавшую задачу кнопкой **Re-run failed jobs**: файлы загружаются с перезаписью, повторный запуск безопасен.

## 7. Как устроен проект

```
.github/workflows/release.yml  автосборка релизов
build/                         логотип и иконки для установщиков и окна
docs/                          документация
src/
  main/                        основной процесс Electron: окно, IPC, SQLite
    index.ts
    database.ts
  preload/                     мост между основным процессом и интерфейсом (contextBridge)
    index.ts
  renderer/                    интерфейс: React 18 + Leaflet
    index.html                 в том числе Content-Security-Policy
    src/
      main.tsx
      App.tsx
      components/MapView.tsx
      styles.css
  shared/                      общие типы и имена IPC-каналов для всех трёх частей
    ipc.ts
electron.vite.config.ts        сборка main / preload / renderer (electron-vite, Vite 8)
electron-builder.yml           упаковка установщиков
tsconfig.node.json             типы для main и preload (Node)
tsconfig.web.json              типы для интерфейса (браузер)
.prebuild-installrc            скачивание better-sqlite3 под Electron, а не под системный Node
.nvmrc                         версия Node.js для сборки
```

Безопасность: интерфейс работает с `contextIsolation` и `sandbox`, без доступа к Node.js. Всё, что касается диска и базы, делает основной процесс, а интерфейс вызывает его через `window.maytrail` (см. `src/shared/ipc.ts`). Переходы на внешние сайты внутри окна запрещены, ссылки открываются в системном браузере.

Зависимости: в `dependencies` лежит только то, что нужно основному процессу во время работы (`better-sqlite3`). React, Leaflet и прочие библиотеки интерфейса стоят в `devDependencies`, потому что Vite вшивает их в бандл и в установщик отдельно они не попадают. Новую библиотеку для интерфейса ставьте через `npm install -D`, для основного процесса — через `npm install`.

## 8. Частые проблемы

**`...was compiled against a different Node.js version using NODE_MODULE_VERSION ...`.** Модуль SQLite собран не под Electron 22 (ABI 110). Выполните `npx electron-builder install-app-deps`.

**Обновили версию Electron или better-sqlite3.** Не делайте этого без причины (раздел 5). Если всё же пришлось, синхронизируйте `target` в `.prebuild-installrc` с версией Electron и одобрите install-скрипты новой версии: `npm approve-scripts electron better-sqlite3`. Записи `allowScripts` в `package.json` привязаны к конкретной версии.

**Windows: SmartScreen предупреждает при запуске установщика.** Установщик не подписан. Нажмите **Подробнее** → **Выполнить в любом случае**.

**Linux: AppImage не запускается.** Нужна библиотека FUSE 2 (`sudo apt install libfuse2` или `sudo dnf install fuse-libs`). Другой вариант — запуск с ключом `--appimage-extract-and-run`.

**Linux: из tar.gz приложение падает с ошибкой про `chrome-sandbox`.** В дистрибутиве ограничены user namespaces (например, Ubuntu 24.04). Поставьте deb-пакет: он устанавливает профиль AppArmor. Или запускайте с ключом `--no-sandbox`.

**Linux: `dist:linux` падает с `Need executable 'rpmbuild' to convert dir to rpm`.** Не установлен `rpmbuild` (раздел 1). Если rpm не нужен, соберите остальные пакеты: `npx electron-builder --linux AppImage deb tar.gz --x64`.
