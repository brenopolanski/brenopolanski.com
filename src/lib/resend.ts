'use server'

import { Resend } from 'resend'

import { ENV, isProd, validateEnv } from '@/config/env'
import { getErrorMessage } from '@/lib/error'

import { escapeHtml, formatForwardFrom, parseEmailAddress } from './email'

const getResend = () => {
  validateEnv({ name: 'RESEND_API_KEY', value: ENV.RESEND.API_KEY })
  return new Resend(ENV.RESEND.API_KEY)
}

/**
 * Verifies that a webhook request was signed by Resend
 * @param payload - The raw request body, exactly as received
 * @param headers - The request headers containing the `svix-*` signature values
 * @returns The verified webhook event, or null when the signature is invalid
 * @example
 * const event = await verifyResendWebhook(await request.text(), request.headers)
 */
export const verifyResendWebhook = async (payload: string, headers: Headers) => {
  validateEnv({ name: 'RESEND_WEBHOOK_SECRET', value: ENV.RESEND.WEBHOOK_SECRET })
  const resend = getResend()

  try {
    return resend.webhooks.verify({
      payload,
      headers: {
        id: headers.get('svix-id') ?? '',
        timestamp: headers.get('svix-timestamp') ?? '',
        signature: headers.get('svix-signature') ?? '',
      },
      webhookSecret: ENV.RESEND.WEBHOOK_SECRET as string,
    })
  } catch (error) {
    console.error('Invalid Resend webhook signature:', getErrorMessage(error))

    return null
  }
}

interface ForwardReceivedEmailParams {
  emailId: string
  from: string
  to: string
  originalFrom?: string
}

/**
 * Forwards a received Resend inbound email to another address
 * @param emailId - The received email id from the `email.received` webhook
 * @param from - Address on the verified domain to send the forward from
 * @param to - Address to forward the email to
 * @param originalFrom - Original sender, shown in Gmail and used as Reply-To
 * @returns Object containing the result message and success status
 * @example
 * const result = await forwardReceivedEmail({
 *   emailId: 'abc123',
 *   from: 'hi@example.com',
 *   to: 'me@gmail.com',
 *   originalFrom: 'alice@example.com',
 * })
 * console.log(result) // { message: 'Email forwarded successfully', success: true }
 */
export const forwardReceivedEmail = async ({
  emailId,
  from,
  to,
  originalFrom,
}: ForwardReceivedEmailParams) => {
  try {
    if (!isProd) {
      console.log('Skipped forwarding received email in non-prod', {
        emailId,
        from,
        to,
        originalFrom,
      })

      return { message: 'Email forwarded successfully', success: true }
    }

    const resend = getResend()
    const { data: email, error: getError } = await resend.emails.receiving.get(emailId)

    if (getError || !email) {
      console.error('Error loading received email:', getError)

      return { error: getError?.message ?? 'Failed to load received email', success: false }
    }

    const sender = originalFrom ?? email.from
    const { email: replyTo } = parseEmailAddress(sender)
    const senderLine = `From: ${sender}`
    const text = email.text ? `${senderLine}\n\n${email.text}` : senderLine
    const html = email.html
      ? `<p>${escapeHtml(senderLine)}</p>${email.html}`
      : `<p>${escapeHtml(senderLine)}</p>`

    let attachments:
      { filename?: string; content: Buffer; contentType: string; contentId?: string }[] | undefined

    if (email.attachments.length > 0) {
      const { data: list } = await resend.emails.receiving.attachments.list({ emailId })

      if (list?.data.length) {
        attachments = await Promise.all(
          list.data.map(async (attachment) => {
            const response = await fetch(attachment.download_url)
            const content = Buffer.from(await response.arrayBuffer())

            return {
              filename: attachment.filename,
              content,
              contentType: attachment.content_type,
              contentId: attachment.content_id,
            }
          }),
        )
      }
    }

    const { data, error } = await resend.emails.send({
      from: formatForwardFrom(sender, from),
      to: [to],
      replyTo,
      subject: email.subject || '(no subject)',
      text,
      html,
      ...(attachments?.length ? { attachments } : {}),
    })

    if (error) {
      console.error('Error forwarding received email:', error)

      return { error: error.message, success: false }
    }

    console.log('Email forwarded successfully', JSON.stringify(data))

    return { message: 'Email forwarded successfully', success: true }
  } catch (error) {
    console.error('Error forwarding received email:', error)

    return {
      error: getErrorMessage(error),
      success: false,
    }
  }
}
