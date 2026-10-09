/** 文件功能：用户提供的公开工行报价样本；用于解析测试，不包含 Cookie，不访问银行。 */
export const icbcResponse = {
  pronoinfo: [
    { buyprice: '90919', sellprice: '88867', prodcode: '080020000501', pptxnno: '99990' },
  ],
  TranErrorCode: '0',
  ryinfo: [{ productId: '080020000501', productName: '如意金积存' }],
  TranErrorDisplayMsg: '',
}
/** 用户提供的 A00622 响应；与 A00505 的整数分、成功码及字段名不同。 */
export const accumulationResponse = {
  sysdate: '2026-10-08 17:31:06',
  TranErrorCode: '',
  rf: [
    {
      goldTypeNo: 'JC001',
      RegPrice: '891.50',
      Active: '1',
      ProductName: '积存金',
      proCode: '080020000521',
      Reg: '2',
      HighPrice: '895.13',
      RegDate: '2026-10-08',
      ActivePrice: '890.47',
      SellPrice: '890.47',
      ActiveDate: '2026-10-08',
      LowPrice: '888.41',
    },
  ],
  TranErrorDisplayMsg: '',
}
