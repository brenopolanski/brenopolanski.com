import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { siteConfig } from '@/config/site'
import { forwardReceivedEmail, verifyResendWebhook } from '@/lib/resend'

export async function POST(request: NextRequest) {
  try {
    const event = await verifyResendWebhook(await request.text(), request.headers)

    if (!event) {
      return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
    }

    if (event.type !== 'email.received') {
      return NextResponse.json({})
    }

    const contact = siteConfig.author.emails.contact.toLowerCase()
    const isContactInbox = event.data.to.some((address) => address.toLowerCase() === contact)

    if (!isContactInbox) {
      return NextResponse.json({})
    }

    const result = await forwardReceivedEmail({
      emailId: event.data.email_id,
      from: siteConfig.author.emails.contact,
      to: siteConfig.author.emails.personal,
      originalFrom: event.data.from,
    })

    if (!result.success) {
      return NextResponse.json(
        { error: result.error ?? 'Failed to forward email' },
        { status: 500 },
      )
    }

    return NextResponse.json({ message: result.message })
  } catch (error) {
    console.error('Resend inbound error:', error)

    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
