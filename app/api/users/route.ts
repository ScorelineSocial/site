import { NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";

export async function GET() {
  try {
    const { env } = getCloudflareContext();
    const db = env.DB as D1Database;

    const { results } = await db.prepare(
      "SELECT id, apple_sub, name, email, created_at, updated_at, total_points FROM users ORDER BY created_at DESC"
    ).all();

    return NextResponse.json(results ?? []);
  } catch (err) {
    console.error("Error fetching users:", err);
    return NextResponse.json({ error: "Failed to fetch users" }, { status: 500 });
  }
}
