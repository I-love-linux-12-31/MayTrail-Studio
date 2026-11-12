// Хэширование пароля входа (ФТ-12). В базе хранится только хэш scrypt и соль,
// сам пароль нигде не сохраняется. Параметры scrypt записаны в строку хэша,
// чтобы их можно было усилить позже, не ломая уже созданные пароли.

import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

/** Хэш и соль в том виде, в котором они лежат в settings (hex-строки). */
export interface StoredPassword {
  hash: string
  salt: string
}

interface ScryptParams {
  N: number
  r: number
  p: number
}

const HASH_PREFIX = 'scrypt'
const SALT_BYTES = 16
const KEY_BYTES = 32

// N = 2^14, r = 8 — рекомендованный минимум для интерактивного входа: проверка
// занимает десятки миллисекунд даже на слабом компьютере с Windows 7.
const CURRENT_PARAMS: ScryptParams = { N: 2 ** 14, r: 8, p: 1 }

// Границы параметров из базы: подменённый файл базы не должен заставить
// приложение считать хэш часами или съесть всю память.
const MAX_N = 2 ** 20
const MAX_R = 32
const MAX_P = 16

function deriveKey(password: string, salt: Buffer, params: ScryptParams, keyBytes: number): Promise<Buffer> {
  // Память scrypt ≈ 128 · N · r байт; запас вдвое сверх неё.
  const maxmem = 256 * params.N * params.r
  return new Promise((resolve, reject) => {
    // NFC: один и тот же пароль, набранный на разных системах, даёт одинаковые байты.
    scrypt(password.normalize('NFC'), salt, keyBytes, { ...params, maxmem }, (error, key) => {
      if (error) reject(error)
      else resolve(key)
    })
  })
}

/** Хэш нового пароля со случайной солью. */
export async function hashPassword(password: string): Promise<StoredPassword> {
  const salt = randomBytes(SALT_BYTES)
  const key = await deriveKey(password, salt, CURRENT_PARAMS, KEY_BYTES)
  const { N, r, p } = CURRENT_PARAMS
  return {
    hash: [HASH_PREFIX, N, r, p, key.toString('hex')].join('$'),
    salt: salt.toString('hex')
  }
}

/** Сравнивает пароль с сохранённым хэшем за постоянное время. */
export async function verifyPassword(password: string, stored: StoredPassword): Promise<boolean> {
  const parsed = parseHash(stored.hash)
  const salt = Buffer.from(stored.salt, 'hex')
  if (salt.length === 0) throw new Error('Повреждена соль пароля в базе')
  const key = await deriveKey(password, salt, parsed.params, parsed.key.length)
  return timingSafeEqual(key, parsed.key)
}

function parseHash(hash: string): { params: ScryptParams; key: Buffer } {
  const parts = hash.split('$')
  if (parts.length !== 5 || parts[0] !== HASH_PREFIX) {
    throw new Error('Неизвестный формат хэша пароля в базе')
  }
  const [N, r, p] = parts.slice(1, 4).map(Number)
  const validN = Number.isInteger(N) && N > 1 && N <= MAX_N && (N & (N - 1)) === 0
  const validR = Number.isInteger(r) && r >= 1 && r <= MAX_R
  const validP = Number.isInteger(p) && p >= 1 && p <= MAX_P
  const key = Buffer.from(parts[4], 'hex')
  if (!validN || !validR || !validP || key.length < 16) {
    throw new Error('Повреждён хэш пароля в базе')
  }
  return { params: { N, r, p }, key }
}
