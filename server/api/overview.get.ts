/** 文件功能：只读取本地报价和后台状态，页面轮询不会触发银行请求。 */
import { api, readProduct } from '../utils/api'
import { getApplication } from '../services/application'
export default api((event) => getApplication().overview(readProduct(event)))
