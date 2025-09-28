// mastra/tools/reminders-tool.ts

import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { getCloudflareContext } from '@opennextjs/cloudflare';
import { verifyAccessToken, getIssuerFromEnv, getAccessSecretFromEnv } from '@/lib/auth';

// ---------- Cloudflare D1 ----------
interface D1ExecResult<T> { results: T[] }
interface D1Statement {
  bind: (...values: unknown[]) => D1Statement;
  all: <T>() => Promise<D1ExecResult<T>>;
}
interface D1Database {
  prepare: (query: string) => D1Statement;
}
interface CFEnv {
  DB: D1Database;
}

// ---------- Public output type (camelCase) ----------
export type SyncReminder = {
  stableKey: string;
  reminderIdentifier?: string | null;
  title?: string | null;
  notes?: string | null;
  due?: string | null;   // ISO | null
  isCompleted: boolean;
};

// ---------- DB row (snake_case) ----------
type DbReminderRow = {
  stable_key: string;
  reminder_identifier: string | null;
  title: string | null;
  notes: string | null;
  due_ts: string | null;
  is_completed: number; // 0/1
};

// ---------- Input schema: either { start, days } or { end, days } ----------
const rangeBase = {
  days: z.number().int().positive().max(365).describe('Number of days in the window'),
};
const startRange = z.object({
  start: z.string().datetime().describe('ISO start (inclusive)'),
  end: z.undefined().optional(),
  ...rangeBase,
});
const endRange = z.object({
  end: z.string().datetime().describe('ISO end (exclusive)'),
  start: z.undefined().optional(),
  ...rangeBase,
});

const inputSchema = z
  .union([startRange, endRange])
  .refine((v) => ('start' in v) !== ('end' in v), { message: 'Provide either {start, days} or {end, days}, not both.' });

type StartInput = z.infer<typeof startRange>;
type EndInput = z.infer<typeof endRange>;

// ---------- Helpers ----------
const toISO = (d: Date) => { d.setMilliseconds(0); return d.toISOString(); };
const addDays = (iso: string, days: number) => { const d = new Date(iso); d.setDate(d.getDate() + days); return toISO(d); };
const subDays = (iso: string, days: number) => { const d = new Date(iso); d.setDate(d.getDate() - days); return toISO(d); };

function isStartInput(v: StartInput | EndInput): v is StartInput {
  return typeof (v as Record<string, unknown>).start === 'string';
}
function isEndInput(v: StartInput | EndInput): v is EndInput {
  return typeof (v as Record<string, unknown>).end === 'string';
}
function computeRange(input: StartInput | EndInput): { start: string; end: string } {
  if (isStartInput(input)) {
    const start: string = input.start;
    const end: string = addDays(start, input.days);
    return { start, end };
  }
  if (isEndInput(input)) {
    const end: string = input.end;
    const start: string = subDays(end, input.days);
    return { start, end };
  }
  throw new Error('Invalid range input: expected either { start, days } or { end, days }');
}

const toBool01 = (v: number) => v === 1;

const normalizeReminder = (r: DbReminderRow): SyncReminder => ({
  stableKey: r.stable_key,
  reminderIdentifier: r.reminder_identifier,
  title: r.title,
  notes: r.notes,
  due: r.due_ts,
  isCompleted: toBool01(r.is_completed),
});

// ---------- Context headers ----------
type CtxWithHeaders = { headers?: Record<string, string> };

function extractBearerToken(headers?: Record<string, string>): string {
  const auth = headers?.authorization || headers?.Authorization;
  if (!auth || !auth.startsWith('Bearer ')) {
    throw new Error('Missing or invalid Authorization header');
  }
  return auth.slice('Bearer '.length).trim();
}

// ---------- Tool ----------
export const remindersTool = createTool({
  id: 'remindersTool',
  description:
    'Read-only: fetch the authenticated user’s reminders from Cloudflare D1 within a computed date window (by due date if present). Provide either {start, days} or {end, days}.',
  inputSchema,
  outputSchema: z.object({
    start: z.string().datetime(),
    end: z.string().datetime(),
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
  execute: async ({ context }) => {
    const parsed = inputSchema.parse(context as unknown);
    const { start, end } = computeRange(parsed);

    const token = extractBearerToken((context as CtxWithHeaders).headers);
    const issuer = getIssuerFromEnv();
    const secret = getAccessSecretFromEnv();
    const verified = await verifyAccessToken(token, { issuer, secret });
    if ('status' in verified) {
      // Should not happen in this environment (NextResponse), but guard anyway.
      throw new Error('Unauthorized');
    }
    const { appleSub } = verified;

    const { DB } = getCloudflareContext().env as unknown as CFEnv;

    // Include undated reminders (due_ts IS NULL) so planning can consider them.
    const sql = `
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

    const res = await DB.prepare(sql)
      .bind(appleSub, start, end)
      .all<DbReminderRow>();

    const reminders = (res.results ?? []).map(normalizeReminder);
    return { start, end, reminders };
  },
});
