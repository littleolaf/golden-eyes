/** 文件功能：仅在独立临时数据库中运行核心测试；不启动网站、不访问银行、不发送实际邮件。 */
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: { environment: 'node', include: ['tests/**/*.test.ts'], testTimeout: 10000 },
})
