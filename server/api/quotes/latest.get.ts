/** 文件功能：返回最后一次成功报价；失败时仍可读取旧报价。 */
import { api, readProduct } from '../../utils/api'
import { getApplication } from '../../services/application'
export default api((event) => getApplication().store.latestQuote(readProduct(event)))
