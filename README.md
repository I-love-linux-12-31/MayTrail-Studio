# Приложение для разработки маршрутов «Майской прогулки»

## Стек
* Electron 22.3.27 (Chromium 108, Node 16.17)
* React 18.3.1
* Leaflet 1.9.4
* SQLite - better-sqlite3 9.6.0 (SQLite 3.45.x)
* Сборка: TypeScript, electron-vite (Vite 8), electron-builder

## Целевые платформы
* Windows 7 SP1 x86/x64
* Windows 10 x64
* Linux x64 (32-битный Linux не поддерживается: Electron 22 под него не выпускается)

## Быстрый старт

Нужен Node.js 24 LTS (или 20.19+ / 22.12+).

```bash
npm ci
npm run dev
```

## Сборка установщиков

```bash
npm run dist:win:x64    # Windows, 64 бита
npm run dist:win:ia32   # Windows, 32 бита
npm run dist:linux      # Linux x64: AppImage, deb, rpm, tar.gz
```

Результат появляется в каталоге `release/`.

## Релизы

При публикации релиза на GitHub (тег `vX.Y.Z`) GitHub Actions собирает установщики для всех целевых платформ и прикрепляет их к релизу.

Подробности — в [инструкции по сборке](docs/BUILD.md).

## Интерфейс

Каркас экранов по макетам и вход по паролю — [docs/UI.md](docs/UI.md).

## Резервная копия

Сохранение и восстановление всех маршрутов, архива и настроек одним файлом — [docs/BACKUP.md](docs/BACKUP.md).
