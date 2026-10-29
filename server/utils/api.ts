/** 文件功能：封装 API 中文错误与校验；服务端记录接口路径、错误类型和 SQLite 诊断，不打印请求体或向浏览器返回内部异常。 */
import {
  createError,
  defineEventHandler,
  getQuery,
  getRouterParam,
  readBody,
  type H3Event,
} from 'h3'
import { z } from 'zod'
import { AppError } from '../services/errors'
import { productQuerySchema } from '../../shared/schemas'
export function readProduct(event: H3Event) {
  return productQuerySchema.parse(getQuery(event)).product
}
export function api<T>(handler: (event: H3Event) => T | Promise<T>) {
  return defineEventHandler(async (event) => {
    try {
      return await handler(event)
    } catch (error) {
      if (error instanceof AppError)
        throw createError({
          statusCode: error.statusCode,
          message: error.message,
          data: { message: error.message, code: error.code },
        })
      if (error instanceof z.ZodError) {
        const message = error.issues[0]?.message || '填写内容有误，请检查后重试。'
        const chinese = /[\u4e00-\u9fff]/.test(message)
          ? message
          : '填写内容有误，请检查字段类型和范围。'
        throw createError({ statusCode: 400, message: chinese, data: { message: chinese } })
      }
      // 诊断只保留接口路径与 SQLite 错误；不输出请求体、邮件配置或第三方原始异常对象。
      const errorCode =
        error instanceof Error && 'code' in error && typeof error.code === 'string'
          ? error.code
          : undefined
      console.error('接口执行失败。', {
        path: event.path.split('?')[0],
        type: error instanceof Error ? error.name : '未知错误',
        ...(error instanceof Error &&
        error.name === 'SqliteError' &&
        errorCode?.startsWith('SQLITE_')
          ? { code: errorCode, reason: error.message }
          : {}),
      })
      throw createError({
        statusCode: 500,
        message: '服务暂时无法完成操作，请稍后重试。',
        data: { message: '服务暂时无法完成操作，请稍后重试。' },
      })
    }
  })
}
export function readId(event: H3Event): number {
  const value = getRouterParam(event, 'id')
  if (!value || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) <= 0)
    throw new AppError('INVALID_ID', '记录编号无效。')
  return Number(value)
}
export async function validatedBody<T extends z.ZodType>(
  event: H3Event,
  schema: T,
): Promise<z.output<T>> {
  let body: unknown
  try {
    body = await readBody(event)
  } catch {
    throw new AppError('INVALID_BODY', '请求内容无效，请检查后重试。')
  }
  return schema.parse(body)
}
