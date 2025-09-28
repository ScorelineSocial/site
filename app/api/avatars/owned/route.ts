// app/api/avatars/owned/route.ts
import { NextRequest } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { verifyAccessFromRequest } from "@/lib/auth";

interface Env { DB: D1Database }
interface UserRow { id: number; apple_sub: string; total_points: number }
interface AvatarKeyRow { avatar_key: string }
interface CountRow { n: number }

type OwnedResponse = { avatars: string[] }

export async function GET(req: NextRequest) {
  const { env } = getCloudflareContext();
  const { DB } = (env as unknown) as Env;

  // Auth -> appleSub
  const auth = await verifyAccessFromRequest(req);
  if (auth instanceof Response) return auth;
  const { appleSub } = auth;

  // Resolve user id
  const user = await DB.prepare(
    `SELECT id, apple_sub, total_points
       FROM users
      WHERE apple_sub = ?
      LIMIT 1`
  ).bind(appleSub).first<UserRow>();

  if (!user) {
    return new Response(JSON.stringify({ error: "User not found" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  }

  // Do they have any avatars recorded?
  const count = await DB.prepare(
    `SELECT COUNT(1) AS n
       FROM user_avatars
      WHERE user_id = ?`
  ).bind(user.id).first<CountRow>();

  // If none, seed defaults (free)
  if ((count?.n ?? 0) === 0) {
    try {
      await DB.batch([
        DB.prepare(
          `INSERT INTO user_avatars (user_id, avatar_key, stones_spent)
             VALUES (?, ?, 0)`
        ).bind(user.id, "BaldHat"),
        DB.prepare(
          `INSERT INTO user_avatars (user_id, avatar_key, stones_spent)
             VALUES (?, ?, 0)`
        ).bind(user.id, "CatHat"),
      ]);
    } catch (e) {
      // If you have a UNIQUE(user_id, avatar_key) constraint, duplicates will be ignored
      // on future calls if you switch these to INSERT OR IGNORE.
      // For now we just log and continue to read what exists.
      console.error("seed defaults error:", e);
    }
  }

  // Read owned avatars (after potential seeding)
  const owned = await DB.prepare(
    `SELECT avatar_key
       FROM user_avatars
      WHERE user_id = ?
      ORDER BY purchased_at ASC, id ASC`
  ).bind(user.id).all<AvatarKeyRow>();

  const avatars = owned.results?.map(r => r.avatar_key) ?? [];

  return new Response(JSON.stringify({ avatars } satisfies OwnedResponse), {
    headers: { "content-type": "application/json" },
  });
}