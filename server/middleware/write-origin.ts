/** 檔案功能：限制 API 寫入的來源與 JSON 格式。反向代理後以瀏覽器同源資訊或明確設定的外部來源比對。 */
import { defineEventHandler, getHeader, getRequestURL, createError } from 'h3'

/** 取 HTTP(S) 網址的標準來源，供瀏覽器標頭及 GOLDEN_EYES_PUBLIC_ORIGIN 比對。 */
function httpOrigin(value?: string): string | undefined {
  if (!value) return
  try {
    const url = new URL(value)
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password)
      return url.origin
  } catch {
    return
  }
}

/** 瀏覽器同源標頭在代理改寫 Host 時仍可辨識網頁寫入，明確的跨來源請求一律拒絕。 */
function allowsOrigin(origin: string | undefined, expected: string, fetchSite?: string): boolean {
  if (fetchSite === 'cross-site' || fetchSite === 'same-site') return false
  if (!origin || origin === expected) return true
  return (
    origin === httpOrigin(origin) &&
    (fetchSite === 'same-origin' || origin === httpOrigin(process.env.GOLDEN_EYES_PUBLIC_ORIGIN))
  )
}

export default defineEventHandler((event) => {
  if (!event.path.startsWith('/api/') || ['GET', 'HEAD', 'OPTIONS'].includes(event.method)) return
  const origin = getHeader(event, 'origin')
  const type = getHeader(event, 'content-type') ?? ''
  const expected = getRequestURL(event).origin
  const fetchSite = getHeader(event, 'sec-fetch-site')
  if (!allowsOrigin(origin, expected, fetchSite) || !/^application\/json(?:;|$)/i.test(type))
    throw createError({
      statusCode: 403,
      message: '请从黄金眼页面提交操作。',
      data: { message: '请从黄金眼页面提交操作。' },
    })
})
