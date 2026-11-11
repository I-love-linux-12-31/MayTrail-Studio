// Удалённый провайдер тайлов: HTTPS-запросы к серверам подложек (ФТ-01).
// Работает через net-модуль Electron (стек Chromium: системный прокси и
// сертификаты); глобального fetch в Node 16 (Electron 22) нет. Запросы идёт
// только из основного процесса — renderer в песочнице сети не касается (Р-9).

import { app, net } from 'electron'
import { TILE_LAYERS } from '@shared/model'
import { tileLayerDef, type TileLayerDef } from '@shared/tileLayers'
import { getSettings } from '../repository/settings'
import { RemoteTileError, type TilePayload, type TileProvider, type TileRequest } from './provider'

const REQUEST_TIMEOUT_MS = 15_000
/** Защита от бесконечных/повреждённых ответов. */
const MAX_TILE_BYTES = 8 * 1024 * 1024

interface HttpResponse {
  status: number
  body: Buffer
}

/** User-Agent по политике тайлов OSM: приложение + способ связи. */
function userAgent(): string {
  return `MayTrailStudio/${app.getVersion()} (+https://github.com/I-love-linux-12-31/MayTrail-Studio)`
}

/** URL тайла из шаблона слоя; поддомен выбирается детерминированно по координатам. */
function tileUrl(request: TileRequest, def: TileLayerDef): string {
  const subdomain =
    def.subdomains.length > 0
      ? def.subdomains[(request.x + request.y + request.z) % def.subdomains.length]
      : ''
  return def.urlTemplate
    .replace('{apikey}', def.apiKeyRequired === true ? getSettings().yandexApiKey.trim() : '')
    .replace('{s}', subdomain)
    .replace('{z}', String(request.z))
    .replace('{x}', String(request.x))
    .replace('{y}', String(request.y))
}

function requestUrl(url: string): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    const clientRequest = net.request(url)
    clientRequest.setHeader('User-Agent', userAgent())

    const timer = setTimeout(() => {
      clientRequest.abort()
      reject(new Error(`таймаут ${REQUEST_TIMEOUT_MS} мс`))
    }, REQUEST_TIMEOUT_MS)

    clientRequest.on('response', (message) => {
      const status = message.statusCode ?? 0
      if (status !== 200) {
        // Тело ошибки не нужно: статус решает, промах это или сбой слоя.
        clearTimeout(timer)
        clientRequest.abort()
        resolve({ status, body: Buffer.alloc(0) })
        return
      }

      const chunks: Buffer[] = []
      let received = 0
      message.on('data', (chunk: Buffer) => {
        chunks.push(chunk)
        received += chunk.length
        if (received > MAX_TILE_BYTES) {
          clearTimeout(timer)
          clientRequest.abort()
          reject(new Error(`ответ больше ${MAX_TILE_BYTES} байт`))
        }
      })
      message.on('end', () => {
        clearTimeout(timer)
        resolve({ status, body: Buffer.concat(chunks) })
      })
      message.on('error', (error: Error) => {
        clearTimeout(timer)
        reject(error)
      })
    })

    clientRequest.on('error', (error: Error) => {
      clearTimeout(timer)
      reject(error)
    })
    clientRequest.end()
  })
}

/** PNG (89 50 4E 47) или JPEG (FF D8 FF); всё остальное — страница ошибки и т.п. */
function looksLikeImage(data: Buffer): boolean {
  if (data.length < 4) return false
  const isPng = data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47
  const isJpeg = data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff
  return isPng || isJpeg
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function getTile(request: TileRequest): Promise<TilePayload | null> {
  const def = tileLayerDef(request.layer)
  // Слою с обязательным ключом без ключа в настройки не ходим: сервер всё
  // равно откажет, а запрос тратит лимит бесплатного тарифа.
  if (def.apiKeyRequired === true && getSettings().yandexApiKey.trim() === '') return null
  const url = tileUrl(request, def)

  let response: HttpResponse
  try {
    response = await requestUrl(url)
  } catch (error) {
    throw new RemoteTileError(`Слой «${def.title}»: ${describe(error)}`)
  }

  // Тайла нет у провайдера (за пределами покрытия) — промах, не сбой.
  if (response.status === 404 || response.status === 204) return null
  if (response.status !== 200) throw new RemoteTileError(`Слой «${def.title}»: HTTP ${response.status}`)
  if (!looksLikeImage(response.body)) return null

  return { data: response.body, ext: def.ext }
}

export const remoteTileProvider: TileProvider = {
  id: 'remote-http',
  layers: TILE_LAYERS,
  getTile
}
