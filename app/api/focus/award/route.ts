// app/api/focus/award/route.ts
import { NextRequest } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { verifyAccessFromRequest } from "@/lib/auth";

/* ============== Env / D1 typings ============== */
interface Env {
  DB: D1Database;
}

/* ============== Row + DTO types ============== */
interface UserRow {
  id: number;
  apple_sub: string;
  total_points: number;
}

type AwardResponse = {
  awardedPoints: number;
  totalPoints: number;
};

/* ============== POST /api/focus/award ============== */
/** Minimal version: trusts client seconds. Rule: 1 point per 5 minutes (floor). */
export async function POST(req: NextRequest) {
  const { env } = getCloudflareContext();
  const { DB } = (env as unknown) as Env;

  try {
    // Authenticate (returns { appleSub } or a Response on failure)
    const auth = await verifyAccessFromRequest(req);
    if (auth instanceof Response) return auth;
    const { appleSub } = auth;

    // Parse and validate body
    const body = (await req.json()) as { seconds?: unknown };
    const secondsRaw = Number(body?.seconds ?? 0);
    if (!Number.isFinite(secondsRaw) || secondsRaw <= 0) {
      // Nothing reasonable to award; return current total (no-op)
      const cur = await DB.prepare(
        `SELECT total_points FROM users WHERE apple_sub = ? LIMIT 1`
      )
        .bind(appleSub)
        .first<{ total_points: number }>();

      return new Response(
        JSON.stringify({ awardedPoints: 0, totalPoints: cur?.total_points ?? 0 } as AwardResponse),
        { headers: { "content-type": "application/json" } }
      );
    }

    const seconds = Math.max(0, Math.floor(secondsRaw));

    // Compute award: 1 point per 5 minutes (300s)
    const awarded = Math.floor(seconds / 300);

    if (awarded <= 0) {
      const cur = await DB.prepare(
        `SELECT total_points FROM users WHERE apple_sub = ? LIMIT 1`
      )
        .bind(appleSub)
        .first<{ total_points: number }>();

      return new Response(
        JSON.stringify({ awardedPoints: 0, totalPoints: cur?.total_points ?? 0 } as AwardResponse),
        { headers: { "content-type": "application/json" } }
      );
    }

    // Ensure user exists
    const user = await DB.prepare(
      `SELECT id, apple_sub, total_points FROM users WHERE apple_sub = ? LIMIT 1`
    )
      .bind(appleSub)
      .first<UserRow>();

    if (!user) {
      return new Response(JSON.stringify({ error: "User not found" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    }

    // Update total_points (single UPDATE)
    await DB.prepare(`UPDATE users SET total_points = total_points + ? WHERE apple_sub = ?`)
      .bind(awarded, appleSub)
      .run();

    // Read back the new total
    const updated = await DB.prepare(
      `SELECT total_points FROM users WHERE apple_sub = ? LIMIT 1`
    )
      .bind(appleSub)
      .first<{ total_points: number }>();

    const res: AwardResponse = {
      awardedPoints: awarded,
      totalPoints: updated?.total_points ?? user.total_points + awarded,
    };

    return new Response(JSON.stringify(res), {
      headers: { "content-type": "application/json" },
    });
  } catch (err) {
    console.error("POST /api/focus/award error:", err);
    return new Response(JSON.stringify({ error: "Failed to award points" }), {
      status: 500,
      headers: { "content-type": "application/json" },
    });
  }
}