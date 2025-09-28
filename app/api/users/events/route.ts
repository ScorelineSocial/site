import { NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";

// Shape coming from your sync route's INSERTs
export type ShadowEvent = {
  id: number;
  apple_sub: string;
  stable_key: string;
  calendar_id: string;
  event_identifier: string | null;
  title: string | null;
  notes: string | null;
  start_ts: string; // ISO
  end_ts: string;   // ISO
  is_all_day: number; // 0/1
  is_busy: number;    // 0/1
  created_at: string;
  updated_at: string;
};

type Query = {
  appleSub?: string;
  q?: string;
  from?: string; // ISO date/time
  to?: string;   // ISO date/time
  limit?: string;  // number as string
  offset?: string; // number as string
  order?: "asc" | "desc";
};

export async function GET(req: Request) {
  try {
    const { env } = getCloudflareContext();
    const db = env.DB as D1Database;

    const url = new URL(req.url);
    const params = Object.fromEntries(url.searchParams.entries()) as Query;

    const clauses: string[] = [];
    const binds: unknown[] = [];

    if (params.appleSub) {
      clauses.push("apple_sub = ?");
      binds.push(params.appleSub);
    }

    if (params.q) {
      // Match title/notes/calendar/event id
      clauses.push("(title LIKE ? OR notes LIKE ? OR calendar_id LIKE ? OR event_identifier LIKE ?)");
      const like = `%${params.q}%`;
      binds.push(like, like, like, like);
    }

    if (params.from) {
      clauses.push("start_ts >= ?");
      binds.push(params.from);
    }
    if (params.to) {
      clauses.push("start_ts <= ?");
      binds.push(params.to);
    }

    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Number.isFinite(Number(params.limit)) ? Math.max(1, Math.min(1000, Number(params.limit))) : 100;
    const offset = Number.isFinite(Number(params.offset)) ? Math.max(0, Number(params.offset)) : 0;
    const dir = params.order === "desc" ? "DESC" : "ASC";

    const sql = `
      SELECT id, apple_sub, stable_key, calendar_id, event_identifier, title, notes,
             start_ts, end_ts, is_all_day, is_busy, created_at, updated_at
      FROM shadow_events
      ${where}
      ORDER BY start_ts ${dir}, id ${dir}
      LIMIT ? OFFSET ?
    `;

    const { results } = await db.prepare(sql).bind(...binds, limit, offset).all<ShadowEvent>();

    return NextResponse.json(results ?? []);
  } catch (err) {
    console.error("Error fetching debug events:", err);
    return NextResponse.json({ error: "Failed to fetch events" }, { status: 500 });
  }
}
