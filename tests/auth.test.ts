import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { closeDatabase } from '../src/main/database'
import { getSettings, updateSettings } from '../src/main/repository/settings'
import { hashPassword, verifyPassword } from '../src/main/auth/password'
import {
  assertUnlocked,
  changePassword,
  createPassword,
  disablePassword,
  getAuthStatus,
  isUnlocked,
  lock,
  login,
  resetSessionForTests,
  skipPassword
} from '../src/main/auth/session'

const SETUP = { hasPassword: false, setupRequired: true, unlocked: false }
const OPEN = { hasPassword: false, setupRequired: false, unlocked: true }

async function withTestDatabase(test: () => Promise<void>): Promise<void> {
  const userData = mkdtempSync(join(tmpdir(), 'maytrail-auth-test-'))
  try {
    app.setPath('userData', userData)
    resetSessionForTests()
    await test()
  } finally {
    closeDatabase()
    rmSync(userData, { recursive: true, force: true })
  }
}

async function testPasswordHash(): Promise<void> {
  const first = await hashPassword('пароль-1')
  const second = await hashPassword('пароль-1')
  assert.notEqual(first.salt, second.salt, 'Соль у каждого хэша своя')
  assert.notEqual(first.hash, second.hash, 'Одинаковые пароли дают разные хэши')
  assert.ok(first.hash.startsWith('scrypt$'), 'Параметры scrypt записаны в хэш')
  assert.ok(!first.hash.includes('пароль'), 'Пароль не попадает в хэш открытым текстом')
  assert.equal(await verifyPassword('пароль-1', first), true)
  assert.equal(await verifyPassword('пароль-2', first), false)
  // Один и тот же пароль в разных формах Юникода (й как одна буква и как и + ˘).
  const composed = await hashPassword('мой-ключ')
  assert.equal(await verifyPassword('мой-ключ'.normalize('NFD'), composed), true, 'Пароль сравнивается в NFC')
}

async function testFirstLaunchAndLogin(): Promise<void> {
  assert.deepEqual(getAuthStatus(), SETUP, 'Первый запуск: пароля нет, выбор не сделан')
  assert.deepEqual(await login('что-угодно'), { ok: false, error: 'no_password' })
  assert.throws(() => assertUnlocked(), /заблокировано/, 'До входа данные недоступны')

  assert.deepEqual(await createPassword('12345'), { ok: false, error: 'too_short' })
  assert.deepEqual(await createPassword('x'.repeat(257)), { ok: false, error: 'too_long' })
  assert.deepEqual(getAuthStatus(), SETUP, 'Неподходящий пароль не сохраняется')

  assert.deepEqual(await createPassword('секрет1'), { ok: true })
  assert.deepEqual(getAuthStatus(), { hasPassword: true, setupRequired: false, unlocked: true }, 'После создания пароля вход выполнен')
  const settings = getSettings()
  assert.ok(settings.passwordHash !== null && settings.passwordSalt !== null, 'Хэш и соль сохранены')
  assert.ok(!settings.passwordHash.includes('секрет1'), 'Пароль не хранится открытым текстом')
  assert.deepEqual(await createPassword('другой-пароль'), { ok: false, error: 'password_exists' })
  assert.deepEqual(await skipPassword(), { ok: false, error: 'password_exists' }, 'Отказаться от заданного пароля без него нельзя')

  lock()
  assert.equal(isUnlocked(), false, 'Блокировка закрывает доступ')
  assert.throws(() => assertUnlocked(), /заблокировано/)

  assert.deepEqual(await login('Секрет1'), { ok: false, error: 'wrong_password' }, 'Регистр букв важен')
  assert.equal(isUnlocked(), false, 'Неверный пароль не открывает доступ')

  // Параллельная проверка отклоняется, пока не закончилась первая.
  const first = login('секрет1')
  assert.deepEqual(await login('секрет1'), { ok: false, error: 'busy' })
  assert.deepEqual(await first, { ok: true })
  assert.equal(isUnlocked(), true)
  assert.doesNotThrow(() => assertUnlocked())
}

async function testChangePassword(): Promise<void> {
  assert.deepEqual(await createPassword('старый-пароль'), { ok: true })

  assert.deepEqual(await changePassword('не-тот', 'новый-пароль'), { ok: false, error: 'wrong_password' })
  assert.deepEqual(await changePassword('старый-пароль', '123'), { ok: false, error: 'too_short' })
  assert.deepEqual(await changePassword('старый-пароль', 'новый-пароль'), { ok: true })
  assert.equal(isUnlocked(), true, 'Смена пароля не блокирует приложение')

  lock()
  assert.throws(() => changePassword('новый-пароль', 'третий-пароль'), /заблокировано/, 'Смена пароля — только после входа')
  assert.deepEqual(await login('старый-пароль'), { ok: false, error: 'wrong_password' }, 'Старый пароль больше не подходит')
  assert.deepEqual(await login('новый-пароль'), { ok: true })
}

