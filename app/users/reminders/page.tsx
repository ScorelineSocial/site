"use client";

import { useEffect, useMemo, useState } from "react";
import type { ShadowReminder } from "@/app/api/users/reminders/route";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}
function isReminder(v: unknown): v is ShadowReminder {
  if (!isRecord(v)) return false;
  const strOrNull = (x: unknown) => x === null || typeof x === "string";
  return (
    typeof v.id === "number" &&
    typeof v.apple_sub === "string" &&
    typeof v.stable_key === "string" &&
    strOrNull(v.reminder_identifier) &&
    strOrNull(v.title) &&
    strOrNull(v.notes) &&
    strOrNull(v.due_ts) &&
    typeof v.is_completed === "number" &&
    typeof v.created_at === "string" &&
    typeof v.updated_at === "string"
  );
}
function isReminderArray(v: unknown): v is ShadowReminder[] {
  return Array.isArray(v) && v.every(isReminder);
}

export default function UsersRemindersPage() {
  const [appleSub, setAppleSub] = useState("");
  const [q, setQ] = useState("");
  const [from, setFrom] = useState(""); // datetime-local
  const [to, setTo] = useState("");
  const [completed, setCompleted] = useState<"all" | "yes" | "no">("all");
  const [order, setOrder] = useState<"asc" | "desc">("asc");
  const [limit, setLimit] = useState(100);
  const [offset, setOffset] = useState(0);

  const [rows, setRows] = useState<ShadowReminder[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  const queryString = useMemo(() => {
    const p = new URLSearchParams();
    if (appleSub.trim()) p.set("appleSub", appleSub.trim());
    if (q.trim()) p.set("q", q.trim());
    if (from.trim()) p.set("from", normalizeISO(from));
    if (to.trim()) p.set("to", normalizeISO(to));
    if (completed !== "all") p.set("completed", completed);
    p.set("order", order);
    p.set("limit", String(limit));
    p.set("offset", String(offset));
    return p.toString();
  }, [appleSub, q, from, to, completed, order, limit, offset]);

  useEffect(() => {
    let aborted = false;
    (async () => {
      try {
        setLoading(true);
        setErr(null);
        const res = await fetch(`/api/users/reminders?${queryString}`, { cache: "no-store" });
        const data: unknown = await res.json();
        if (!res.ok) throw new Error("Request failed");
        if (!isReminderArray(data)) throw new Error("Unexpected response shape");
        if (!aborted) setRows(data);
      } catch (e: unknown) {
        if (!aborted) setErr(e instanceof Error ? e.message : "Failed to load reminders");
      } finally {
        if (!aborted) setLoading(false);
      }
    })();
    return () => { aborted = true; };
  }, [queryString]);

  const canPrev = offset > 0;
  const canNext = rows.length === limit;

  return (
    <main className="mx-auto max-w-7xl p-6">
      <header className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">Debug · Synced Reminders</h1>
        <span className="text-sm text-gray-500">{rows.length} loaded</span>
      </header>

      <section className="mb-4 grid grid-cols-1 gap-3 md:grid-cols-7">
        <Input label="Apple Sub" value={appleSub} onChange={setAppleSub} placeholder="optional filter…" />
        <Input label="Search" value={q} onChange={setQ} placeholder="title/notes/id/key" />
        <Input label="Due From" value={from} onChange={setFrom} type="datetime-local" />
        <Input label="Due To" value={to} onChange={setTo} type="datetime-local" />
        <div className="flex flex-col">
          <label className="mb-1 text-xs font-medium text-gray-500">Completed</label>
          <select
            className="rounded-lg border border-gray-300 px-3 py-2 text-sm"
            value={completed}
            onChange={(e) => setCompleted(e.target.value as "all" | "yes" | "no")}
          >
            <option value="all">All</option>
            <option value="yes">Only completed</option>
            <option value="no">Only incomplete</option>
          </select>
        </div>
        <div className="flex flex-col">
          <label className="mb-1 text-xs font-medium text-gray-500">Order</label>
          <select
            className="rounded-lg border border-gray-300 px-3 py-2 text-sm"
            value={order}
            onChange={(e) => setOrder(e.target.value as "asc" | "desc")}
          >
            <option value="asc">Due ↑</option>
            <option value="desc">Due ↓</option>
          </select>
        </div>
        <div className="flex gap-2">
          <div className="flex-1">
            <label className="mb-1 block text-xs font-medium text-gray-500">Limit</label>
            <input
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              type="number"
              min={1}
              max={500}
              value={limit}
              onChange={(e) => setLimit(safeInt(e.target.value, 100))}
            />
          </div>
          <div className="flex-1">
            <label className="mb-1 block text-xs font-medium text-gray-500">Offset</label>
            <input
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              type="number"
              min={0}
              value={offset}
              onChange={(e) => setOffset(safeInt(e.target.value, 0))}
            />
          </div>
        </div>
      </section>

      <section className="mb-4 flex items-center justify-between">
        <div className="text-xs text-gray-500">
          Tip: leave all filters blank to see the most recent {limit} reminders. Due-less items are listed last.
        </div>
        <div className="flex items-center gap-2">
          <button
            className="rounded-lg border px-3 py-2 text-sm disabled:opacity-50"
            onClick={() => setOffset(Math.max(0, offset - limit))}
            disabled={!canPrev}
          >
            ← Prev
          </button>
          <button
            className="rounded-lg border px-3 py-2 text-sm disabled:opacity-50"
            onClick={() => setOffset(offset + limit)}
            disabled={!canNext}
          >
            Next →
          </button>
        </div>
      </section>

      {loading && (
        <div className="space-y-2">
          <div className="h-10 animate-pulse rounded-lg bg-gray-200" />
          <div className="h-10 animate-pulse rounded-lg bg-gray-200" />
          <div className="h-10 animate-pulse rounded-lg bg-gray-200" />
        </div>
      )}

      {!loading && err && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {err}
        </div>
      )}

      {!loading && !err && (
        <div className="overflow-x-auto rounded-lg border border-gray-200">
          <table className="min-w-full divide-y divide-gray-200">
            <thead className="bg-gray-50">
              <tr>
                <Th>Due</Th>
                <Th>Completed</Th>
                <Th>Title</Th>
                <Th>Reminder ID</Th>
                <Th>Stable Key</Th>
                <Th>Apple Sub</Th>
                <Th>Created</Th>
                <Th>Updated</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 bg-white">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-sm text-gray-500">
                    No reminders.
                  </td>
                </tr>
              ) : (
                rows.map((r) => (
                  <tr key={r.id} className="align-top hover:bg-gray-50">
                    <Td className="whitespace-nowrap">{r.due_ts ? fmt(r.due_ts) : <span className="text-gray-400">—</span>}</Td>
                    <Td>{boolBadge(r.is_completed === 1)}</Td>
                    <Td className="max-w-sm">
                      {r.title ?? <span className="text-gray-400">—</span>}
                      {r.notes && <div className="mt-1 line-clamp-2 text-xs text-gray-500">{r.notes}</div>}
                    </Td>
                    <Td className="font-mono text-xs">
                      {r.reminder_identifier ?? <span className="text-gray-400">—</span>}
                    </Td>
                    <Td className="font-mono text-xs">{r.stable_key}</Td>
                    <Td className="font-mono text-[11px]">{r.apple_sub}</Td>
                    <Td className="whitespace-nowrap text-xs">{fmt(r.created_at)}</Td>
                    <Td className="whitespace-nowrap text-xs">{fmt(r.updated_at)}</Td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}

function Input({
  label, value, onChange, placeholder, type = "text",
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: "text" | "datetime-local";
}) {
  return (
    <div className="flex flex-col">
      <label className="mb-1 text-xs font-medium text-gray-500">{label}</label>
      <input
        className="rounded-lg border border-gray-300 px-3 py-2 text-sm"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        type={type}
      />
    </div>
  );
}

function Th({ children }: { children: React.ReactNode }) {
  return (
    <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500">
      {children}
    </th>
  );
}
function Td({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <td className={`px-4 py-3 text-sm text-gray-800 ${className}`}>{children}</td>;
}

function boolBadge(v: boolean) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs ${
        v ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-600"
      }`}
    >
      {v ? "Yes" : "No"}
    </span>
  );
}

function fmt(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}
function safeInt(s: string, fallback: number): number {
  const n = Number(s);
  return Number.isFinite(n) ? n : fallback;
}
function normalizeISO(s: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const d = new Date(`${s}T00:00:00`);
    return d.toISOString();
  }
  return s;
}
