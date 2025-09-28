// app/api/milestones/route.ts

// ============ Imports ============
import { NextRequest, NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { z } from "zod";
import { verifyAccessFromRequest } from "@/lib/auth";

// ============ Cloudflare D1 typings (minimal, no any/unknown) ============
interface D1ExecMeta { last_row_id: number; changes: number }
interface D1ExecResult<T> { results: T[]; success: boolean; meta: D1ExecMeta }
interface D1PreparedStatement {
  bind: (...values: (string | number | null)[]) => D1PreparedStatement;
  first: <T>() => Promise<T | null>;
  run: () => Promise<{ success: boolean; meta: D1ExecMeta }>;
  all:  <T>() => Promise<D1ExecResult<T>>;
}
interface D1Database {
  prepare: (query: string) => D1PreparedStatement;
  batch: (statements: D1PreparedStatement[]) => Promise<Array<{ success: boolean; meta: D1ExecMeta }>>;
}
interface Env { DB: D1Database; TOKEN_ISSUER?: string }

// ============ Schemas (camelCase payloads from iOS) ============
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

// ============ Row & DTO types ============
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

type PlanDTO = Omit<PlanRow, "isActive"> & { isActive: boolean };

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

type MsDTO = Omit<MsRow, "isCompleted"> & { isCompleted: boolean };

// ============ Helpers ============
function boolParam(v: string | null): boolean {
  if (v == null) return false;
  const s = v.trim().toLowerCase();
  return s === "1" || s === "true" || s === "yes";
}

function normalizeImportance1000(ms: z.infer<typeof MilestoneSchema>[]): z.infer<typeof MilestoneSchema>[] {
  const sum = ms.reduce((a, b) => a + b.importancePoints, 0);
  if (sum === 1000 || sum === 0) return ms;
  const scale = 1000 / sum;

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

async function fetchPlanRowsByIds(DB: D1Database, ids: number[], appleSub: string): Promise<PlanRow[]> {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => "?").join(",");
  const binds: (string | number | null)[] = [...ids, appleSub];

  const { results } = await DB.prepare(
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
      WHERE id IN (${placeholders}) AND apple_sub = ?
      ORDER BY created_at DESC`
  ).bind(...binds).all<PlanRow>();

  return results ?? [];
}

async function fetchActivePlanIds(DB: D1Database, appleSub: string): Promise<number[]> {
  const { results } = await DB.prepare(
    `SELECT id
       FROM plans
      WHERE apple_sub = ? AND is_active = 1
      ORDER BY created_at DESC`
  ).bind(appleSub).all<{ id: number }>();
  return (results ?? []).map(r => r.id);
}

// ============ GET ============
export async function GET(req: NextRequest) {
  const { env } = getCloudflareContext();
  const { DB } = (env as unknown) as { DB: D1Database };

  try {
    const auth = await verifyAccessFromRequest(req);
    if (auth instanceof Response) return auth;
    const { appleSub } = auth;

    type Status = "all" | "open" | "completed";
    const url = new URL(req.url);

    // Back-compat: support includePlan=1; new param includePlans=1
    const includePlanLegacy = boolParam(url.searchParams.get("includePlan"));
    const includePlans = includePlanLegacy || boolParam(url.searchParams.get("includePlans"));

    const activeOnly = boolParam(url.searchParams.get("active"));
    const planIdParam = url.searchParams.get("planId");
    const statusParam = (url.searchParams.get("status") ?? "all").toLowerCase();
    const status: Status =
      statusParam === "open" || statusParam === "completed" ? (statusParam as Status) : "all";

    // Determine scope of plan IDs
    let scopedPlanIds: number[] | null = null; // null means "all plans for user"

    if (planIdParam != null) {
      const n = Number(planIdParam);
      if (!Number.isFinite(n) || n <= 0) {
        return NextResponse.json({ error: "Invalid planId" }, { status: 400 });
      }
      scopedPlanIds = [n];
    } else if (activeOnly) {
      scopedPlanIds = await fetchActivePlanIds(DB, appleSub); // may be []
    } else {
      // all plans for user
      scopedPlanIds = null;
    }

    // Optionally load plan headers
    let plansDTO: PlanDTO[] = [];
    let singlePlanDTO: PlanDTO | null = null;

    if (includePlans) {
      if (scopedPlanIds === null) {
        // Load all plans (headers) for user
        const { results } = await DB.prepare(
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
            WHERE apple_sub = ?
            ORDER BY is_active DESC, created_at DESC`
        ).bind(appleSub).all<PlanRow>();

        plansDTO = (results ?? []).map(r => ({ ...r, isActive: r.isActive === 1 }));
      } else {
        const rows = await fetchPlanRowsByIds(DB, scopedPlanIds, appleSub);
        plansDTO = rows.map(r => ({ ...r, isActive: r.isActive === 1 }));
      }

      if (plansDTO.length === 1) {
        singlePlanDTO = plansDTO[0];
      }
    } else if (scopedPlanIds && scopedPlanIds.length === 1) {
      // load just the single plan for back-compat when not asking for plans array
      const rows = await fetchPlanRowsByIds(DB, scopedPlanIds, appleSub);
      if (rows.length === 1) {
        singlePlanDTO = { ...rows[0], isActive: rows[0].isActive === 1 };
      }
    }

    // Build milestones query
    const binds: (string | number | null)[] = [appleSub];
    let where = "m.apple_sub = ?";

    if (scopedPlanIds === null) {
      // no plan filter
    } else if (scopedPlanIds.length === 0) {
      // No active plans → return empty list fast
      return NextResponse.json({
        plans: includePlans ? plansDTO : undefined,
        plan: singlePlanDTO ?? undefined,
        milestones: [] as MsDTO[],
      });
    } else {
      const placeholders = scopedPlanIds.map(() => "?").join(",");
      where += ` AND m.plan_id IN (${placeholders})`;
      binds.push(...scopedPlanIds);
    }

    if (status === "open") {
      where += " AND m.is_completed = 0";
    } else if (status === "completed") {
      where += " AND m.is_completed = 1";
    }

    const { results } = await DB.prepare(
      `SELECT m.id,
              m.apple_sub AS appleSub,
              m.plan_id   AS planId,
              m.stable_key AS stableKey,
              m.title,
              m.notes,
              m.due_ts    AS dueTs,
              m.importance_points AS importancePoints,
              m.is_completed AS isCompleted,
              m.completed_at AS completedAt,
              m.completed_source AS completedSource,
              m.reminder_identifier AS reminderIdentifier,
              m.reminder_external_identifier AS reminderExternalIdentifier,
              m.last_synced_at AS lastSyncedAt,
              m.created_at AS createdAt,
              m.updated_at AS updatedAt
         FROM milestones m
        WHERE ${where}
        ORDER BY m.is_completed ASC,
                 COALESCE(m.due_ts, '9999-12-31T23:59:59Z') ASC,
                 m.importance_points DESC,
                 m.title ASC`
    ).bind(...binds).all<MsRow>();

    const milestones: MsDTO[] = (results ?? []).map(r => ({ ...r, isCompleted: r.isCompleted === 1 }));

    return NextResponse.json({
      plans: includePlans ? plansDTO : undefined,
      plan: singlePlanDTO ?? undefined, // back-compat when scope is a single plan
      milestones,
    });
  } catch (err) {
    console.error("GET /api/milestones error:", err);
    return NextResponse.json({ error: "Failed to fetch milestones" }, { status: 500 });
  }
}

