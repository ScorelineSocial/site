// app/api/plan/route.ts

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { generateObject } from "ai";
// import { openai } from "@ai-sdk/openai";
import { google } from "@ai-sdk/google";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import {
  verifyAccessToken,
  getIssuerFromEnv,
  getAccessSecretFromEnv,
} from "@/lib/auth";

/* ========= DB rows ========= */
type DbEventRow = {
  stable_key: string;
  calendar_id: string;
  event_identifier: string | null;
  title: string | null;
  notes: string | null;
  start_ts: string;
  end_ts: string;
  is_all_day: number; // 0/1
  is_busy: number; // 0/1
};
type DbReminderRow = {
  stable_key: string;
  reminder_identifier: string | null;
  title: string | null;
  notes: string | null;
  due_ts: string | null;
  is_completed: number; // 0/1
};

/* ========= Public shapes ========= */
type SyncEvent = {
  stableKey: string;
  calendarId: string;
  eventIdentifier: string | null;
  title: string | null;
  notes: string | null;
  start: string; // ISO
  end: string; // ISO
  allDay: boolean;
  isBusy: boolean;
};
type SyncReminder = {
  stableKey: string;
  reminderIdentifier: string | null;
  title: string | null;
  notes: string | null;
  due: string | null; // ISO | null
  isCompleted: boolean;
};

/* ========= Schemas ========= */
const dateOrDateTime = z
  .string()
  .refine(
    (s) => /^\d{4}-\d{2}-\d{2}(T.*)?$/.test(s),
    "Must be YYYY-MM-DD or ISO datetime"
  );

const planningInputSchema = z.object({
  goal: z.string().min(3, "Goal is required"),
  timeframe: z.object({
    start: dateOrDateTime,
    end: dateOrDateTime,
  }),
  userSteps: z.array(z.string().min(1)).optional(),
});

const isoOrDateOnly = z
  .string()
  .refine(
    (s) => /^\d{4}-\d{2}-\d{2}(T.*)?$/.test(s),
    "Must be YYYY-MM-DD or ISO datetime"
  );

const ConflictItemSchema = z.object({
  title: z.string().nullable(),
  start: isoOrDateOnly,
  end: isoOrDateOnly,
  allDay: z.boolean(),
});

const FreeBlockItemSchema = z.object({
  start: isoOrDateOnly,
  end: isoOrDateOnly,
});

// === What the FINAL response must contain (for Swift) ===
const MilestoneSchema = z.object({
  stableKey: z.string(),
  reminderIdentifier: z.string().nullable(), // always null from server
  title: z.string(),
  notes: z.string().nullable(),
  due: isoOrDateOnly,
  isCompleted: z.boolean(),
  /** NEW: importance score (0..1000); all milestones sum to 1000 */
  importancePoints: z.number().int().min(0).max(1000),
});

const WorkBlockSchema = z.object({
  start: isoOrDateOnly,
  end: isoOrDateOnly,
  focus: z.string(),
  relatedMilestoneKey: z.string().nullable(), // server will fill from IDX::<n>
});

const WorkDaySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  blocks: z.array(WorkBlockSchema),
});

const planningOutputSchema = z.object({
  status: z.literal("ok"),
  input: z.object({
    goal: z.string(),
    timeframe: z.object({
      start: z.string(),
      end: z.string(),
    }),
  }),
  smart_goal: z.object({
    statement: z.string(),
    specific: z.string(),
    measurable: z.string(),
    achievable: z.string(),
    relevant: z.string(),
    time_bound: z.string(),
  }),
  events_summary: z.object({
    conflicts: z.array(ConflictItemSchema),
    free_blocks: z.array(FreeBlockItemSchema),
  }),
  milestones: z.array(MilestoneSchema),
  work_plan: z.array(WorkDaySchema),
  assumptions: z.array(z.string()),
  risks: z.array(z.string()),
  notes: z.array(z.string()),
});

type PlanningInput = z.infer<typeof planningInputSchema>;
type PlanningOutput = z.infer<typeof planningOutputSchema>;

// === What the MODEL is allowed to return (NO keys/identifiers) ===
const ModelMilestoneSchema = z.object({
  // no stableKey, no reminderIdentifier
  title: z.string(),
  notes: z.string().nullable(),
  due: isoOrDateOnly,
  /** NEW: model must set an integer 0..1000; across all milestones, sum MUST be exactly 1000 */
  importancePoints: z.number().int().min(0).max(1000),
});

