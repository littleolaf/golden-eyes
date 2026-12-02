/** 檔案功能：由觸發當時的報價快照產生精簡提醒，提供純文字及轉義 HTML，並以 SMTP 傳送。顯示名稱供提醒及測試信共用。 */
import nodemailer from 'nodemailer'
import type { PrivateSettings } from '../database/store'
import type { NotificationEvent } from '../../shared/types'
import { formatPrice, formatTime, priceTypeLabel, productName } from '../../shared/format'
import { splitRecipientAddresses } from '../../shared/schemas'
import { MailError } from './errors'
const mailName = '金价提醒小助手'

export interface MailMessage {
  subject: string
  text: string
  html: string
}
export interface MailService {
  send(settings: PrivateSettings, message: MailMessage): Promise<void>
  close(): void
}
function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!,
  )
}
function message(subject: string, lines: string[]): MailMessage {
  return {
    subject,
    text: lines.join('\n'),
    html: `<div lang="zh-CN" style="font-family:Arial,sans-serif;line-height:1.8;color:#19212D">${lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('')}</div>`,
  }
}
/** 使用同批第一筆事件保存的兩個價格；舊紀錄缺少另一個價格時顯示空值。 */
export function alertMessage(event: NotificationEvent): MailMessage {
  const buy = event.priceType === 'buy' ? event.priceCents : event.counterpartPriceCents
  const redeem = event.priceType === 'redeem' ? event.priceCents : event.counterpartPriceCents
  const prices = [
    [priceTypeLabel('buy', event.product), buy],
    [priceTypeLabel('redeem', event.product), redeem],
  ] as const
  const product = productName(event.product)
  return message(`${mailName}｜${product}`, [
    `采集时间：${formatTime(event.collectedAt)}（北京时间）`,
    `产品：${product}`,
    ...prices.map(
      ([label, cents]) => `${label}：${formatPrice(cents)}${cents == null ? '' : ' 元/克'}`,
    ),
  ])
}
/** 產生供使用者核對收件情況的測試信。 */
export function testMessage(): MailMessage {
  return message(`${mailName}｜测试邮件`, [
    `这是一封来自${mailName}的测试邮件。`,
    '收到此邮件，表示当前邮件配置可以完成发送和收件。',
  ])
}

/** 不回传上游英文或认证信息；在邮件正文发送后断线时禁止自动重发，避免重复投递。 */
export function classifyMailError(error: unknown): MailError {
  if (error instanceof MailError) return error
  const failure = error as { code?: string; responseCode?: number; command?: string }
  if (failure.responseCode && failure.responseCode >= 400)
    return new MailError(
      failure.code === 'EAUTH'
        ? '邮件账号认证失败，请检查账号和密码。'
        : '邮件服务器拒绝了本次发送，请检查邮件配置和收件地址。',
      failure.responseCode < 500,
    )
  if (failure.code === 'EAUTH') return new MailError('邮件账号认证失败，请检查账号和密码。')
  if (['ETLS', 'EDNS', 'EENVELOPE'].includes(failure.code ?? ''))
    return new MailError('邮件配置无法完成安全连接或地址校验，请检查服务器、加密方式和邮箱地址。')
  if (!failure.command || /DATA|DOT/i.test(failure.command))
    return new MailError('邮件发送结果无法确认，请检查收件箱后再决定是否补寄。', false, true)
  return new MailError('连接邮件服务器时发生暂时性错误，系统将稍后重试。', true)
}

export class SmtpMailer implements MailService {
  private readonly transports = new Set<ReturnType<typeof nodemailer.createTransport>>()
  /** 每次寄送使用已儲存配置；多地址密送，部分地址被接受時交由使用者確認。 */
  async send(settings: PrivateSettings, mail: MailMessage): Promise<void> {
    const recipients = splitRecipientAddresses(settings.recipientAddress)
    if (!recipients.length) throw new MailError('请填写至少一个收件邮箱。')
    const transport = nodemailer.createTransport({
      host: settings.smtpHost,
      port: settings.smtpPort,
      secure: settings.smtpSecurity === 'tls',
      requireTLS: settings.smtpSecurity === 'starttls',
      auth: settings.smtpUser
        ? { user: settings.smtpUser, pass: settings.smtpPassword }
        : undefined,
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      dnsTimeout: 15000,
      socketTimeout: 30000,
      logger: false,
      debug: false,
      tls: { rejectUnauthorized: true },
    })
    this.transports.add(transport)
    try {
      const result = await transport.sendMail({
        from: { name: mailName, address: settings.fromAddress },
        ...(recipients.length === 1 ? { to: recipients[0] } : { bcc: recipients }),
        ...mail,
      })
      const accepted = result.accepted?.length ?? 0
      if (!accepted) throw new MailError('邮件服务器未接受收件地址，请检查后重试。')
      if (accepted < recipients.length)
        throw new MailError(
          `邮件服务器仅接受 ${accepted}/${recipients.length} 个收件邮箱，请核对收件后再决定是否补寄。`,
          false,
          true,
        )
    } catch (error) {
      throw classifyMailError(error)
    } finally {
      this.transports.delete(transport)
      transport.close()
    }
  }
  close(): void {
    for (const transport of this.transports) transport.close()
  }
}
