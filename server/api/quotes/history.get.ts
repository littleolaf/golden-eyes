/** 文件功能：查询历史、图表样本或导出全部筛选记录；仅读取 SQLite。 */
import { getQuery, setHeader } from 'h3'
import { api } from '../../utils/api'
import { normalizeHistory, historyCsv } from '../../utils/history'
import { historySchema } from '../../../shared/schemas'
import { getApplication } from '../../services/application'
export default api((event) => {
  const query = normalizeHistory(historySchema.parse(getQuery(event)))
  const store = getApplication().store
  if (query.format !== 'csv') return store.history(query)
  setHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
  setHeader(
    event,
    'Content-Disposition',
    `attachment; filename*=UTF-8''${encodeURIComponent('黄金眼历史记录.csv')}`,
  )
  return historyCsv(store.exportQuotes(query), query.product)
})
