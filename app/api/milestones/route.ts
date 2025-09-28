// top of file
import { NextRequest, NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { z } from "zod";
import { verifyAccessFromRequest } from "@/lib/auth";

interface Env { DB: D1Database; TOKEN_ISSUER?: string }

// Accept the iOS payload (camelCase). Keep everything typed.
const PlanSchema = z.object({
  goal: z.string().min(1),
  timeframeStart: z.string().min(1).optional().nullable(),
  timeframeEnd: z.string().min(1).optional().nullable(),
  smartSpecific: z.string().optional().nullable(),
  smartMeasurable: z.string().optional().nullable(),
  smartAchievable: z.string().optional().nullable(),
  smartRelevant: z.string().optional().nullable(),
  smartTimeBound: z.string().optional().nullable(),
});

const MilestoneSchema = z.object({
  stableKey: z.string().min(1),
  title: z.string().min(1),
  notes: z.string().optional().nullable(),
  due: z.string().optional().nullable(),
  importancePoints: z.number().int().nonnegative(),
  isCompleted: z.boolean(),
  reminderIdentifier: z.string().optional().nullable(),
  reminderExternalIdentifier: z.string().optional().nullable(),
});

const PostBodySchema = z.object({
  plan: PlanSchema,
  milestones: z.array(MilestoneSchema).min(1),
  normalizeImportance: z.boolean().optional().default(true),
  activatePlan: z.boolean().optional().default(true),
}).passthrough();

export async function GET(req: NextRequest) {
  const { env } = getCloudflareContext();
  const { DB } = (env as unknown) as { DB: D1Database };

  try {
    const auth = await verifyAccessFromRequest(req);
    if (auth instanceof Response) return auth;
    const { appleSub } = auth;

    // --- parse query ---
    type Status = "all" | "open" | "completed";
    const url = new URL(req.url);
    const includePlan = boolParam(url.searchParams.get("includePlan"));
    const activeOnly = boolParam(url.searchParams.get("active"));
    const planIdParam = url.searchParams.get("planId");
    const statusParam = (url.searchParams.get("status") ?? "all") as Status;
    const status: Status =
      statusParam === "open" || statusParam === "completed" ? statusParam : "all";

    // If planId provided, use it. Else if active=1, look up the active plan.
    let planId: number | null = null;
    if (planIdParam != null) {
      const n = Number(planIdParam);
      if (!Number.isFinite(n) || n <= 0) {
        return NextResponse.json({ error: "Invalid planId" }, { status: 400 });
      }
      planId = n;
    } else if (activeOnly) {
      const p = await DB.prepare(
        `SELECT id
           FROM plans
          WHERE apple_sub = ? AND is_active = 1
          ORDER BY created_at DESC
          LIMIT 1`
      )
        .bind(appleSub)
        .first<{ id: number }>();
      planId = p?.id ?? null;
    }

    // --- optionally load plan header ---
    type PlanRow = {
      id: number;
      appleSub: string;
      goal: string;
      timeframeStart: string | null;
      timeframeEnd: string | null;
      smartSpecific: string | null;
      smartMeasurable: string | null;
      smartAchievable: string | null;
      smartRelevant: string | null;
      smartTimeBound: string | null;
      isActive: number;
      createdAt: string;
      updatedAt: string;
    };

    let planDto:
      | {
          id: number;
          appleSub: string;
          goal: string;
          timeframeStart: string | null;
          timeframeEnd: string | null;
          smartSpecific: string | null;
          smartMeasurable: string | null;
          smartAchievable: string | null;
          smartRelevant: string | null;
          smartTimeBound: string | null;
          isActive: boolean;
          createdAt: string;
          updatedAt: string;
        }
      | null = null;

    if (includePlan) {
      let planRow: PlanRow | null = null;

      if (planId != null) {
        planRow = await DB.prepare(
          `SELECT id,
                  apple_sub AS appleSub,
                  goal,
                  timeframe_start AS timeframeStart,
                  timeframe_end   AS timeframeEnd,
                  smart_specific  AS smartSpecific,
                  smart_measurable AS smartMeasurable,
                  smart_achievable AS smartAchievable,
                  smart_relevant   AS smartRelevant,
                  smart_time_bound AS smartTimeBound,
                  is_active        AS isActive,
                  created_at       AS createdAt,
                  updated_at       AS updatedAt
             FROM plans
            WHERE id = ? AND apple_sub = ?`
        )
          .bind(planId, appleSub)
          .first<PlanRow>();
      } else if (activeOnly) {
        planRow = await DB.prepare(
          `SELECT id,
                  apple_sub AS appleSub,
                  goal,
                  timeframe_start AS timeframeStart,
                  timeframe_end   AS timeframeEnd,
                  smart_specific  AS smartSpecific,
                  smart_measurable AS smartMeasurable,
                  smart_achievable AS smartAchievable,
                  smart_relevant   AS smartRelevant,
                  smart_time_bound AS smartTimeBound,
                  is_active        AS isActive,
                  created_at       AS createdAt,
                  updated_at       AS updatedAt
             FROM plans
            WHERE apple_sub = ? AND is_active = 1
            ORDER BY created_at DESC
            LIMIT 1`
        )
          .bind(appleSub)
          .first<PlanRow>();
        planId = planRow?.id ?? planId; // propagate if found
      }

      if (planRow) {
        planDto = {
          ...planRow,
          isActive: planRow.isActive === 1,
        };
      }
    }

    // --- build milestones query ---
    type MsRow = {
      id: number;
      appleSub: string;
      planId: number;
      stableKey: string;
      title: string;
      notes: string | null;
      dueTs: string | null;
      importancePoints: number;
      isCompleted: number;
      completedAt: string | null;
      completedSource: string | null;
      reminderIdentifier: string | null;
      reminderExternalIdentifier: string | null;
      lastSyncedAt: string | null;
      createdAt: string;
      updatedAt: string;
    };

    let where = `apple_sub = ?`;
    const binds: (string | number | null)[] = [appleSub];
    if (planId != null) {
      where += ` AND plan_id = ?`;
      binds.push(planId);
    }
    if (status === "open") {
      where += ` AND is_completed = 0`;
    } else if (status === "completed") {
      where += ` AND is_completed = 1`;
    }

    const { results } = await DB.prepare(
      `SELECT id,
              apple_sub AS appleSub,
              plan_id   AS planId,
              stable_key AS stableKey,
              title,
              notes,
              due_ts    AS dueTs,
              importance_points AS importancePoints,
              is_completed AS isCompleted,
              completed_at AS completedAt,
              completed_source AS completedSource,
              reminder_identifier AS reminderIdentifier,
              reminder_external_identifier AS reminderExternalIdentifier,
              last_synced_at AS lastSyncedAt,
              created_at AS createdAt,
              updated_at AS updatedAt
         FROM milestones
        WHERE ${where}
        ORDER BY is_completed ASC,
                 COALESCE(due_ts, '9999-12-31T23:59:59Z') ASC,
                 importance_points DESC,
                 title ASC`
    )
      .bind(...binds)
      .all<MsRow>();

    const milestones =
      (results ?? []).map((r) => ({
        ...r,
        isCompleted: r.isCompleted === 1,
      })) ?? [];

    return NextResponse.json({
      plan: planDto,
      milestones,
    });
  } catch (err) {
    console.error("GET /api/milestones error:", err);
    return NextResponse.json({ error: "Failed to fetch milestones" }, { status: 500 });
  }
}

// --- helpers (file-local) ---

function boolParam(v: string | null): boolean {
  if (v == null) return false;
  const s = v.toLowerCase();
  return s === "1" || s === "true" || s === "yes";
}

export async function POST(req: NextRequest) {
  const { env } = getCloudflareContext();
  const { DB } = (env as unknown) as Env;

  try {
    const auth = await verifyAccessFromRequest(req);
    if (auth instanceof Response) return auth;
    const { appleSub } = auth;

    // --- parse body (accept only the iOS shape) ---
    let bodyJSON: unknown;
    try {
      bodyJSON = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }

    const parsed = PostBodySchema.safeParse(bodyJSON);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid body", details: parsed.error.flatten() },
        { status: 400 },
      );
    }
    const { plan, milestones, normalizeImportance, activatePlan } = parsed.data;

    // Optional: normalize total importance to 1000
    const ms = normalizeImportance
      ? normalizeImportance1000(milestones)
      : milestones;

    // --- upsert plan (is_active based on activatePlan) ---
    // Allow multiple plans; app decides which is active
    const insertPlan = await DB.prepare(
      `INSERT INTO plans
        (apple_sub, goal, timeframe_start, timeframe_end,
         smart_specific, smart_measurable, smart_achievable, smart_relevant, smart_time_bound,
         is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    ).bind(
      appleSub,
      plan.goal,
      plan.timeframeStart ?? null,
      plan.timeframeEnd ?? null,
      plan.smartSpecific ?? null,
      plan.smartMeasurable ?? null,
      plan.smartAchievable ?? null,
      plan.smartRelevant ?? null,
      plan.smartTimeBound ?? null,
      activatePlan ? 1 : 0
    ).run();

    // D1 returns last_row_id on .meta
    const planId = Number(insertPlan.meta.last_row_id);

    // Optionally deactivate other plans if this becomes active
    if (activatePlan) {
      await DB.prepare(
        `UPDATE plans
           SET is_active = CASE WHEN id = ? THEN 1 ELSE 0 END,
               updated_at = CURRENT_TIMESTAMP
         WHERE apple_sub = ?`
      ).bind(planId, appleSub).run();
    }

    // --- insert milestones for this plan ---
    // (dedupe per plan_id + stable_key)
    const nowISO = new Date().toISOString();
    const stmts: D1PreparedStatement[] = ms.map(m =>
      DB.prepare(
        `INSERT INTO milestones
           (apple_sub, plan_id, stable_key, title, notes, due_ts,
            importance_points, is_completed, completed_at, completed_source,
            reminder_identifier, reminder_external_identifier, last_synced_at,
            created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'server', ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
         ON CONFLICT(plan_id, stable_key) DO UPDATE SET
           title = excluded.title,
           notes = excluded.notes,
           due_ts = excluded.due_ts,
           importance_points = excluded.importance_points,
           is_completed = excluded.is_completed,
           completed_at = excluded.completed_at,
           completed_source = 'server',
           reminder_identifier = COALESCE(excluded.reminder_identifier, reminder_identifier),
           reminder_external_identifier = COALESCE(excluded.reminder_external_identifier, reminder_external_identifier),
           last_synced_at = excluded.last_synced_at,
           updated_at = CURRENT_TIMESTAMP`
      ).bind(
        appleSub,
        planId,
        m.stableKey,
        m.title,
        m.notes ?? null,
        m.due ?? null,
        m.importancePoints,
        m.isCompleted ? 1 : 0,
        m.isCompleted ? (m.due ?? nowISO) : null, // or null; adjust if you prefer no auto-completed timestamp
        m.reminderIdentifier ?? null,
        m.reminderExternalIdentifier ?? null,
        nowISO
      )
    );

    await DB.batch(stmts);

    // Fetch created rows to return (plan and milestones)
    const planRow = await DB.prepare(
      `SELECT id, apple_sub as appleSub, goal,
              timeframe_start as timeframeStart, timeframe_end as timeframeEnd,
              smart_specific as smartSpecific, smart_measurable as smartMeasurable,
              smart_achievable as smartAchievable, smart_relevant as smartRelevant, smart_time_bound as smartTimeBound,
              is_active as isActive, created_at as createdAt, updated_at as updatedAt
         FROM plans WHERE id = ?`
    ).bind(planId).first<{
      id: number; appleSub: string; goal: string;
      timeframeStart: string | null; timeframeEnd: string | null;
      smartSpecific: string | null; smartMeasurable: string | null;
      smartAchievable: string | null; smartRelevant: string | null; smartTimeBound: string | null;
      isActive: number; createdAt: string; updatedAt: string;
    }>();

    const { results: milestoneRows } = await DB.prepare(
      `SELECT id, apple_sub as appleSub, plan_id as planId, stable_key as stableKey,
              title, notes, due_ts as dueTs, importance_points as importancePoints,
              is_completed as isCompleted, completed_at as completedAt, completed_source as completedSource,
              reminder_identifier as reminderIdentifier, reminder_external_identifier as reminderExternalIdentifier,
              last_synced_at as lastSyncedAt, created_at as createdAt, updated_at as updatedAt
         FROM milestones WHERE plan_id = ? ORDER BY COALESCE(due_ts, '9999-12-31') ASC`
    ).bind(planId).all<{
      id: number; appleSub: string; planId: number; stableKey: string;
      title: string; notes: string | null; dueTs: string | null; importancePoints: number;
      isCompleted: number; completedAt: string | null; completedSource: string | null;
      reminderIdentifier: string | null; reminderExternalIdentifier: string | null;
      lastSyncedAt: string | null; createdAt: string; updatedAt: string;
    }>();

    return NextResponse.json({
      ok: true,
      plan: planRow && {
        ...planRow,
        isActive: planRow.isActive === 1,
      },
      milestones: (milestoneRows ?? []).map(r => ({ ...r, isCompleted: r.isCompleted === 1 })),
      pointsAwarded: null,
      totalPoints: null,
    });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: "Failed to create milestones" }, { status: 500 });
  }
}

// --- helpers ---

function normalizeImportance1000(ms: z.infer<typeof MilestoneSchema>[]): z.infer<typeof MilestoneSchema>[] {
  const sum = ms.reduce((a, b) => a + b.importancePoints, 0);
  if (sum === 1000 || sum === 0) return ms;
  const scale = 1000 / sum;
  // Round but keep total 1000 by adjusting largest remainder
  const scaled = ms.map(m => ({ m, raw: m.importancePoints * scale }));
  const ints = scaled.map(s => Math.floor(s.raw));
  const remainder = 1000 - ints.reduce((a, b) => a + b, 0);
  const order = scaled
    .map((s, i) => ({ i, frac: s.raw - Math.floor(s.raw) }))
    .sort((a, b) => b.frac - a.frac);
  for (let k = 0; k < remainder; k++) {
    ints[order[k].i] += 1;
  }
  return ms.map((m, i) => ({ ...m, importancePoints: ints[i] }));
}