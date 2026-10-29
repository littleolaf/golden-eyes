/** 檔案功能：以固定樣本驗證工行產品、整數分價格、行情日期及有限重試；使用注入函式，不發出真實網路請求。 */
import { describe, expect, it, vi } from 'vitest'
import { createIcbcCollector, parseIcbcResponse } from '../server/services/gold-collector'
import { CollectorError } from '../server/services/errors'
import { icbcResponse, accumulationResponse } from './fixtures/icbc'
import { PRODUCT_CODE, ACCUMULATION_PRODUCT_CODE } from '../shared/types'
describe('工行报价校验', () => {
  it('解析如意金积存，并保留整数分', () =>
    expect(parseIcbcResponse(icbcResponse)).toEqual({
      buyPriceCents: 90919,
      redeemPriceCents: 88867,
    }))
  it.each(['0', '-1', '909.19', 'abc', '9007199254740992'])('拒绝异常价格 %s', (value) => {
    expect(() =>
      parseIcbcResponse({
        ...icbcResponse,
        pronoinfo: [{ ...icbcResponse.pronoinfo[0], buyprice: value }],
      }),
    ).toThrow(CollectorError)
  })
  it('拒绝失败码、其他产品和重复目标产品', () => {
    for (const response of [
      { ...icbcResponse, TranErrorCode: '1' },
      { ...icbcResponse, pronoinfo: [{ ...icbcResponse.pronoinfo[0], prodcode: '080020000521' }] },
      { ...icbcResponse, pronoinfo: [...icbcResponse.pronoinfo, ...icbcResponse.pronoinfo] },
    ])
      expect(() => parseIcbcResponse(response)).toThrow(CollectorError)
  })
  it('暂时性错误重试两次后成功', async () => {
    const request = vi
      .fn()
      .mockRejectedValueOnce(new CollectorError('暂时失败', true))
      .mockRejectedValueOnce(new CollectorError('暂时失败', true))
      .mockResolvedValue(icbcResponse)
    const wait = vi.fn(async (_ms: number) => {})
    await expect(createIcbcCollector(request, wait)(PRODUCT_CODE)).resolves.toEqual({
      buyPriceCents: 90919,
      redeemPriceCents: 88867,
    })
    expect(request).toHaveBeenCalledTimes(3)
    expect(wait.mock.calls.map((call) => call[0])).toEqual([2000, 5000])
  })
  it('永久错误和价格异常不重试', async () => {
    const request = vi.fn(async () => ({ ...icbcResponse, TranErrorCode: '1' }))
    const wait = vi.fn(async () => {})
    await expect(createIcbcCollector(request, wait)(PRODUCT_CODE)).rejects.toBeInstanceOf(
      CollectorError,
    )
    expect(request).toHaveBeenCalledTimes(1)
    expect(wait).not.toHaveBeenCalled()
  })
  it('解析 A00622 的元格式价格，主动和定期价格分别保存', () => {
    expect(parseIcbcResponse(accumulationResponse, ACCUMULATION_PRODUCT_CODE)).toEqual({
      buyPriceCents: 89047,
      redeemPriceCents: 89047,
      regularPriceCents: 89150,
      highPriceCents: 89513,
      lowPriceCents: 88841,
      activeDate: '2026-10-08',
      regularDate: '2026-10-08',
    })
  })
  it('不混用两种响应，拒绝积存金错误码、重复产品和无效价格', () => {
    expect(() => parseIcbcResponse(accumulationResponse, PRODUCT_CODE)).toThrow(CollectorError)
    expect(() => parseIcbcResponse(icbcResponse, ACCUMULATION_PRODUCT_CODE)).toThrow(CollectorError)
    for (const response of [
      { ...accumulationResponse, TranErrorCode: '1' },
      { ...accumulationResponse, TranErrorDisplayMsg: '服务不可用' },
      { ...accumulationResponse, rf: [...accumulationResponse.rf, ...accumulationResponse.rf] },
      { ...accumulationResponse, rf: [{ ...accumulationResponse.rf[0], proCode: PRODUCT_CODE }] },
      ...['0', '-1', '890.471', '1e3', '9007199254740992'].map((value) => ({
        ...accumulationResponse,
        rf: [{ ...accumulationResponse.rf[0], ActivePrice: value }],
      })),
    ])
      expect(() => parseIcbcResponse(response, ACCUMULATION_PRODUCT_CODE)).toThrow(CollectorError)
  })
  it('按选择传入对应的产品编号，保留两次重试边界', async () => {
    const request = vi.fn(async () => accumulationResponse)
    await expect(createIcbcCollector(request)(ACCUMULATION_PRODUCT_CODE)).resolves.toMatchObject({
      buyPriceCents: 89047,
    })
    expect(request).toHaveBeenCalledWith(ACCUMULATION_PRODUCT_CODE, undefined)
  })
})
