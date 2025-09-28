// mastra/tools/events-tool.ts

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
export type SyncEvent = {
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

// ---------- DB row (snake_case) ----------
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

const normalizeEvent = (r: DbEventRow): SyncEvent => ({
  stableKey: r.stable_key,
  calendarId: r.calendar_id,
  eventIdentifier: r.event_identifier,
  title: r.title,
  notes: r.notes,
  start: r.start_ts,
  end: r.end_ts,
  allDay: toBool01(r.is_all_day),
  isBusy: toBool01(r.is_busy),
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
export const eventsTool = createTool({
  id: 'eventsTool',
  description:
    'Read-only: fetch the authenticated user’s calendar events from Cloudflare D1 within a computed date window. Provide either {start, days} or {end, days}.',
  inputSchema,
  outputSchema: z.object({
    start: z.string().datetime(),
    end: z.string().datetime(),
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

    // Overlap: [start_ts, end_ts) with [start, end)
    const sql = `
      SELECT stable_key, calendar_id, event_identifier, title, notes,
             start_ts, end_ts, is_all_day, is_busy
      FROM shadow_events
      WHERE apple_sub = ?
        AND start_ts < ?
        AND end_ts > ?
      ORDER BY start_ts ASC
    `;

    const res = await DB.prepare(sql)
      .bind(appleSub, end, start)
      .all<DbEventRow>();

    const events = (res.results ?? []).map(normalizeEvent);
    return { start, end, events };
  },
});
