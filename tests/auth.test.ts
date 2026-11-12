import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { closeDatabase } from '../src/main/database'
import { getSettings } from '../src/main/repository/settings'
import { hashPassword, verifyPassword } from '../src/main/auth/password'
import {
  assertUnlocked,
  changePassword,
  createPassword,
  getAuthStatus,
  isUnlocked,
  lock,
  login,
  resetSessionForTests
} from '../src/main/auth/session'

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
  assert.deepEqual(getAuthStatus(), { hasPassword: false, unlocked: false }, 'Первый запуск: пароля нет')
  assert.deepEqual(await login('что-угодно'), { ok: false, error: 'no_password' })
  assert.throws(() => assertUnlocked(), /заблокировано/, 'До входа данные недоступны')

  assert.deepEqual(await createPassword('12345'), { ok: false, error: 'too_short' })
  assert.deepEqual(await createPassword('x'.repeat(257)), { ok: false, error: 'too_long' })
  assert.deepEqual(getAuthStatus(), { hasPassword: false, unlocked: false }, 'Неподходящий пароль не сохраняется')

  assert.deepEqual(await createPassword('секрет1'), { ok: true })
  assert.deepEqual(getAuthStatus(), { hasPassword: true, unlocked: true }, 'После создания пароля вход выполнен')
  const settings = getSettings()
  assert.ok(settings.passwordHash !== null && settings.passwordSalt !== null, 'Хэш и соль сохранены')
  assert.ok(!settings.passwordHash.includes('секрет1'), 'Пароль не хранится открытым текстом')
  assert.deepEqual(await createPassword('другой-пароль'), { ok: false, error: 'password_exists' })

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

async function main(): Promise<void> {
  await testPasswordHash()
  console.log('OK: хэш пароля — scrypt с солью, сравнение в NFC')
  await withTestDatabase(testFirstLaunchAndLogin)
  console.log('OK: первый запуск, вход, блокировка и параллельные попытки')
  await withTestDatabase(testChangePassword)
  console.log('OK: смена пароля требует входа и текущего пароля')
}

main().then(
  () => app.exit(0),
  (error: unknown) => {
    console.error(error)
    app.exit(1)
  }
)
