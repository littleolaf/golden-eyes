/** 檔案功能：驗證寫入來源校驗支援代理轉發與直接連線，使用本地 H3 事件檢查允許及拒絕情境。 */
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { createEvent } from 'h3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import guard from '../server/middleware/write-origin'

const publicOrigin = 'https://gold.example.test'
const formError = '请从黄金眼页面提交操作。'

/** 建立帶指定瀏覽器標頭的 H3 事件，直接呼叫實際中介層。 */
function submit(headers: Record<string, string>, method = 'PATCH') {
  const req = new IncomingMessage(new Socket())
  req.method = method
  req.url = '/api/settings'
  req.headers = { host: 'nas.internal:3000', 'content-type': 'application/json', ...headers }
  return guard(createEvent(req, new ServerResponse(req)))
}

describe('API 写入来源校验', () => {
  beforeEach(() => vi.stubEnv('GOLDEN_EYES_PUBLIC_ORIGIN', undefined))
  afterEach(() => vi.unstubAllEnvs())

  it('允许直接访问的同源 JSON 和代理转发的浏览器同源 JSON', () => {
    expect(() => submit({ origin: 'http://nas.internal:3000' })).not.toThrow()
    expect(() => submit({ origin: publicOrigin, 'sec-fetch-site': 'same-origin' })).not.toThrow()
  })

  it('拒绝跨站和同站跨来源提交', () => {
    for (const site of ['cross-site', 'same-site']) {
      expect(() => submit({ origin: 'http://nas.internal:3000', 'sec-fetch-site': site })).toThrow(
        formError,
      )
    }
  })

  it('缺少浏览器同源标记时只允许已设定的外网来源', () => {
    expect(() => submit({ origin: publicOrigin, 'x-forwarded-host': 'gold.example.test' })).toThrow(
      formError,
    )
    vi.stubEnv('GOLDEN_EYES_PUBLIC_ORIGIN', publicOrigin + '/alerts')
    expect(() => submit({ origin: publicOrigin })).not.toThrow()
    expect(() => submit({ origin: 'https://other.example.test' })).toThrow(formError)
    expect(() => submit({ origin: publicOrigin, 'sec-fetch-site': 'cross-site' })).toThrow(
      formError,
    )
  })

  it('拒绝不透明来源和非 JSON 写入，保留读取及无 Origin 的本地 JSON 调用', () => {
    expect(() => submit({ origin: 'null', 'sec-fetch-site': 'same-origin' })).toThrow(formError)
    expect(() =>
      submit({
        origin: publicOrigin,
        'sec-fetch-site': 'same-origin',
        'content-type': 'text/plain',
      }),
    ).toThrow(formError)
    expect(() => submit({})).not.toThrow()
    expect(() =>
      submit({ origin: publicOrigin, 'sec-fetch-site': 'cross-site' }, 'GET'),
    ).not.toThrow()
  })
})