async function testWithoutPassword(): Promise<void> {
  // Первый запуск: «Продолжить без пароля».
  assert.deepEqual(await skipPassword(), { ok: true })
  assert.deepEqual(getAuthStatus(), OPEN, 'Без пароля данные открыты сразу')
  assert.equal(getSettings().passwordDisabled, true, 'Выбор сохранён в базе')
  assert.deepEqual(await skipPassword(), { ok: true }, 'Повторный отказ ничего не меняет')

  // Следующий запуск приложения: вход не нужен.
  resetSessionForTests()
  assert.deepEqual(getAuthStatus(), OPEN, 'После перезапуска экран входа не нужен')
  assert.doesNotThrow(() => assertUnlocked())
  lock()
  assert.doesNotThrow(() => assertUnlocked(), 'Без пароля блокировать нечем')
  assert.deepEqual(await login('что-угодно'), { ok: false, error: 'no_password' })
  assert.deepEqual(await changePassword('что-угодно', 'новый-пароль'), { ok: false, error: 'no_password' })
  assert.deepEqual(await disablePassword('что-угодно'), { ok: false, error: 'no_password' })

  // Пароль задан позже, в настройках.
  assert.deepEqual(await createPassword('123'), { ok: false, error: 'too_short' })
  assert.deepEqual(getAuthStatus(), OPEN, 'Неподходящий пароль не меняет режим')
  assert.deepEqual(await createPassword('позже-пароль'), { ok: true })
  assert.deepEqual(getAuthStatus(), { hasPassword: true, setupRequired: false, unlocked: true }, 'Пароль задан, работа продолжается')
  assert.equal(getSettings().passwordDisabled, false)
  resetSessionForTests()
  assert.deepEqual(getAuthStatus(), { hasPassword: true, setupRequired: false, unlocked: false }, 'При следующем запуске нужен пароль')
  assert.throws(() => assertUnlocked(), /заблокировано/)
  assert.deepEqual(await login('позже-пароль'), { ok: true })
}

async function testDisablePassword(): Promise<void> {
  assert.deepEqual(await createPassword('мой-пароль'), { ok: true })

  lock()
  assert.throws(() => disablePassword('мой-пароль'), /заблокировано/, 'Отключение пароля — только после входа')
  assert.deepEqual(await login('мой-пароль'), { ok: true })

  assert.deepEqual(await disablePassword('не-тот'), { ok: false, error: 'wrong_password' })
  assert.equal(getAuthStatus().hasPassword, true, 'Неверный текущий пароль не отключает пароль')

  assert.deepEqual(await disablePassword('мой-пароль'), { ok: true })
  assert.deepEqual(getAuthStatus(), OPEN)
  const settings = getSettings()
  assert.ok(settings.passwordHash === null && settings.passwordSalt === null, 'Хэш и соль удалены')

  resetSessionForTests()
  assert.deepEqual(getAuthStatus(), OPEN, 'После перезапуска вход не нужен')
  assert.doesNotThrow(() => assertUnlocked())
  assert.deepEqual(await login('мой-пароль'), { ok: false, error: 'no_password' }, 'Старый пароль больше не используется')

  // Заданный пароль важнее флага «без пароля», даже если флаг остался в базе.
  assert.deepEqual(await createPassword('снова-пароль'), { ok: true })
  updateSettings({ passwordDisabled: true })
  resetSessionForTests()
  assert.deepEqual(getAuthStatus(), { hasPassword: true, setupRequired: false, unlocked: false })
  assert.throws(() => assertUnlocked(), /заблокировано/)
}

async function main(): Promise<void> {
  await testPasswordHash()
  console.log('OK: хэш пароля — scrypt с солью, сравнение в NFC')
  await withTestDatabase(testFirstLaunchAndLogin)
  console.log('OK: первый запуск, вход, блокировка и параллельные попытки')
  await withTestDatabase(testChangePassword)
  console.log('OK: смена пароля требует входа и текущего пароля')
  await withTestDatabase(testWithoutPassword)
  console.log('OK: работа без пароля и пароль, заданный позже')
  await withTestDatabase(testDisablePassword)
  console.log('OK: отключение пароля требует входа и текущего пароля')
}

main().then(
  () => app.exit(0),
  (error: unknown) => {
    console.error(error)
    app.exit(1)
  }
)
