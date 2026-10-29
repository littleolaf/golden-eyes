/** 檔案功能：唯讀行情介面；輸入產品、daily/intraday 與如意金範圍，輸出日歸檔、分時及行情摘要依據。相關檔案：marketChartSchema、MarketArchive、useGoldHistory。 */
import { getQuery } from 'h3'
import { marketChartSchema } from '../../../shared/schemas'
import { getApplication } from '../../services/application'
import { api } from '../../utils/api'

/** 不觸發銀行查價或補拉，不修改 SQLite。 */
export default api((event) =>
  getApplication().store.marketChart(marketChartSchema.parse(getQuery(event))),
)
