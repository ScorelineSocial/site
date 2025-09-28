import { NextRequest, NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { z } from "zod";
import { verifyAccessFromRequest } from "@/lib/auth";

interface Env { DB: D1Database; TOKEN_ISSUER?: string }

const DeltaSchema = z.object({
  stableKey: z.string().min(1),
  isCompleted: z.boolean(),
  completedAt: z.string().optional().nullable(),
  reminderIdentifier: z.string().optional().nullable(),
  reminderExternalIdentifier: z.string().optional().nullable(),
});

export async function POST(req: NextRequest) {
  const { env } = getCloudflareContext();
  const { DB } = (env as unknown) as Env;

  try {
    const auth = await verifyAccessFromRequest(req);
    if (auth instanceof Response) return auth;
    const { appleSub } = auth;

    const json = await req.json();
    const parsed = z.array(DeltaSchema).safeParse(json);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid body", details: parsed.error.flatten() }, { status: 400 });
    }
    const deltas = parsed.data;

    // Build statements — no manual BEGIN/COMMIT; D1 will execute atomically per statement.
    const stmts: D1PreparedStatement[] = [];
    const nowISO = new Date().toISOString();

    for (const d of deltas) {
      // Update by (apple_sub, stable_key). We don't require plan_id here.
      stmts.push(
        DB.prepare(
          `UPDATE milestones
             SET is_completed = ?, 
                 completed_at = ?,
                 completed_source = 'reminders',
                 reminder_identifier = COALESCE(?, reminder_identifier),
                 reminder_external_identifier = COALESCE(?, reminder_external_identifier),
                 last_synced_at = ?,
                 updated_at = CURRENT_TIMESTAMP
           WHERE apple_sub = ? AND stable_key = ?`
        ).bind(
          d.isCompleted ? 1 : 0,
          d.isCompleted ? (d.completedAt ?? nowISO) : null,
          d.reminderIdentifier ?? null,
          d.reminderExternalIdentifier ?? null,
          nowISO,
          appleSub,
          d.stableKey
        )
      );
    }

    // Execute in a single batch (D1 wraps this safely)
    if (stmts.length > 0) {
      await DB.batch(stmts);
    }

    // Return updated rows for caller convenience
    const { results } = await DB.prepare(
      `SELECT id, apple_sub as appleSub, plan_id as planId, stable_key as stableKey,
              title, notes, due_ts as dueTs, importance_points as importancePoints,
              is_completed as isCompleted, completed_at as completedAt, completed_source as completedSource,
              reminder_identifier as reminderIdentifier, reminder_external_identifier as reminderExternalIdentifier,
              last_synced_at as lastSyncedAt, created_at as createdAt, updated_at as updatedAt
         FROM milestones WHERE apple_sub = ?`
    ).bind(appleSub).all<{
      id: number; appleSub: string; planId: number; stableKey: string;
      title: string; notes: string | null; dueTs: string | null; importancePoints: number;
      isCompleted: number; completedAt: string | null; completedSource: string | null;
      reminderIdentifier: string | null; reminderExternalIdentifier: string | null;
      lastSyncedAt: string | null; createdAt: string; updatedAt: string;
    }>();

    return NextResponse.json({
      ok: true,
      updated: (results ?? []).map(r => ({ ...r, isCompleted: r.isCompleted === 1 })),
      totalPoints: null,
    });
  } catch (err) {
    console.error("POST /api/milestones/sync error:", err);
    return NextResponse.json({ error: "Failed to sync milestones" }, { status: 500 });
  }
}