// ============ POST ============
export async function POST(req: NextRequest) {
  const { env } = getCloudflareContext();
  const { DB } = (env as unknown) as Env;

  try {
    const auth = await verifyAccessFromRequest(req);
    if (auth instanceof Response) return auth;
    const { appleSub } = auth;

    // Parse body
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

    const ms = normalizeImportance ? normalizeImportance1000(milestones) : milestones;

    // Insert plan — IMPORTANT: do NOT deactivate others (allow multiple active)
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

    const planId = Number(insertPlan.meta.last_row_id);

    // Insert/Upsert milestones for this plan
    const nowISO = new Date().toISOString();
    const stmts: D1PreparedStatement[] = ms.map((m) =>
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
        m.isCompleted ? (m.due ?? nowISO) : null,
        m.reminderIdentifier ?? null,
        m.reminderExternalIdentifier ?? null,
        nowISO
      )
    );

    await DB.batch(stmts);

    // Return created plan & its milestones (headers only for the created plan)
    const planRow = await DB.prepare(
      `SELECT id,
              apple_sub as appleSub,
              goal,
              timeframe_start as timeframeStart,
              timeframe_end as timeframeEnd,
              smart_specific as smartSpecific,
              smart_measurable as smartMeasurable,
              smart_achievable as smartAchievable,
              smart_relevant as smartRelevant,
              smart_time_bound as smartTimeBound,
              is_active as isActive,
              created_at as createdAt,
              updated_at as updatedAt
         FROM plans
        WHERE id = ?`
    ).bind(planId).first<PlanRow>();

    const { results: milestoneRows } = await DB.prepare(
      `SELECT id,
              apple_sub as appleSub,
              plan_id as planId,
              stable_key as stableKey,
              title,
              notes,
              due_ts as dueTs,
              importance_points as importancePoints,
              is_completed as isCompleted,
              completed_at as completedAt,
              completed_source as completedSource,
              reminder_identifier as reminderIdentifier,
              reminder_external_identifier as reminderExternalIdentifier,
              last_synced_at as lastSyncedAt,
              created_at as createdAt,
              updated_at as updatedAt
         FROM milestones
        WHERE plan_id = ?
        ORDER BY COALESCE(due_ts, '9999-12-31T23:59:59Z') ASC, importance_points DESC, title ASC`
    ).bind(planId).all<MsRow>();

    return NextResponse.json({
      ok: true,
      plan: planRow ? { ...planRow, isActive: planRow.isActive === 1 } as PlanDTO : null,
      milestones: (milestoneRows ?? []).map(r => ({ ...r, isCompleted: r.isCompleted === 1 })) as MsDTO[],
      pointsAwarded: null,
      totalPoints: null,
    });
  } catch (err) {
    console.error("POST /api/milestones error:", err);
    return NextResponse.json({ error: "Failed to create milestones" }, { status: 500 });
  }
}
