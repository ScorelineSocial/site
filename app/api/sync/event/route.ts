// app/api/sync/event/route.ts
import { NextRequest } from 'next/server'
import { getCloudflareContext } from '@opennextjs/cloudflare'
import { z } from 'zod'
import { verifyAccessFromRequest } from '@/lib/auth'

interface Env { DB: D1Database; TOKEN_ISSUER?: string }

const EventSchema = z.object({
  stableKey: z.string().min(1),
  calendarId: z.string().min(1),
  eventIdentifier: z.string().optional().nullable(),
  title: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
  start: z.string().min(1),
  end: z.string().min(1),
  allDay: z.boolean(),
  isBusy: z.boolean(),
})

const DeleteSchema = z.object({
  stableKey: z.string().min(1),
})

export async function POST(req: NextRequest) {
  const { env } = getCloudflareContext()
  const { DB } = (env as unknown) as Env

  try {
    const auth = await verifyAccessFromRequest(req)
    if (auth instanceof Response) return auth
    const { appleSub } = auth

    const parsed = EventSchema.safeParse(await req.json())
    if (!parsed.success) {
      return new Response(JSON.stringify({ error: 'Invalid body', details: parsed.error.flatten() }), {
        status: 400, headers: { 'content-type': 'application/json' },
      })
    }
    const e = parsed.data

    const user = await DB.prepare('SELECT id FROM users WHERE apple_sub = ?')
      .bind(appleSub)
      .first<{ id: number }>()
    if (!user) {
      return new Response(JSON.stringify({ error: 'User not found' }), {
        status: 404, headers: { 'content-type': 'application/json' },
      })
    }

    await DB.prepare(
      `INSERT INTO shadow_events
        (apple_sub, stable_key, calendar_id, event_identifier, title, notes, start_ts, end_ts, is_all_day, is_busy, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       ON CONFLICT(apple_sub, stable_key) DO UPDATE SET
         calendar_id = excluded.calendar_id,
         event_identifier = excluded.event_identifier,
         title = excluded.title,
         notes = excluded.notes,
         start_ts = excluded.start_ts,
         end_ts = excluded.end_ts,
         is_all_day = excluded.is_all_day,
         is_busy = excluded.is_busy,
         updated_at = CURRENT_TIMESTAMP`
    )
      .bind(
        appleSub,
        e.stableKey,
        e.calendarId,
        e.eventIdentifier ?? null,
        e.title ?? null,
        e.notes ?? null,
        e.start,
        e.end,
        e.allDay ? 1 : 0,
        e.isBusy ? 1 : 0
      )
      .run()

    return new Response(JSON.stringify({ ok: true }), {
      headers: { 'content-type': 'application/json' },
    })
  } catch (err: unknown) {
    console.error(err)
    return new Response(JSON.stringify({ error: 'Failed to sync event' }), {
      status: 500, headers: { 'content-type': 'application/json' },
    })
  }
}

export async function DELETE(req: NextRequest) {
  const { env } = getCloudflareContext()
  const { DB } = (env as unknown) as Env

  try {
    const auth = await verifyAccessFromRequest(req)
    if (auth instanceof Response) return auth
    const { appleSub } = auth

    const parsed = DeleteSchema.safeParse(await req.json())
    if (!parsed.success) {
      return new Response(JSON.stringify({ error: 'Invalid body', details: parsed.error.flatten() }), {
        status: 400, headers: { 'content-type': 'application/json' },
      })
    }
    const { stableKey } = parsed.data

    await DB.prepare(`DELETE FROM shadow_events WHERE apple_sub = ? AND stable_key = ?`)
      .bind(appleSub, stableKey)
      .run()

    return new Response(JSON.stringify({ ok: true }), {
      headers: { 'content-type': 'application/json' },
    })
  } catch (err: unknown) {
    console.error(err)
    return new Response(JSON.stringify({ error: 'Failed to delete event' }), {
      status: 500, headers: { 'content-type': 'application/json' },
    })
  }
}
