/** 文件功能：读取设置及是否保存密码的标记，绝不返回密码。 */
import { api } from '../utils/api'
import { getApplication } from '../services/application'
export default api(() => getApplication().store.getSettings())
