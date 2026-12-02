/** 檔案功能：校驗報價、提醒、設定與清理請求。收件欄支援多個地址並統一格式，回應簡體中文校驗訊息。 */
import { z } from 'zod'
import { PRODUCT_CODE, PRODUCT_CODES } from './types'
import { calendarDay, validCalendarDay } from './dates'
export const productSchema = z.enum(PRODUCT_CODES, { error: '请选择有效的黄金产品。' })
export const productQuerySchema = z
  .object({ product: productSchema.default(PRODUCT_CODE) })
  .strict()
export const refreshSchema = productQuerySchema
const cents = z
  .number({ error: '请输入有效价格。' })
  .int('价格最多保留两位小数。')
  .positive('价格必须大于零。')
  .max(Number.MAX_SAFE_INTEGER, '价格过大。')
const ruleFields = {
  product: productSchema.default(PRODUCT_CODE),
  name: z.string().trim().min(1, '请输入提醒名称。').max(60, '名称不能超过六十个字。'),
  priceType: z.enum(['buy', 'redeem'], { error: '请选择监控价格。' }),
  enabled: z.boolean().default(true),
}
export const ruleSchema = z
  .discriminatedUnion('condition', [
    z.object({ ...ruleFields, condition: z.literal('gte'), thresholdCents: cents }).strict(),
    z.object({ ...ruleFields, condition: z.literal('lte'), thresholdCents: cents }).strict(),
    z
      .object({ ...ruleFields, condition: z.literal('between'), minCents: cents, maxCents: cents })
      .strict(),
  ])
  .refine((rule) => rule.condition !== 'between' || rule.minCents <= rule.maxCents, {
    message: '区间下限不能高于上限。',
    path: ['minCents'],
  })
// 舊版呼叫繼續傳入完整條件，新提醒由價格種類推導方向。
export const createAlertSchema = z.union([
  ruleSchema,
  z
    .object({
      product: ruleFields.product,
      priceType: ruleFields.priceType,
      mode: z.enum(['trailing', 'once']),
      thresholdCents: cents,
      enabled: ruleFields.enabled,
    })
    .strict(),
])
export const updateAlertSchema = z.union([
  z.object({ enabled: z.boolean() }).strict(),
  z.object({ thresholdCents: cents }).strict(),
  z.object({ rearm: z.literal(true) }).strict(),
  ruleSchema,
])
const address = z.union([z.literal(''), z.email({ error: '请输入有效邮箱地址。' })])

/** 解析單一地址或以逗號、分號、換行分隔的清單，保留原順序並去除重複。 */
export function splitRecipientAddresses(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/[,，;；\r\n]+/)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ]
}

const recipientList = z
  .string()
  .transform(splitRecipientAddresses)
  .pipe(z.array(z.email({ error: '请输入有效的收件邮箱地址。' })))
  .transform((recipients) => recipients.join(', '))
export const settingsSchema = z
  .object({
    monitoringEnabled: z.boolean().optional(),
    collectionIntervalMinutes: z
      .number()
      .int('频率必须是整数分钟。')
      .min(1, '查价间隔至少一分钟。')
      .max(525600, '查价间隔不能超过一年。')
      .optional(),
    smtpHost: z
      .string()
      .trim()
      .max(255)
      .regex(/^[a-zA-Z0-9.:[\]-]*$/, '请填写服务器地址，不包含协议和路径。')
      .optional(),
    smtpPort: z
      .number()
      .int()
      .min(1, '端口必须在一至六万五千五百三十五之间。')
      .max(65535, '端口超出范围。')
      .optional(),
    smtpSecurity: z.enum(['tls', 'starttls'], { error: '请选择加密方式。' }).optional(),
    smtpUser: z.string().trim().max(255).optional(),
    smtpPassword: z.string().max(4096).optional(),
    clearSmtpPassword: z.boolean().optional(),
    fromAddress: address.optional(),
    recipientAddress: recipientList.optional(),
  })
  .strict()
  .refine((value) => !value.clearSmtpPassword || !value.smtpPassword, {
    message: '清除密码时不能同时填写新密码。',
    path: ['smtpPassword'],
  })
export const historySchema = z
  .object({
    product: productSchema.default(PRODUCT_CODE),
    from: z.string().optional(),
    to: z.string().optional(),
    page: z.coerce.number().int().positive().default(1),
    pageSize: z.coerce.number().int().min(1).max(200).default(50),
    onlyChanged: z
      .enum(['true', 'false', '1', '0'])
      .default('false')
      .transform((value) => value === 'true' || value === '1'),
    view: z.enum(['list', 'chart']).default('list'),
    format: z.enum(['json', 'csv']).default('json'),
  })
  .strict()
/** 日歸檔與當日分時分開查詢；價格切換、周月聚合在前端完成。 */
export const marketChartSchema = z
  .object({
    product: productSchema.default(PRODUCT_CODE),
    mode: z.enum(['daily', 'intraday']).default('daily'),
    range: z.enum(['month', 'threeMonths', 'year', 'threeYears', 'fiveYears']).default('month'),
  })
  .strict()
const cleanupFields = {
  product: z.union([productSchema, z.literal('all')]),
  before: z
    .string()
    .refine(validCalendarDay, '请选择有效的清理日期。')
    .refine((value) => value <= calendarDay(), '清理日期不能晚于今天。'),
  includeCompletedNotifications: z.boolean().default(false),
}
export const cleanupPreviewSchema = z.object(cleanupFields).strict()
export const cleanupSchema = z
  .object({
    ...cleanupFields,
    confirmed: z.literal(true, { error: '请先预览并确认清理范围。' }),
    expectedQuoteCount: z.number().int().nonnegative(),
    expectedNotificationCount: z.number().int().nonnegative(),
  })
  .strict()
