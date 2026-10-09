/** 文件功能：读取未删除的提醒规则，历史事件单独保留。 */
import { api, readProduct } from '../../utils/api'
import { getApplication } from '../../services/application'
export default api((event) => getApplication().store.listRules(readProduct(event)))
