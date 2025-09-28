// app/api/sync/reminder/route.ts
import { NextRequest } from 'next/server'
import { getCloudflareContext } from '@opennextjs/cloudflare'
import { z } from 'zod'
import { verifyAccessFromRequest } from '@/lib/auth'

interface Env { DB: D1Database; TOKEN_ISSUER?: string }

const ReminderSchema = z.object({
  stableKey: z.string().min(1),
  reminderIdentifier: z.string().optional().nullable(),
  title: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
  due: z.string().optional().nullable(),
  isCompleted: z.boolean(),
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

    const parsed = ReminderSchema.safeParse(await req.json())
    if (!parsed.success) {
      return new Response(JSON.stringify({ error: 'Invalid body', details: parsed.error.flatten() }), {
        status: 400, headers: { 'content-type': 'application/json' },
      })
    }
    const r = parsed.data

    const user = await DB.prepare('SELECT id FROM users WHERE apple_sub = ?')
      .bind(appleSub)
      .first<{ id: number }>()
    if (!user) {
      return new Response(JSON.stringify({ error: 'User not found' }), {
        status: 404, headers: { 'content-type': 'application/json' },
      })
    }

    await DB.prepare(
      `INSERT INTO shadow_reminders
        (apple_sub, stable_key, reminder_identifier, title, notes, due_ts, is_completed, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       ON CONFLICT(apple_sub, stable_key) DO UPDATE SET
         reminder_identifier = excluded.reminder_identifier,
         title = excluded.title,
         notes = excluded.notes,
         due_ts = excluded.due_ts,
         is_completed = excluded.is_completed,
         updated_at = CURRENT_TIMESTAMP`
    )
      .bind(
        appleSub,
        r.stableKey,
        r.reminderIdentifier ?? null,
        r.title ?? null,
        r.notes ?? null,
        r.due ?? null,
        r.isCompleted ? 1 : 0
      )
      .run()

    return new Response(JSON.stringify({ ok: true }), {
      headers: { 'content-type': 'application/json' },
    })
  } catch (err: unknown) {
    console.error(err)
    return new Response(JSON.stringify({ error: 'Failed to sync reminder' }), {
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

    await DB.prepare(`DELETE FROM shadow_reminders WHERE apple_sub = ? AND stable_key = ?`)
      .bind(appleSub, stableKey)
      .run()

    return new Response(JSON.stringify({ ok: true }), {
      headers: { 'content-type': 'application/json' },
    })
  } catch (err: unknown) {
    console.error(err)
    return new Response(JSON.stringify({ error: 'Failed to delete reminder' }), {
      status: 500, headers: { 'content-type': 'application/json' },
    })
  }
}
