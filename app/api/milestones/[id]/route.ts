// app/api/milestones/[id]/route.ts
import { NextRequest, NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { z } from "zod";
import { verifyAccessFromRequest } from "@/lib/auth";

interface Env {
  DB: D1Database;
  TOKEN_ISSUER?: string;
}

// --- Schema ---

const ParamSchema = z.object({
  id: z.string().regex(/^\d+$/),
});

const PatchBodySchema = z
  .object({
    title: z.string().min(1).optional(), // if present, must be non-empty
    notes: z.union([z.string(), z.null()]).optional(),
    due: z.union([z.string(), z.null()]).optional(),
    importancePoints: z.number().int().nonnegative().optional(),
    isCompleted: z.boolean().optional(),
    completedAt: z.union([z.string(), z.null()]).optional(),
    reminderIdentifier: z.union([z.string(), z.null()]).optional(),
    reminderExternalIdentifier: z.union([z.string(), z.null()]).optional(),
  })
  .strict();

// Type guard to handle params that arrive as Promise or as plain object
function isPromise<T>(v: unknown): v is Promise<T> {
  return typeof v === "object" && v !== null && "then" in (v as Record<string, unknown>);
}

// --- PATCH /api/milestones/[id] ---

// Note: Next.js Route Handler second argument should conform to RouteContext.
// We keep runtime flexibility (params maybe a Promise) but type it as the standard shape.
export async function PATCH(req: NextRequest, context: { params: { id: string } }) {
  const { env } = getCloudflareContext();
  const { DB } = (env as unknown) as Env;

  try {
    const auth = await verifyAccessFromRequest(req);
    if (auth instanceof Response) return auth;
    const { appleSub } = auth;

    // unwrap params (works whether it's a Promise or not)
    const paramsMaybe = (context as { params: unknown }).params;
    const paramsObj = isPromise<{ id: string }>(paramsMaybe) ? await paramsMaybe : (paramsMaybe as { id: string });
    const { id } = ParamSchema.parse(paramsObj);
    const idNum = Number(id);

    // parse body
    const bodyJson = await req.json();
    const parsed = PatchBodySchema.safeParse(bodyJson);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid body", details: parsed.error.flatten() }, { status: 400 });
    }
    const b = parsed.data;

    // Fetch existing milestone first (needed to compute points delta on completion toggle)
    const existing = await DB.prepare(
      `SELECT importance_points AS importancePoints, is_completed AS isCompleted
         FROM milestones
        WHERE id = ? AND apple_sub = ?`
    )
      .bind(idNum, appleSub)
      .first<{ importancePoints: number; isCompleted: number }>();

    if (!existing) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const oldImportancePoints = existing.importancePoints;
    const oldIsCompleted = existing.isCompleted === 1;

    // Determine prospective new values (before update) for completion + importance
    const newIsCompleted = Object.prototype.hasOwnProperty.call(b, "isCompleted") ? !!b.isCompleted : oldIsCompleted;
    const newImportancePoints = Object.prototype.hasOwnProperty.call(b, "importancePoints")
      ? (b.importancePoints as number)
      : oldImportancePoints;

    // Build dynamic UPDATE
    const sets: string[] = [];
    const binds: (string | number | null)[] = [];

    if (Object.prototype.hasOwnProperty.call(b, "title")) {
      // title is string if present (schema enforced)
      sets.push("title = ?");
      binds.push(b.title!);
    }
    if (Object.prototype.hasOwnProperty.call(b, "notes")) {
      sets.push("notes = ?");
      binds.push(b.notes ?? null);
    }
    if (Object.prototype.hasOwnProperty.call(b, "due")) {
      sets.push("due_ts = ?");
      binds.push(b.due ?? null);
    }
    if (Object.prototype.hasOwnProperty.call(b, "importancePoints")) {
      sets.push("importance_points = ?");
      binds.push(b.importancePoints!);
    }
    let touchedCompletion = false;
    if (Object.prototype.hasOwnProperty.call(b, "isCompleted")) {
      sets.push("is_completed = ?");
      binds.push(b.isCompleted ? 1 : 0);
      touchedCompletion = true;
    }
    if (Object.prototype.hasOwnProperty.call(b, "completedAt")) {
      sets.push("completed_at = ?");
      binds.push(b.completedAt ?? null);
      touchedCompletion = true;
    }
    if (touchedCompletion) {
      sets.push("completed_source = 'scoreline'");
    }
    if (Object.prototype.hasOwnProperty.call(b, "reminderIdentifier")) {
      sets.push("reminder_identifier = ?");
      binds.push(b.reminderIdentifier ?? null);
    }
    if (Object.prototype.hasOwnProperty.call(b, "reminderExternalIdentifier")) {
      sets.push("reminder_external_identifier = ?");
      binds.push(b.reminderExternalIdentifier ?? null);
    }

    if (sets.length === 0) {
      return NextResponse.json({ error: "No fields to update" }, { status: 400 });
    }

    sets.push("updated_at = CURRENT_TIMESTAMP");

    const sql = `UPDATE milestones
                    SET ${sets.join(", ")}
                  WHERE id = ? AND apple_sub = ?`;
    binds.push(idNum, appleSub);

    const result = await DB.prepare(sql).bind(...binds).run();
    if (result.success !== true || (result.meta.changes ?? 0) === 0) {
      // Either not found or not owned by this user
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    // Points adjustment: only when completion status actually changes
    let pointsDelta = 0;
    if (Object.prototype.hasOwnProperty.call(b, "isCompleted") && newIsCompleted !== oldIsCompleted) {
      if (newIsCompleted) {
        // Completing: add the (possibly updated) importance points value
        pointsDelta = newImportancePoints;
      } else {
        // Un-completing: remove the previously credited old importance points
        pointsDelta = -oldImportancePoints;
      }
    }

    if (pointsDelta !== 0) {
      await DB.prepare(`UPDATE users SET total_points = total_points + ? WHERE apple_sub = ?`)
        .bind(pointsDelta, appleSub)
        .run();
    }

    // Return updated row
    type Row = {
      id: number;
      appleSub: string;
      planId: number;
      stableKey: string;
      title: string;
      notes: string | null;
      dueTs: string | null;
      importancePoints: number;
      isCompleted: number;
      completedAt: string | null;
      completedSource: string | null;
      reminderIdentifier: string | null;
      reminderExternalIdentifier: string | null;
      lastSyncedAt: string | null;
      createdAt: string;
      updatedAt: string;
    };

    const updated = await DB.prepare(
      `SELECT id,
              apple_sub AS appleSub,
              plan_id   AS planId,
              stable_key AS stableKey,
              title,
              notes,
              due_ts AS dueTs,
              importance_points AS importancePoints,
              is_completed AS isCompleted,
              completed_at AS completedAt,
              completed_source AS completedSource,
              reminder_identifier AS reminderIdentifier,
              reminder_external_identifier AS reminderExternalIdentifier,
              last_synced_at AS lastSyncedAt,
              created_at AS createdAt,
              updated_at AS updatedAt
         FROM milestones
        WHERE id = ? AND apple_sub = ?`
    )
      .bind(idNum, appleSub)
      .first<Row>();

    if (!updated) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    return NextResponse.json({
      ok: true,
      milestone: {
        ...updated,
        isCompleted: updated.isCompleted === 1,
      },
      // Optionally expose points delta for client awareness
      pointsDelta: pointsDelta !== 0 ? pointsDelta : undefined,
    });
  } catch (err) {
    console.error("PATCH /api/milestones/[id] error:", err);
    return NextResponse.json({ error: "Failed to update milestone" }, { status: 500 });
  }
}

// --- DELETE /api/milestones/[id] ---

export async function DELETE(req: NextRequest, context: { params: { id: string } }) {
  const { env } = getCloudflareContext();
  const { DB } = (env as unknown) as Env;

  try {
    const auth = await verifyAccessFromRequest(req);
    if (auth instanceof Response) return auth;
    const { appleSub } = auth;

    const paramsMaybe = (context as { params: unknown }).params;
    const paramsObj = isPromise<{ id: string }>(paramsMaybe) ? await paramsMaybe : (paramsMaybe as { id: string });
    const { id } = ParamSchema.parse(paramsObj);
    const idNum = Number(id);

    const res = await DB.prepare(`DELETE FROM milestones WHERE id = ? AND apple_sub = ?`)
      .bind(idNum, appleSub)
      .run();

    if (res.success !== true || (res.meta.changes ?? 0) === 0) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("DELETE /api/milestones/[id] error:", err);
    return NextResponse.json({ error: "Failed to delete milestone" }, { status: 500 });
  }
}