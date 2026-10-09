/** 文件功能：读取本地数据占用与历史条数，不清理、不整理，不返回磁盘路径。 */
import { api } from '../../utils/api'
import { getApplication } from '../../services/application'
export default api(() => getApplication().store.storageStats())
