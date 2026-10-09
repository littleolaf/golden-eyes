/** 文件功能：发送中文通知和测试邮件；只确认邮件服务器接受，暂时性拒绝可重试，投递结果不确定须人工确认。 */
import nodemailer from 'nodemailer'
import type { PrivateSettings } from '../database/store'
import type { NotificationEvent } from '../../shared/types'
import { formatPrice, formatTime, priceTypeLabel, productName } from '../../shared/format'
import { MailError } from './errors'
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
    html: `<div lang="zh-CN" style="font-family:Arial,sans-serif;line-height:1.8;color:#19212D"><h1 style="font-size:22px">黄金眼</h1>${lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('')}</div>`,
  }
}
export function alertMessage(event: NotificationEvent): MailMessage {
  return message(`黄金眼｜${productName(event.product)}｜${event.ruleName}`, [
    `黄金产品：${productName(event.product)}`,
    `价格提醒：${event.ruleName}`,
    `监控价格：${priceTypeLabel(event.priceType)}`,
    `当前价格：${formatPrice(event.priceCents)} 元/克`,
    `上次比较价格：${formatPrice(event.previousPriceCents)} 元/克`,
    `提醒条件：${event.conditionLabel}`,
    `采集时间：${formatTime(event.collectedAt)}（北京时间）`,
    '本提醒依据采集到的报价判断，实际交易价格以银行页面为准。',
  ])
}
export function testMessage(): MailMessage {
  return message('黄金眼｜测试邮件', [
    '这是一封来自黄金眼的测试邮件。',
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
  /** 每次发送读取最新配置；所有连接要求证书验证，启用升级加密时禁止退回明文。 */
  async send(settings: PrivateSettings, mail: MailMessage): Promise<void> {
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
        from: { name: '黄金眼', address: settings.fromAddress },
        to: settings.recipientAddress,
        ...mail,
      })
      if (!result.accepted?.length) throw new MailError('邮件服务器未接受收件地址，请检查后重试。')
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
