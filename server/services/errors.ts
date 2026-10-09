/** 文件功能：携带中文业务错误和安全状态码；上游原始错误、服务器地址及密码不直接返回浏览器。 */
export class AppError extends Error {
  constructor(
    public code: string,
    message: string,
    public statusCode = 400,
  ) {
    super(message)
  }
}
export class CollectorError extends AppError {
  constructor(
    message: string,
    public retryable = false,
  ) {
    super('COLLECTION_FAILED', message, 502)
  }
}
export class MailError extends AppError {
  constructor(
    message: string,
    public retryable = false,
    public uncertain = false,
  ) {
    super('MAIL_FAILED', message, 502)
  }
}
