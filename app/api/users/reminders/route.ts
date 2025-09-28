import { NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";

export type ShadowReminder = {
  id: number;
  apple_sub: string;
  stable_key: string;
  reminder_identifier: string | null;
  title: string | null;
  notes: string | null;
  due_ts: string | null; // ISO or null
  is_completed: number;  // 0/1
  created_at: string;
  updated_at: string;
};

type Query = {
  appleSub?: string;
  q?: string;
  from?: string;   // ISO
  to?: string;     // ISO
  completed?: "yes" | "no"; // optional filter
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
      const like = `%${params.q}%`;
      clauses.push("(title LIKE ? OR notes LIKE ? OR reminder_identifier LIKE ? OR stable_key LIKE ?)");
      binds.push(like, like, like, like);
    }

    // If you supply from/to we only consider reminders with a due date
    if (params.from) {
      clauses.push("(due_ts IS NOT NULL AND due_ts >= ?)");
      binds.push(params.from);
    }
    if (params.to) {
      clauses.push("(due_ts IS NOT NULL AND due_ts <= ?)");
      binds.push(params.to);
    }

    if (params.completed === "yes") {
      clauses.push("is_completed = 1");
    } else if (params.completed === "no") {
      clauses.push("is_completed = 0");
    }

    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Number.isFinite(Number(params.limit)) ? Math.max(1, Math.min(500, Number(params.limit))) : 100;
    const offset = Number.isFinite(Number(params.offset)) ? Math.max(0, Number(params.offset)) : 0;
    const dir = params.order === "desc" ? "DESC" : "ASC";

    // Keep NULL due dates at the end regardless of direction
    const sql = `
      SELECT id, apple_sub, stable_key, reminder_identifier, title, notes,
             due_ts, is_completed, created_at, updated_at
      FROM shadow_reminders
      ${where}
      ORDER BY
        (CASE WHEN due_ts IS NULL THEN 1 ELSE 0 END) ASC,
        due_ts ${dir},
        id ${dir}
      LIMIT ? OFFSET ?
    `;

    const { results } = await db.prepare(sql).bind(...binds, limit, offset).all<ShadowReminder>();
    return NextResponse.json(results ?? []);
  } catch (err) {
    console.error("Error fetching debug reminders:", err);
    return NextResponse.json({ error: "Failed to fetch reminders" }, { status: 500 });
  }
}
