/** 檔案功能：唯讀查詢保留的歷史報價、當日查詢或中文 CSV；舊圖表參數轉接日價及當日分時。相關檔案：Store、historySchema、historyCsv。 */
import { getQuery, setHeader } from 'h3'
import { api } from '../../utils/api'
import { normalizeHistory, historyCsv } from '../../utils/history'
import { historySchema } from '../../../shared/schemas'
import { getApplication } from '../../services/application'
import { PRODUCT_CODE } from '../../../shared/types'
export default api((event) => {
  const query = normalizeHistory(historySchema.parse(getQuery(event)))
  const store = getApplication().store
  if (query.format !== 'csv') return store.history(query)
  setHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
  setHeader(
    event,
    'Content-Disposition',
    `attachment; filename*=UTF-8''${encodeURIComponent(query.product === PRODUCT_CODE ? '黄金眼历史报价.csv' : '黄金眼当日查询记录.csv')}`,
  )
  return historyCsv(store.exportQuotes(query), query.product)
})
