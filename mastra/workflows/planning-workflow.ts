// mastra/workflows/planning-workflow.ts

import { createStep, createWorkflow } from '@mastra/core/workflows';
import { z } from 'zod';
import { generateObject, generateText } from 'ai';
// import { openai } from '@ai-sdk/openai';
import { google } from '@ai-sdk/google';
import { verifyAccessToken, getIssuerFromEnv, getAccessSecretFromEnv } from '@/lib/auth';
import { getCloudflareContext } from '@opennextjs/cloudflare';

// ---------- Cloudflare D1 ----------
interface D1ExecResult<T> { results: T[] }
interface D1Statement {
  bind: (...values: unknown[]) => D1Statement;
  all:   <T>() => Promise<D1ExecResult<T>>;
}
interface D1Database { prepare: (query: string) => D1Statement }
interface CFEnv { DB: D1Database }

// ---------- DB rows (snake_case) ----------
type DbEventRow = {
  stable_key: string;
  calendar_id: string;
  event_identifier: string | null;
  title: string | null;
  notes: string | null;
  start_ts: string;
  end_ts: string;
  is_all_day: number; // 0/1
  is_busy: number;    // 0/1
};
type DbReminderRow = {
  stable_key: string;
  reminder_identifier: string | null;
  title: string | null;
  notes: string | null;
  due_ts: string | null;
  is_completed: number; // 0/1
};

// ---------- Public normalized (camelCase) ----------
type SyncEvent = {
  stableKey: string;
  calendarId: string;
  eventIdentifier?: string | null;
  title?: string | null;
  notes?: string | null;
  start: string; // ISO
  end: string;   // ISO
  allDay: boolean;
  isBusy: boolean;
};
type SyncReminder = {
  stableKey: string;
  reminderIdentifier?: string | null;
  title?: string | null;
  notes?: string | null;
  due?: string | null; // ISO | null
  isCompleted: boolean;
};

// ---------- Input schema ----------
const dateOrDateTime = z
  .string()
  .refine((s) => /^\d{4}-\d{2}-\d{2}(T.*)?$/.test(s), 'Must be YYYY-MM-DD or ISO datetime');

export const planningInputSchema = z.object({
  goal: z.string().min(3, 'Goal is required'),
  timeframe: z.object({
    start: dateOrDateTime,
    end: dateOrDateTime,
  }),
  userSteps: z.array(z.string().min(1)).optional(),
  _server: z
    .object({
      headers: z.record(z.string()).optional(),
    })
    .optional(),
});

// ---------- Output schema (PlanResponse-compatible) ----------
const isoOrDateOnly = z.string().refine(
  (s) => /^\d{4}-\d{2}-\d{2}(T.*)?$/.test(s),
  'Must be YYYY-MM-DD or ISO datetime'
);

export const planningOutputSchema = z.object({
  status: z.literal('ok'),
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
    conflicts: z
      .array(
        z.object({
          // OpenAI response_format requires every property in `properties` to appear in `required`.
          // Optional properties inside array item objects caused: "Missing 'title'" error.
          // So we make previously optional fields required but nullable.
          title: z.string().nullable(),
          start: isoOrDateOnly,
          end: isoOrDateOnly,
          allDay: z.boolean(),
        })
      ),
    free_blocks: z
      .array(
        z.object({
          start: isoOrDateOnly,
          end: isoOrDateOnly,
        })
      ),
  }),
  milestones: z
    .array(
      z.object({
        stableKey: z.string(),
        reminderIdentifier: z.string().nullable(),
        title: z.string(),
        notes: z.string().nullable(),
        due: z.string().nullable(),
        isCompleted: z.boolean(),
      })
    ),
  work_plan: z
    .array(
      z.object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        blocks: z.array(
          z.object({
            start: isoOrDateOnly,
            end: isoOrDateOnly,
            focus: z.string(),
            relatedMilestoneKey: z.string().nullable(),
          })
        ),
      })
    ),
  assumptions: z.array(z.string()),
  risks: z.array(z.string()),
  notes: z.array(z.string()),
});

export type PlanningWorkflowInput = z.infer<typeof planningInputSchema>;
export type PlanningWorkflowOutput = z.infer<typeof planningOutputSchema>;

