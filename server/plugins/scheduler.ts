/** 文件功能：仅在用户启动 Nitro 服务时初始化后台任务，退出时释放数据库和连接；静态类型准备不启动服务。 */
import { defineNitroPlugin } from 'nitropack/runtime'
import { getApplication, releaseApplication } from '../services/application'
export default defineNitroPlugin((nitroApp) => {
  const app = getApplication()
  app.start()
  nitroApp.hooks.hook('close', () => releaseApplication(app))
})
