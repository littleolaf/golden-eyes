/** 文件功能：限制浏览器写入请求为同源 JSON，降低本地免登录应用被跨站操作的风险；不会创建账号或会话。 */
import { defineEventHandler, getHeader, getRequestURL, createError } from 'h3'
export default defineEventHandler((event) => {
  if (!event.path.startsWith('/api/') || ['GET', 'HEAD', 'OPTIONS'].includes(event.method)) return
  const origin = getHeader(event, 'origin')
  const type = getHeader(event, 'content-type') ?? ''
  const expected = getRequestURL(event).origin
  if ((origin && origin !== expected) || !/^application\/json(?:;|$)/i.test(type))
    throw createError({
      statusCode: 403,
      message: '请从黄金眼页面提交操作。',
      data: { message: '请从黄金眼页面提交操作。' },
    })
})