const ModelWorkBlockSchema = z.object({
  start: isoOrDateOnly,
  end: isoOrDateOnly,
  focus: z.string(),
  // Must be "IDX::<1-based index>" or null; server will remap to stableKey
  relatedMilestoneKey: z.string().nullable(),
});

const ModelWorkDaySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  blocks: z.array(ModelWorkBlockSchema),
});

const planningOutputModelSchema = z.object({
  status: z.literal("ok"),
  input: z.object({
    goal: z.string(),
    timeframe: z.object({
      start: z.string(),
      end: z.string(),
    }),
  }),
  smart_goal: z.object({
    statement: z.string(),
    specific: z.string(),
    measurable: z.string(),
    achievable: z.string(),
    relevant: z.string(),
    time_bound: z.string(),
  }),
  events_summary: z.object({
    conflicts: z.array(ConflictItemSchema),
    free_blocks: z.array(FreeBlockItemSchema),
  }),
  milestones: z.array(ModelMilestoneSchema),
  work_plan: z.array(ModelWorkDaySchema),
  assumptions: z.array(z.string()),
  risks: z.array(z.string()),
  notes: z.array(z.string()),
});
type PlanningOutputModel = z.infer<typeof planningOutputModelSchema>;

/* ========= ET helpers ========= */
function firstWeekdayOfMonthUTC(year: number, month1to12: number): number {
  return new Date(Date.UTC(year, month1to12 - 1, 1)).getUTCDay();
}
function nthSunday(year: number, month1to12: number, n: number): number {
  const w = firstWeekdayOfMonthUTC(year, month1to12);
  const firstSun = 1 + ((7 - w) % 7);
  return firstSun + 7 * (n - 1);
}
function isETDST(y: number, m: number, d: number): boolean {
  const dstStart = nthSunday(y, 3, 2);
  const dstEnd = nthSunday(y, 11, 1);
  if (m === 3 && d === dstStart) return true;
  if (m === 11 && d === dstEnd) return false;
  const afterStart = m > 3 || (m === 3 && d >= dstStart);
  const beforeEnd = m < 11 || (m === 11 && d < dstEnd);
  return afterStart && beforeEnd;
}
function toETDateOnly(input: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(input)) return input;
  const d = new Date(input);
  if (Number.isNaN(d.valueOf())) throw new Error("Invalid date");
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const dst = isETDST(y, m, day);
  const offsetMin = dst ? -240 : -300;
  const ms = d.getTime() - offsetMin * 60 * 1000;
  const dd = new Date(ms);
  const yy = dd.getUTCFullYear();
  const mm = String(dd.getUTCMonth() + 1).padStart(2, "0");
  const ddn = String(dd.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${ddn}`;
}
function etMidnightISO(ymd: string): string {
  const [ys, ms, ds] = ymd.split("-");
  const y = Number(ys), m = Number(ms), d = Number(ds);
  const dst = isETDST(y, m, d);
  const offsetMin = dst ? -240 : -300;
  const msUTC = Date.UTC(y, m - 1, d, 0, 0, 0) + -offsetMin * 60 * 1000;
  return new Date(msUTC).toISOString();
}
function daysBetweenET(a: string, b: string): number {
  const [ya, ma, da] = a.split("-").map(Number);
  const [yb, mb, db] = b.split("-").map(Number);
  const msA = Date.UTC(ya, ma - 1, da);
  const msB = Date.UTC(yb, mb - 1, db);
  const days = Math.round((msB - msA) / 86_400_000);
  if (days <= 0) throw new Error("End must be after start");
  return days;
}
function addDaysISO(iso: string, days: number): string {
  const d = new Date(iso);
  d.setUTCDate(d.getUTCDate() + days);
  d.setUTCMilliseconds(0);
  return d.toISOString();
}

/* ========= Helpers ========= */
function getBearerFromRequest(req: NextRequest): string | null {
  const hdr =
    req.headers.get("authorization") || req.headers.get("Authorization");
  if (hdr && hdr.startsWith("Bearer "))
    return hdr.slice("Bearer ".length).trim();
  const cookie = req.cookies.get("accessToken")?.value;
  return cookie ?? null;
}

async function fetchWindowData(
  DB: D1Database,
  appleSub: string,
  startISO: string,
  endISO: string
): Promise<{ events: SyncEvent[]; reminders: SyncReminder[] }> {
  const eventsSql = `
    SELECT stable_key, calendar_id, event_identifier, title, notes,
           start_ts, end_ts, is_all_day, is_busy
    FROM shadow_events
    WHERE apple_sub = ?
      AND start_ts < ?
      AND end_ts > ?
    ORDER BY start_ts ASC
  `;
  const evRes = await DB.prepare(eventsSql)
    .bind(appleSub, endISO, startISO)
    .all<DbEventRow>();
  const events: SyncEvent[] = (evRes.results ?? []).map((r) => ({
    stableKey: r.stable_key,
    calendarId: r.calendar_id,
    eventIdentifier: r.event_identifier,
    title: r.title,
    notes: r.notes,
    start: r.start_ts,
    end: r.end_ts,
    allDay: r.is_all_day === 1,
    isBusy: r.is_busy === 1,
  }));

  const remindersSql = `
    SELECT stable_key, reminder_identifier, title, notes, due_ts, is_completed
    FROM shadow_reminders
    WHERE apple_sub = ?
      AND (
        (due_ts IS NOT NULL AND due_ts >= ? AND due_ts < ?)
        OR due_ts IS NULL
      )
    ORDER BY
      CASE WHEN due_ts IS NULL THEN 1 ELSE 0 END,
      due_ts ASC
  `;
  const rmRes = await DB.prepare(remindersSql)
    .bind(appleSub, startISO, endISO)
    .all<DbReminderRow>();
  const reminders: SyncReminder[] = (rmRes.results ?? []).map((r) => ({
    stableKey: r.stable_key,
    reminderIdentifier: r.reminder_identifier,
    title: r.title,
    notes: r.notes,
    due: r.due_ts,
    isCompleted: r.is_completed === 1,
  }));

  return { events, reminders };
}

/* ========= Stable key generation ========= */
function toHex(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, "0");
  return s;
}
async function makeStableKey(parts: string[]): Promise<string> {
  const enc = new TextEncoder();
  const data = enc.encode(parts.join("|"));
  const hash = await crypto.subtle.digest("SHA-256", data);
  const hex = toHex(hash).slice(0, 32); // 128-bit prefix
  return `plan::${hex}`;
}

/** Replace "IDX::<n>" placeholders with actual milestone stableKeys */
function remapRelatedMilestoneKeys(
  workPlan: Array<z.infer<typeof ModelWorkDaySchema>>,
  stableKeys: string[]
): Array<z.infer<typeof WorkDaySchema>> {
  return workPlan.map((day) => ({
    date: day.date,
    blocks: day.blocks.map((b) => {
      let rel: string | null = b.relatedMilestoneKey ?? null;
      if (rel && /^IDX::\d+$/.test(rel)) {
        const idx = Number(rel.split("::")[1]);
        const key = stableKeys[idx - 1]; // 1-based index
        rel = key ?? null;
      }
      return {
        start: b.start,
        end: b.end,
        focus: b.focus,
        relatedMilestoneKey: rel,
      };
    }),
  }));
}

/* ========= Importance scaling helpers ========= */
/** Largest-remainder scaling to make integer scores sum to target (default 1000) */
function scaleToTargetIntegers(values: number[], target = 1000): number[] {
  const n = values.length;
  if (n === 0) return [];
  const sum = values.reduce((a, b) => a + b, 0);
  if (sum <= 0) {
    // Even split
    const base = Math.floor(target / n);
    const rem = target - base * n;
    return Array.from({ length: n }, (_, i) => base + (i < rem ? 1 : 0));
  }
  const scaled = values.map((v) => (v * target) / sum);
  const floors = scaled.map((x) => Math.max(0, Math.min(1000, Math.floor(x))));
  const used = floors.reduce((a, b) => a + b, 0);
  let remaining = target - used;

  // Pair [fractional_part, index], then give +1 to largest fractions until remaining==0
  const fracs = scaled.map((x, i) => [x - floors[i], i] as const).sort((a, b) => b[0] - a[0]);
  let i = 0;
  while (remaining > 0 && i < fracs.length) {
    const idx = fracs[i][1];
    if (floors[idx] < 1000) {
      floors[idx] += 1;
      remaining -= 1;
    }
    i += 1;
    if (i === fracs.length && remaining > 0) i = 0; // loop if needed (shouldn’t normally happen)
  }
  return floors;
}

/* ========= SSE helpers ========= */
type ProgressEvt = { type: "progress"; pct: number; note: string };
type ErrorEvt = { type: "error"; message: string; code?: string };
type ResultEvt = { type: "result"; plan: PlanningOutput };

function sseLine(data: unknown): string {
  return `data: ${JSON.stringify(data)}\n\n`;
}

function streamHeaders(): Record<string, string> {
  return {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
  };
}

/* ========= Types for Cloudflare env ========= */
type D1ExecResult<T> = { results: T[] };
interface D1Statement {
  bind: (...values: unknown[]) => D1Statement;
  all: <T>() => Promise<D1ExecResult<T>>;
}
interface D1Database {
  prepare: (query: string) => D1Statement;
}
type CloudflareEnv = { DB: D1Database };

/* ========= Route ========= */
export async function POST(req: NextRequest) {
  // Decide mode: SSE streaming or normal JSON
  const wantsStream =
    req.nextUrl.searchParams.get("stream") === "1" ||
    (req.headers.get("accept") ?? "").includes("text/event-stream");

  if (!wantsStream) {
    try {
      const { plan } = await runPipeline(req, /* onProgress */ undefined);
      return NextResponse.json(plan, { status: 200 });
    } catch (err) {
      const { status, body } = formatError(err);
      return NextResponse.json(body, { status });
    }
  }

  // Streaming mode (SSE)
  const stream = new ReadableStream<Uint8Array>({
    start: async (controller) => {
      const enc = new TextEncoder();
      const send = (evt: ProgressEvt | ErrorEvt | ResultEvt) =>
        controller.enqueue(enc.encode(sseLine(evt)));

      const onProgress = (pct: number, note: string) =>
        send({ type: "progress", pct, note });

      try {
        onProgress(5, "Authenticating…");
        const { plan } = await runPipeline(req, onProgress);
        send({ type: "result", plan });
      } catch (err) {
        const { body } = formatError(err);
        send({
          type: "error",
          message: body.message ?? "Unknown error",
          code: body.code,
        });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: streamHeaders(),
  });
}

/* ========= Core pipeline (shared by streaming & non-streaming) ========= */
async function runPipeline(
  req: NextRequest,
  onProgress?: (pct: number, note: string) => void
): Promise<{ plan: PlanningOutput }> {
  const progress = (pct: number, note: string) => onProgress?.(pct, note);

  // 1) Auth
  progress(8, "Authenticating…");
  const token = getBearerFromRequest(req);
  if (!token) throw new HTTPError(401, "Unauthorized", "UNAUTHORIZED");

  const verified = await verifyAccessToken(token, {
    issuer: getIssuerFromEnv(),
    secret: getAccessSecretFromEnv(),
  });
  if ("status" in verified) {
    throw new HTTPError(401, "Unauthorized", "UNAUTHORIZED");
  }
  const { appleSub } = verified;

  // 2) Parse body
  progress(10, "Validating input…");
  const raw = await req.json();
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new HTTPError(400, "Body must be a JSON object", "BAD_REQUEST");
  }
  const input = planningInputSchema.parse(raw as Record<string, unknown>) as PlanningInput;

  // 3) Normalize timeframe
  progress(15, "Normalizing timeframe…");
  const startET = toETDateOnly(input.timeframe.start);
  const endET = toETDateOnly(input.timeframe.end);
  if (endET <= startET) {
    throw new HTTPError(
      400,
      "timeframe.end must be after timeframe.start",
      "BAD_REQUEST"
    );
  }
  const startISO = etMidnightISO(startET);
  const endISO = addDaysISO(startISO, daysBetweenET(startET, endET));

  // 4) Fetch window data from D1
  progress(20, "Fetching availability…");
  const { DB } = getCloudflareContext().env as CloudflareEnv;
  const { events, reminders } = await fetchWindowData(DB, appleSub, startISO, endISO);
  progress(25, `Fetched ${events.length} events & ${reminders.length} reminders`);

  // 5) Structured generation (one-shot)
  progress(30, "Generating plan…");
  const prompt = `
You are Scoreline Planning Agent.

Create a realistic plan to achieve the refined goal within the timeframe.

Critical rules:
- Return ONLY one JSON object that matches the provided JSON Schema.
- "status" MUST be "ok".
- Dates: YYYY-MM-DD for date-only fields; ISO for precise timestamps.
- No prose, no extra keys.
- DO NOT generate any unique identifiers or keys.
- For any work block that references a milestone, set "relatedMilestoneKey" to the placeholder string "IDX::<n>",
  where <n> is the 1-based index of that milestone in the "milestones" array. You may also set it to null.
- Milestone importance scoring: For each milestone, set "importancePoints" to an INTEGER between 0 and 1000
  (inclusive) representing its relative importance to achieving the overall goal. The sum of importancePoints
  across ALL milestones MUST be EXACTLY 1000. Use higher numbers for critical path items. Do not invent any other fields.
- You MUST plan around the user’s existing events and reminders. Do not schedule work during busy events or periods of time.


Inputs:
- refined_goal: ${JSON.stringify(input.goal)}
- timeframe (ET): ${JSON.stringify({ start: startET, end: endET })}
- window (ISO): ${JSON.stringify({ startISO, endISO })}
- userSteps: ${JSON.stringify(input.userSteps ?? [])}
- events_result: ${JSON.stringify({ start: startISO, end: endISO, events })}
- reminders_result: ${JSON.stringify({ start: startISO, end: endISO, reminders })}

JSON Schema (for the MODEL; milestones have NO keys/ids):
${planningOutputModelSchema.toString()}
`.trim();

  const modelResult = await generateObject({
    model: google("gemini-2.5-flash-lite"),
    // model: openai("gpt-5-nano"),
    schema: planningOutputModelSchema,
    prompt,
  });
  const obj = modelResult.object as PlanningOutputModel;
  progress(82, "Post-processing…");

  // 6) Inject stableKeys and map placeholders
  const stableKeys: string[] = [];
  for (let i = 0; i < obj.milestones.length; i++) {
    const m = obj.milestones[i];
    const key = await makeStableKey([appleSub, input.goal, m.due, m.title, String(i + 1)]);
    stableKeys.push(key);
  }

  // 6b) Normalize importancePoints to sum==1000
  const rawPoints = obj.milestones.map((m) => Math.max(0, Math.min(1000, Math.trunc(m.importancePoints))));
  const normalizedPoints = scaleToTargetIntegers(rawPoints, 1000);

  const finalMilestones = obj.milestones.map((m, idx) => ({
    stableKey: stableKeys[idx],
    reminderIdentifier: null,
    title: m.title,
    notes: m.notes,
    due: m.due,
    isCompleted: false,
    importancePoints: normalizedPoints[idx],
  }));

  const finalWorkPlan = remapRelatedMilestoneKeys(obj.work_plan, stableKeys);

  // 7) Validate final plan (Swift schema)
  progress(92, "Validating plan…");
  const plan: PlanningOutput = {
    status: "ok",
    input: { goal: input.goal, timeframe: { start: startET, end: endET } },
    smart_goal: obj.smart_goal,
    events_summary: obj.events_summary,
    milestones: finalMilestones,
    work_plan: finalWorkPlan,
    assumptions: obj.assumptions,
    risks: obj.risks,
    notes: obj.notes,
  };

  const finalPlan = planningOutputSchema.parse(plan);
  progress(100, "Done");

  return { plan: finalPlan };
}

/* ========= Errors ========= */
class HTTPError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function formatError(err: unknown): {
  status: number;
  body: { status: "error"; code?: string; message: string; details?: unknown };
} {
  const message = err instanceof Error ? err.message : "Unknown error";
  const zErr = err instanceof z.ZodError ? err : undefined;

  if (err instanceof HTTPError) {
    return {
      status: err.status,
      body: { status: "error", code: err.code, message: err.message },
    };
  }

  const status = message.toLowerCase().includes("unauthor") ? 401 : zErr ? 400 : 500;

  return {
    status,
    body: {
      status: "error",
      code: zErr ? "BAD_REQUEST" : "PLAN_FAILED",
      message,
      details: zErr ? zErr.issues : undefined,
    },
  };
}
