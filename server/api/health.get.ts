/** 文件功能：确认数据库可读及后台开关，不返回环境变量、密钥或磁盘路径。 */
import { api } from '../utils/api'
import { getApplication } from '../services/application'
export default api(() => {
  const app = getApplication()
  app.store.quoteCount()
  return {
    status: '正常',
    database: '可读取',
    automaticCollectionAvailable: app.automaticCollection,
  }
})