// ---------- ET / date helpers ----------
function firstWeekdayOfMonthUTC(year: number, month1to12: number): number {
  return new Date(Date.UTC(year, month1to12 - 1, 1)).getUTCDay();
}
function nthSunday(year: number, month1to12: number, n: number): number {
  const w = firstWeekdayOfMonthUTC(year, month1to12);
  const firstSun = 1 + ((7 - w) % 7);
  return firstSun + 7 * (n - 1);
}
function isETDST(year: number, month1to12: number, day: number): boolean {
  const dstStartDay = nthSunday(year, 3, 2);
  const dstEndDay = nthSunday(year, 11, 1);
  if (month1to12 === 3 && day === dstStartDay) return true;
  if (month1to12 === 11 && day === dstEndDay) return false;
  const afterStart = month1to12 > 3 || (month1to12 === 3 && day >= dstStartDay);
  const beforeEnd = month1to12 < 11 || (month1to12 === 11 && day < dstEndDay);
  return afterStart && beforeEnd;
}

function toETDateOnly(input: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(input)) return input;
  const d = new Date(input);
  if (Number.isNaN(d.valueOf())) throw new Error('Invalid date');
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  const dayUTC = d.getUTCDate();
  const dst = isETDST(y, m, dayUTC);
  const offsetMinutes = dst ? -240 : -300; // ET offset
  const ms = d.getTime() - offsetMinutes * 60 * 1000;
  const dd = new Date(ms);
  const yy = dd.getUTCFullYear();
  const mm = String(dd.getUTCMonth() + 1).padStart(2, '0');
  const ddn = String(dd.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${ddn}`;
}

function etMidnightISO(dateYYYYMMDD: string): string {
  const [yStr, mStr, dStr] = dateYYYYMMDD.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  const dst = isETDST(y, m, d);
  const offsetMinutes = dst ? -240 : -300;
  // ET midnight -> UTC: add -offsetMinutes hours
  const ms = Date.UTC(y, m - 1, d, 0, 0, 0) + (-offsetMinutes) * 60 * 1000;
  return new Date(ms).toISOString();
}

function daysBetweenET(startYYYYMMDD: string, endYYYYMMDD: string): number {
  const [ys, ms, ds] = startYYYYMMDD.split('-').map(Number);
  const [ye, me, de] = endYYYYMMDD.split('-').map(Number);
  const a = Date.UTC(ys, ms - 1, ds);
  const b = Date.UTC(ye, me - 1, de);
  const days = Math.round((b - a) / 86_400_000);
  if (days <= 0) throw new Error('End must be after start');
  return days;
}

function addDaysISO(iso: string, days: number): string {
  const d = new Date(iso);
  d.setUTCDate(d.getUTCDate() + days);
  d.setUTCMilliseconds(0);
  return d.toISOString();
}

// ---------- normalize inputs ----------
const normalizeInputs = createStep({
  id: 'planning-normalize-inputs',
  description:
    'Normalize inputs: coerce timeframe start/end to YYYY-MM-DD (ET). Derive startISO (ET midnight Z) and days span.',
  inputSchema: planningInputSchema,
  outputSchema: z.object({
    goal: z.string(),
    timeframe: z.object({
      start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    }),
    userSteps: z.array(z.string()).optional(),
    startISO: z.string(),
    days: z.number().int().positive(),
    _server: z
      .object({
        headers: z.record(z.string()).optional(),
      })
      .optional(),
  }),
  execute: async ({ inputData }) => {
    if (!inputData) throw new Error('Input data not found');

    const startET = toETDateOnly(inputData.timeframe.start);
    const endET = toETDateOnly(inputData.timeframe.end);
    if (endET <= startET) {
      throw new Error('timeframe.end must be after timeframe.start');
    }

    const startISO = etMidnightISO(startET);
    const days = daysBetweenET(startET, endET);

    return {
      goal: inputData.goal,
      timeframe: { start: startET, end: endET },
      userSteps: inputData.userSteps,
      startISO,
      days,
      _server: inputData._server,
    };
  },
});

// ---------- gather via D1 directly (auth + SQL mirrored from tools) ----------
const gatherData = createStep({
  id: 'planning-gather-data',
  description:
    'Query D1 for events and reminders in the window. Verify token from headers. Return normalized results.',
  inputSchema: z.object({
    goal: z.string(),
    timeframe: z.object({
      start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    }),
    userSteps: z.array(z.string()).optional(),
    startISO: z.string(),
    days: z.number().int().positive(),
    _server: z
      .object({
        headers: z.record(z.string()).optional(),
      })
      .optional(),
  }),
  outputSchema: z.object({
    goal: z.string(),
    timeframe: z.object({
      start: z.string(),
      end: z.string(),
    }),
    userSteps: z.array(z.string()).optional(),
    startISO: z.string(),
    days: z.number().int().positive(),
    events_result: z.object({
      start: z.string(),
      end: z.string(),
      events: z.array(
        z.object({
          stableKey: z.string(),
          calendarId: z.string(),
          eventIdentifier: z.string().nullable().optional(),
          title: z.string().nullable().optional(),
          notes: z.string().nullable().optional(),
          start: z.string(),
          end: z.string(),
          allDay: z.boolean(),
          isBusy: z.boolean(),
        })
      ),
    }),
    reminders_result: z.object({
      start: z.string(),
      end: z.string(),
      reminders: z.array(
        z.object({
          stableKey: z.string(),
          reminderIdentifier: z.string().nullable().optional(),
          title: z.string().nullable().optional(),
          notes: z.string().nullable().optional(),
          due: z.string().nullable().optional(),
          isCompleted: z.boolean(),
        })
      ),
    }),
  }),
  execute: async ({ inputData }) => {
    if (!inputData) throw new Error('Input data not found');

    const headers = inputData._server?.headers ?? {};
    const authHeader = headers['authorization'] || headers['Authorization'];
    const cookieToken = headers['cookie']?.split(';').map(s => s.trim()).find(s => s.startsWith('accessToken='))?.split('=')[1];
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : cookieToken ?? null;
    if (!token) throw new Error('Unauthorized');

    const verified = await verifyAccessToken(token, {
      issuer: getIssuerFromEnv(),
      secret: getAccessSecretFromEnv(),
    });
    if ('status' in verified) throw new Error('Unauthorized');
    const { appleSub } = verified;

    const { DB } = getCloudflareContext().env as unknown as CFEnv;

    const start = inputData.startISO;
    const end = addDaysISO(start, inputData.days);

    // Events: overlap [start_ts, end_ts) with [start, end)
    const eventsSql = `
      SELECT stable_key, calendar_id, event_identifier, title, notes,
             start_ts, end_ts, is_all_day, is_busy
      FROM shadow_events
      WHERE apple_sub = ?
        AND start_ts < ?
        AND end_ts > ?
      ORDER BY start_ts ASC
    `;
    const evRes = await DB.prepare(eventsSql).bind(appleSub, end, start).all<DbEventRow>();
    const events: SyncEvent[] = (evRes.results ?? []).map(r => ({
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

    // Reminders: include undated (due_ts IS NULL)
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
    const rmRes = await DB.prepare(remindersSql).bind(appleSub, start, end).all<DbReminderRow>();
    const reminders: SyncReminder[] = (rmRes.results ?? []).map(r => ({
      stableKey: r.stable_key,
      reminderIdentifier: r.reminder_identifier,
      title: r.title,
      notes: r.notes,
      due: r.due_ts,
      isCompleted: r.is_completed === 1,
    }));

    return {
      goal: inputData.goal,
      timeframe: inputData.timeframe,
      userSteps: inputData.userSteps,
      startISO: inputData.startISO,
      days: inputData.days,
      events_result: { start, end, events },
      reminders_result: { start, end, reminders },
    };
  },
});

// ---------- synthesize via schema-guided decoding (no defaults) ----------
const synthesizePlan = createStep({
  id: 'planning-synthesize',
  description:
    'Generate a plan strictly matching the schema using AI SDK generateObject with Zod validation. If the first attempt fails validation, retry once with the error details. No hardcoded defaults.',
  inputSchema: z.object({
    goal: z.string(),
    timeframe: z.object({
      start: z.string(),
      end: z.string(),
    }),
    userSteps: z.array(z.string()).optional(),
    startISO: z.string(),
    days: z.number().int().positive(),
    events_result: z.object({
      start: z.string(),
      end: z.string(),
      events: z.array(
        z.object({
          stableKey: z.string(),
          calendarId: z.string(),
          eventIdentifier: z.string().nullable().optional(),
          title: z.string().nullable().optional(),
          notes: z.string().nullable().optional(),
          start: z.string(),
          end: z.string(),
          allDay: z.boolean(),
          isBusy: z.boolean(),
        })
      ),
    }),
    reminders_result: z.object({
      start: z.string(),
      end: z.string(),
      reminders: z.array(
        z.object({
          stableKey: z.string(),
          reminderIdentifier: z.string().nullable().optional(),
          title: z.string().nullable().optional(),
          notes: z.string().nullable().optional(),
          due: z.string().nullable().optional(),
          isCompleted: z.boolean(),
        })
      ),
    }),
  }),
  outputSchema: planningOutputSchema,
  execute: async ({ inputData }) => {
    if (!inputData) throw new Error('Input data not found');

    const basePrompt = `
You are Scoreline Planning Agent.
Produce a realistic plan to achieve the refined goal within the timeframe.

Absolute rules:
- Output MUST be a single JSON object that matches the provided JSON Schema.
- "status" must be exactly "ok".
- Dates must follow required formats.
- No commentary or extra keys — JSON only.
 - All required array fields (events_summary.conflicts, events_summary.free_blocks, milestones, work_plan, assumptions, risks, notes) MUST be present even if empty (use [] when no data).

Inputs:
- refined_goal: ${JSON.stringify(inputData.goal)}
- timeframe: ${JSON.stringify(inputData.timeframe)} (America/New_York, date-only)
- window_for_tools: ${JSON.stringify({ startISO: inputData.startISO, days: inputData.days })}
- userSteps (optional): ${JSON.stringify(inputData.userSteps ?? [])}
- events_result: ${JSON.stringify(inputData.events_result)}
- reminders_result: ${JSON.stringify(inputData.reminders_result)}
`.trim();

    // Attempt 1: schema-guided generation (best-effort)
    try {
      const result1 = await generateObject({
        model: google('gemini-2.5-flash-lite'),
        schema: planningOutputSchema,
        temperature: 0.2,
        prompt: basePrompt,
      });
      return result1.object;
    } catch (err1) {
      const errMsg1 = err1 instanceof Error ? err1.message : String(err1);
      const repairPrompt = `${basePrompt}

Your previous attempt failed validation with this message:
${errMsg1}

Try again. Return only a single JSON object that strictly matches the schema.`;

      try {
        const result2 = await generateObject({
          model: google('gemini-2.5-flash-lite'),
          schema: planningOutputSchema,
          temperature: 0.2,
          prompt: repairPrompt,
        });
        return result2.object;
      } catch (err2) {
        // Fallback: some providers don't support strict schema response via generateObject.
        // Use generateText, parse the returned text as JSON, and validate with Zod. Retry once with repair prompt.
        const errMsg2 = err2 instanceof Error ? err2.message : String(err2);

        // First plain text attempt
        const plain = await generateText({
          model: google('gemini-2.5-flash-lite'),
          system: 'Return only the single JSON object requested. No surrounding text.',
          prompt: basePrompt,
          temperature: 0.2,
          maxTokens: 3000,
        });

        const raw = (plain.text ?? '').trim();
        try {
          const parsed = JSON.parse(raw);
          const validated = planningOutputSchema.parse(parsed);
          return validated;
  } catch {
          // Retry once with repair instructions including both errors
          const combinedRepair = `${repairPrompt}

Previous errors:
1) ${errMsg1}
2) ${errMsg2}

Previous raw output:
${raw}

Please return ONLY a single JSON object that strictly matches the schema (no code fences, no commentary).`;

          const plain2 = await generateText({
            model: google('gemini-2.5-flash-lite'),
            system: 'Return only the JSON object, nothing else.',
            prompt: combinedRepair,
            temperature: 0.0,
            maxTokens: 3000,
          });

          const raw2 = (plain2.text ?? '').trim();
          try {
            const parsed2 = JSON.parse(raw2);
            const validated2 = planningOutputSchema.parse(parsed2);
            return validated2;
          } catch (finalErr) {
            const finalMsg = finalErr instanceof Error ? finalErr.message : String(finalErr);
            throw new Error(`No object generated: schema not satisfied. parse error: ${finalMsg}\nLast raw output:\n${raw2}`);
          }
        }
      }
    }
  },
});

export const planningWorkflow = createWorkflow({
  id: 'planning-workflow',
  inputSchema: planningInputSchema,
  outputSchema: planningOutputSchema,
})
  .then(normalizeInputs)
  .then(gatherData)
  .then(synthesizePlan);

planningWorkflow.commit();
