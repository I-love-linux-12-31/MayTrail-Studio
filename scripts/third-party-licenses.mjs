// Состав сборки и тексты лицензий сторонних компонентов для раздела
// «О программе» (src/shared/thirdPartyLicenses.json).
//
// Запуск: npm run licenses — после обновления зависимостей. Что входит:
//  * Electron — среда выполнения (Chromium и Node.js — в файлах
//    LICENSE.electron.txt и LICENSES.chromium.html, их кладёт рядом с
//    программой electron-builder);
//  * библиотеки, которые Vite встраивает в интерфейс (RENDERER_PACKAGES);
//  * иконки Lucide — контуры скопированы в src/renderer/src/components/Icon.tsx,
//    текст лицензии лежит в scripts/third-party/lucide-LICENSE.txt;
//  * better-sqlite3 со встроенным SQLite и всё дерево его зависимостей, которое
//    electron-builder упаковывает в app.asar (npm ls --omit=dev).
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const modules = join(root, 'node_modules')
const output = join(root, 'src/shared/thirdPartyLicenses.json')

/** Встраиваются в интерфейс сборкой Vite (проверено по out/renderer). */
const RENDERER_PACKAGES = ['react', 'react-dom', 'scheduler', 'leaflet']

/** Сайт проекта, если в package.json устаревший адрес или его нет. */
const HOMEPAGES = {
  electron: 'https://www.electronjs.org/',
  react: 'https://react.dev/',
  'react-dom': 'https://react.dev/',
  scheduler: 'https://react.dev/',
  'better-sqlite3': 'https://github.com/WiseLibs/better-sqlite3'
}

/** Для пакетов с выбором лицензии берём MIT — её файл. */
const LICENSE_FILES = { rc: 'LICENSE.MIT' }

/** dir — каталог пакета; по умолчанию node_modules/<name> верхнего уровня. */
function readPackage(name, dir = join(modules, name)) {
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  const file = LICENSE_FILES[name] ?? readdirSync(dir).find(f => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(f))
  if (!file) throw new Error(`У пакета ${name} нет файла лицензии`)
  return {
    name,
    version: pkg.version,
    license: typeof pkg.license === 'string' ? pkg.license : pkg.license?.type ?? 'см. текст',
    url: HOMEPAGES[name] ?? homepage(pkg),
    text: readFileSync(join(dir, file), 'utf8').trim()
  }
}

function homepage(pkg) {
  const raw = pkg.homepage ?? (typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url) ?? ''
  const github = /^github:/.test(raw) ? `https://github.com/${raw.slice(7)}` : /^[\w-]+\/[\w.-]+$/.test(raw) ? `https://github.com/${raw}` : raw
  return github.replace(/^git\+/, '').replace(/^git:\/\//, 'https://').replace(/^http:\/\//, 'https://')
    .replace(/^ssh:\/\/git@/, 'https://').replace(/\.git$/, '').replace(/#readme$/, '')
}

/**
 * Дерево зависимостей better-sqlite3, которое попадает в app.asar. Каталоги
 * берутся из npm ls: у вложенных пакетов (node-abi/node_modules/semver) версия
 * другая, чем на верхнем уровне node_modules, где лежат зависимости разработки.
 */
function productionPackages() {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const lines = execFileSync(npm, ['ls', '--omit=dev', '--all', '--parseable'], { cwd: root, encoding: 'utf8', shell: process.platform === 'win32' })
  return lines.split(/\r?\n/).filter(Boolean)
    .filter(dir => !relative(modules, dir).startsWith('..'))
    .map(dir => ({ name: relative(modules, dir).split(/[\\/]node_modules[\\/]/).at(-1).replaceAll('\\', '/'), dir }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

const sqliteVersion = readFileSync(join(modules, 'better-sqlite3/deps/sqlite3/sqlite3.h'), 'utf8')
  .match(/#define SQLITE_VERSION\s+"([^"]+)"/)[1]
const dependencies = productionPackages().filter(({ name }) => name !== 'better-sqlite3')

const groups = [
  {
    title: 'Среда выполнения',
    note: 'Chromium и Node.js входят в Electron; их лицензии — в файлах LICENSE.electron.txt и LICENSES.chromium.html в папке программы.',
    components: [readPackage('electron')]
  },
  {
    title: 'Интерфейс и карта',
    components: [
      ...RENDERER_PACKAGES.map(name => readPackage(name)),
      {
        name: 'Lucide',
        version: '',
        license: 'ISC',
        url: 'https://lucide.dev/',
        text: readFileSync(join(root, 'scripts/third-party/lucide-LICENSE.txt'), 'utf8').trim()
      }
    ]
  },
  {
    title: 'Хранение данных',
    components: [
      readPackage('better-sqlite3'),
      {
        name: 'SQLite',
        version: sqliteVersion,
        license: 'Public Domain',
        url: 'https://www.sqlite.org/copyright.html',
        text: 'SQLite встроен в better-sqlite3. Авторы передали SQLite в общественное достояние (public domain): ' +
          'код можно свободно использовать, изменять и распространять. Подробнее: https://www.sqlite.org/copyright.html'
      }
    ]
  },
  {
    title: 'Зависимости better-sqlite3',
    note: 'Входят в установочный пакет вместе с better-sqlite3.',
    components: dependencies.map(({ name, dir }) => readPackage(name, dir))
  }
]

writeFileSync(output, JSON.stringify({ groups }, null, 2) + '\n')
const count = groups.reduce((sum, group) => sum + group.components.length, 0)
console.log(`${relative(root, output)}: ${count} компонентов`)
