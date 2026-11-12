import { deflateRawSync } from 'node:zlib'

// KMZ — это ZIP-архив с файлом doc.kml внутри (KML 2.2, ФТ-11). Внешних
// zip-зависимостей в проекте нет (JSZip в ТЗ «на обсуждении»), поэтому здесь
// минимальный писатель ZIP для ровно одного файла: локальный заголовок,
// deflate-данные из node:zlib, центральный каталог и запись EOCD.
// Такой архив открывается в QGIS и Google Earth.

const CRC32_POLYNOMIAL = 0xedb88320

// Таблица CRC-32 (IEEE 802.3, отражённый полином), считается один раз за модуль.
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let value = 0; value < 256; value++) {
    let entry = value
    for (let bit = 0; bit < 8; bit++) {
      entry = (entry & 1) !== 0 ? (entry >>> 1) ^ CRC32_POLYNOMIAL : entry >>> 1
    }
    table[value] = entry >>> 0
  }
  return table
})()

function crc32(data: Buffer): number {
  let crc = 0xffffffff
  for (let i = 0; i < data.length; i++) {
    crc = (crc >>> 8) ^ CRC32_TABLE[(crc ^ data[i]) & 0xff]
  }
  return (crc ^ 0xffffffff) >>> 0
}

/** Упаковывает KML в KMZ: ZIP-архив с единственным файлом doc.kml (deflate). */
export function createKmz(kml: string): Buffer {
  const name = Buffer.from('doc.kml', 'utf8')
  const content = Buffer.from(kml, 'utf8')
  const deflated = deflateRawSync(content)
  const checksum = crc32(content)
  const { dosTime, dosDate } = dosDateTime(new Date())

  const localHeader = Buffer.alloc(30)
  localHeader.writeUInt32LE(0x04034b50, 0) // сигнатура локального заголовка
  localHeader.writeUInt16LE(20, 4) // минимальная версия ZIP
  localHeader.writeUInt16LE(0, 6) // флаги
  localHeader.writeUInt16LE(8, 8) // метод: deflate
  localHeader.writeUInt16LE(dosTime, 10)
  localHeader.writeUInt16LE(dosDate, 12)
  localHeader.writeUInt32LE(checksum, 14)
  localHeader.writeUInt32LE(deflated.length, 18) // сжатый размер
  localHeader.writeUInt32LE(content.length, 22) // несжатый размер
  localHeader.writeUInt16LE(name.length, 26)
  localHeader.writeUInt16LE(0, 28) // длина extra-поля

  const centralHeader = Buffer.alloc(46)
  centralHeader.writeUInt32LE(0x02014b50, 0) // сигнатура записи каталога
  centralHeader.writeUInt16LE(20, 4) // версия автора
  centralHeader.writeUInt16LE(20, 6) // минимальная версия ZIP
  centralHeader.writeUInt16LE(0, 8) // флаги
  centralHeader.writeUInt16LE(8, 10) // метод: deflate
  centralHeader.writeUInt16LE(dosTime, 12)
  centralHeader.writeUInt16LE(dosDate, 14)
  centralHeader.writeUInt32LE(checksum, 16)
  centralHeader.writeUInt32LE(deflated.length, 20)
  centralHeader.writeUInt32LE(content.length, 24)
  centralHeader.writeUInt16LE(name.length, 28)
  centralHeader.writeUInt16LE(0, 30) // extra
  centralHeader.writeUInt16LE(0, 32) // комментарий
  centralHeader.writeUInt16LE(0, 34) // номер диска
  centralHeader.writeUInt16LE(0, 36) // внутренние атрибуты
  centralHeader.writeUInt32LE(0, 38) // внешние атрибуты
  centralHeader.writeUInt32LE(0, 42) // смещение локального заголовка

  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0) // сигнатура EOCD
  eocd.writeUInt16LE(0, 4) // номер диска
  eocd.writeUInt16LE(0, 6) // диск с каталогом
  eocd.writeUInt16LE(1, 8) // записей на этом диске
  eocd.writeUInt16LE(1, 10) // всего записей
  eocd.writeUInt32LE(centralHeader.length + name.length, 12) // размер каталога
  eocd.writeUInt32LE(localHeader.length + name.length + deflated.length, 16) // смещение каталога
  eocd.writeUInt16LE(0, 20) // длина комментария

  return Buffer.concat([localHeader, name, deflated, centralHeader, name, eocd])
}

/** Время и дата в формате DOS (границы: 1980–2107). */
function dosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear())
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2)
  return { dosTime, dosDate }
}
