// app/api/me/route.ts
import { NextRequest } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { verifyAccessFromRequest } from "@/lib/auth";

/* ============== Env / D1 typings ============== */

interface Env {
  DB: D1Database;
  TOKEN_ISSUER?: string;
}

/* ============== Row + DTO types ============== */

interface UserRow {
  id: number;
  apple_sub: string;
  name: string | null;
  email: string | null;
  total_points: number;
  created_at: string;
  updated_at: string;
}

type MeDTO = {
  id: number;
  appleSub: string;
  name: string | null;
  email: string | null;
  totalPoints: number;
  createdAt: string;
  updatedAt: string;
};

/* ============== GET /api/me ============== */

export async function GET(req: NextRequest) {
  const { env } = getCloudflareContext();
  const { DB } = (env as unknown) as Env;

  try {
    const auth = await verifyAccessFromRequest(req);
    if (auth instanceof Response) return auth;
    const { appleSub } = auth;

    const row = await DB.prepare(
      `SELECT id, apple_sub, name, email, total_points, created_at, updated_at
       FROM users
       WHERE apple_sub = ?
       LIMIT 1`
    )
      .bind(appleSub)
      .first<UserRow>();

    if (!row) {
      return new Response(JSON.stringify({ error: "User not found" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    }

    const me: MeDTO = {
      id: row.id,
      appleSub: row.apple_sub,
      name: row.name,
      email: row.email,
      totalPoints: row.total_points,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };

    return new Response(JSON.stringify(me), {
      headers: { "content-type": "application/json" },
    });
  } catch (err) {
    console.error("GET /api/me error:", err);
    return new Response(JSON.stringify({ error: "Failed to fetch profile" }), {
      status: 500,
      headers: { "content-type": "application/json" },
    });
  }
}
