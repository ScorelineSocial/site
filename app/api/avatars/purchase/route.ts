// app/api/avatars/purchase/route.ts
import { NextRequest } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { verifyAccessFromRequest } from "@/lib/auth";

interface Env { DB: D1Database; TOKEN_ISSUER?: string }

interface UserRow {
  id: number;
  apple_sub: string;
  name: string | null;
  email: string | null;
  total_points: number;
  created_at: string;
  updated_at: string;
}

interface PurchaseBody {
  avatarKey: string;   // e.g. "CatHat", "BaldBow"
  cost: number;        // stones to spend
}

interface OwnedAvatarRow {
  id: number;
  user_id: number;
  avatar_key: string;
  stones_spent: number;
  purchased_at: string; // ISO
}

type PurchaseResponse = {
  ok: true;
  avatarKey: string;
  spent: number;
  remainingStones: number;
} | {
  ok: false;
  error: string;
};

export async function POST(req: NextRequest) {
  const { env } = getCloudflareContext();
  const { DB } = (env as unknown) as Env;

  // --- Auth
  const auth = await verifyAccessFromRequest(req);
  if (auth instanceof Response) return auth;
  const { appleSub } = auth;

  // --- Body (typed + minimal validation)
  let body: unknown;
  try { body = await req.json(); } catch { body = null }
  const { avatarKey, cost } = (body ?? {}) as Partial<PurchaseBody>;
  if (!avatarKey || typeof avatarKey !== "string" || !Number.isFinite(cost as number) || (cost as number) <= 0) {
    return json<PurchaseResponse>({ ok: false, error: "Invalid payload" }, 400);
  }

  // --- Load user by apple_sub
  const user = await DB.prepare(
    `SELECT id, apple_sub, name, email, total_points, created_at, updated_at
     FROM users WHERE apple_sub = ? LIMIT 1`
  ).bind(appleSub).first<UserRow>();

  if (!user) {
    return json<PurchaseResponse>({ ok: false, error: "User not found" }, 404);
  }

  // Already owned?
  const already = await DB.prepare(
    `SELECT id FROM user_avatars WHERE user_id = ? AND avatar_key = ? LIMIT 1`
  ).bind(user.id, avatarKey).first<Pick<OwnedAvatarRow, "id">>();

  if (already) {
    return json<PurchaseResponse>({ ok: false, error: "Avatar already owned" }, 409);
  }

  // Enough stones?
  if (user.total_points < (cost as number)) {
    return json<PurchaseResponse>({ ok: false, error: "Insufficient stones" }, 400);
  }

  // --- (Simple) transactional sequence
  try {
    await DB.batch([
      DB.prepare(`UPDATE users SET total_points = total_points - ? WHERE id = ?`).bind(cost, user.id),
      DB.prepare(`INSERT INTO user_avatars (user_id, avatar_key, stones_spent) VALUES (?, ?, ?)`)
        .bind(user.id, avatarKey, cost),
    ]);

    // Get new balance
    const after = await DB.prepare(
      `SELECT total_points FROM users WHERE id = ? LIMIT 1`
    ).bind(user.id).first<Pick<UserRow, "total_points">>();

    return json<PurchaseResponse>({
      ok: true,
      avatarKey,
      spent: cost!,
      remainingStones: after?.total_points ?? (user.total_points - (cost as number)),
    });
  } catch (e) {
    console.error("purchase error:", e);
    return json<PurchaseResponse>({ ok: false, error: "Failed to purchase avatar" }, 500);
  }
}

// Small helper to keep responses typed
function json<T>(data: T, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}