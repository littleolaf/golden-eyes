/** 檔案功能：請求固定工行報價，驗證產品、整數分價格及行情日期。輸出含主動、贖回、定投與當日高低價；關聯日歸檔，僅此域名允許舊式 TLS，始終驗證憑證。 */
import https from 'node:https'
import { constants } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { PRODUCT_CODE, PRODUCTS, type ProductCode, type CollectedQuote } from '../../shared/types'
import { parsePriceInput } from '../../shared/format'
import { CollectorError } from './errors'
import { validCalendarDay } from '../../shared/dates'
// 每次请求最多十五秒，暂时性错误最多重试两次，间隔两秒和五秒。
const REQUEST_TIMEOUT = 15000
const RETRY_DELAYS = [2000, 5000]
const endpoint = 'https://mybank.icbc.com.cn/servlet/AsynGetDataServlet'
const price = z
  .string()
  .regex(/^\d+$/)
  .transform(Number)
  .refine((value) => Number.isSafeInteger(value) && value > 0)
// A00622 使用元的小数字符串；按十进制分拆转换，不能套用 A00505 的整数分格式。
const yuanPrice = z
  .string()
  .transform(parsePriceInput)
  .refine((value) => value !== null)
  .transform((value) => value!)
// 空字串視作未提供；非法日期拒絕整筆，避免寫入錯誤的行情日。
const quoteDate = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.string().refine(validCalendarDay).optional(),
)

/** 分别校验两个接口的成功码、产品和价格字段；缺失或重复产品均不保存。 */
export function parseIcbcResponse(
  body: unknown,
  product: ProductCode = PRODUCT_CODE,
): CollectedQuote {
  if (product !== PRODUCT_CODE) return parseAccumulationResponse(body)
  const parsed = z
    .object({ TranErrorCode: z.literal('0'), pronoinfo: z.array(z.unknown()) })
    .safeParse(body)
  if (!parsed.success) throw new CollectorError('工行暂未返回有效报价，请稍后再试。')
  const targets = parsed.data.pronoinfo.filter(
    (item) =>
      !!item && typeof item === 'object' && 'prodcode' in item && item.prodcode === PRODUCT_CODE,
  )
  if (targets.length !== 1) throw new CollectorError('工行返回的产品信息异常，本次报价未保存。')
  const quote = z.object({ buyprice: price, sellprice: price }).safeParse(targets[0])
  if (!quote.success) throw new CollectorError('工行返回的价格异常，本次报价未保存。')
  return { buyPriceCents: quote.data.buyprice, redeemPriceCents: quote.data.sellprice }
}

/** 用户提供的 A00622 样本以空字符串表示成功；主动积存价、赎回价与定期积存价分别保存。 */
function parseAccumulationResponse(body: unknown): CollectedQuote {
  const parsed = z
    .object({
      TranErrorCode: z.enum(['', '0']),
      TranErrorDisplayMsg: z.literal(''),
      rf: z.array(z.unknown()),
    })
    .safeParse(body)
  if (!parsed.success) throw new CollectorError('工行暂未返回有效积存金报价，请稍后再试。')
  const targets = parsed.data.rf.filter(
    (item) =>
      !!item && typeof item === 'object' && 'proCode' in item && item.proCode === '080020000521',
  )
  if (targets.length !== 1)
    throw new CollectorError('工行返回的积存金产品信息异常，本次报价未保存。')
  const quote = z
    .object({
      goldTypeNo: z.literal('JC001'),
      ActivePrice: yuanPrice,
      SellPrice: yuanPrice,
      RegPrice: yuanPrice.optional(),
      HighPrice: yuanPrice.optional(),
      LowPrice: yuanPrice.optional(),
      ActiveDate: quoteDate,
      RegDate: quoteDate,
    })
    .safeParse(targets[0])
  if (!quote.success) throw new CollectorError('工行返回的积存金价格异常，本次报价未保存。')
  return {
    buyPriceCents: quote.data.ActivePrice,
    redeemPriceCents: quote.data.SellPrice,
    regularPriceCents: quote.data.RegPrice ?? null,
    highPriceCents: quote.data.HighPrice ?? null,
    lowPriceCents: quote.data.LowPrice ?? null,
    activeDate: quote.data.ActiveDate ?? null,
    regularDate: quote.data.RegDate ?? null,
  }
}

/** 专用 HTTPS Agent 兼容已验证的工行 TLS 问题，不修改全局配置，不跟随重定向。 */
export function requestIcbc(product: ProductCode, signal?: AbortSignal): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const agent = new https.Agent({
      secureOptions: constants.SSL_OP_LEGACY_SERVER_CONNECT,
      rejectUnauthorized: true,
      minVersion: 'TLSv1.2',
    })
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT)
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
    const body = `tranCode=${PRODUCTS.find((item) => item.code === product)!.tranCode}`
    const request = https.request(
      endpoint,
      {
        method: 'POST',
        agent,
        signal: combined,
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(body),
          Accept: 'application/json',
        },
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume()
          reject(
            new CollectorError(
              '工行报价服务暂时不可用，请稍后再试。',
              response.statusCode === 429 || (response.statusCode ?? 0) >= 500,
            ),
          )
          return
        }
        const chunks: Buffer[] = []
        let size = 0
        response.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > 1024 * 1024)
            request.destroy(new CollectorError('工行返回的数据过大，本次采集已停止。'))
          else chunks.push(chunk)
        })
        response.on('error', () =>
          reject(new CollectorError('接收工行报价时连接中断，请稍后再试。', true)),
        )
        response.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          } catch {
            reject(new CollectorError('工行报价格式异常，本次报价未保存。'))
          }
        })
      },
    )
    request.on('error', (error: NodeJS.ErrnoException) => {
      if (error instanceof CollectorError) reject(error)
      else if (signal?.aborted) reject(new CollectorError('采集已停止。'))
      else if (timeout.aborted) reject(new CollectorError('工行报价请求超时，请稍后再试。', true))
      else
        reject(
          new CollectorError(
            '无法连接工行报价服务，请检查网络后重试。',
            ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH'].includes(
              error.code ?? '',
            ),
          ),
        )
    })
    request.on('close', () => agent.destroy())
    request.end(body)
  })
}

/** 依赖注入用于固定样本测试；正式服务使用固定地址和可中止延迟。 */
export function createIcbcCollector(
  request: (product: ProductCode, signal?: AbortSignal) => Promise<unknown> = requestIcbc,
  wait: (ms: number, signal?: AbortSignal) => Promise<void> = async (ms, signal) => {
    await delay(ms, undefined, { signal })
  },
): (product: ProductCode, signal?: AbortSignal) => Promise<CollectedQuote> {
  return async (product, signal) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return parseIcbcResponse(await request(product, signal), product)
      } catch (error) {
        if (
          !(error instanceof CollectorError) ||
          !error.retryable ||
          attempt >= RETRY_DELAYS.length ||
          signal?.aborted
        )
          throw error
        await wait(RETRY_DELAYS[attempt]!, signal)
      }
    }
  }
}
