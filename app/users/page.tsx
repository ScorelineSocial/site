// app/users/page.tsx
"use client";

import { useEffect, useState } from "react";

type User = {
  id: number;
  apple_sub: string;
  name: string | null;
  email: string | null;
  created_at: string;
  updated_at: string;
};

// ---------- type guards (no 'any') ----------
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function isUser(v: unknown): v is User {
  if (!isRecord(v)) return false;
  const nameOk =
    "name" in v && (v.name === null || typeof v.name === "string");
  const emailOk =
    "email" in v && (v.email === null || typeof v.email === "string");
  return (
    typeof v.id === "number" &&
    typeof v.apple_sub === "string" &&
    nameOk &&
    emailOk &&
    typeof v.created_at === "string" &&
    typeof v.updated_at === "string"
  );
}

function isUserArray(v: unknown): v is User[] {
  return Array.isArray(v) && v.every(isUser);
}

export default function UsersPage() {
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch("/api/users", { cache: "no-store" });
        const data: unknown = await res.json();
        if (!res.ok) throw new Error("Request failed");
        if (!isUserArray(data)) throw new Error("Unexpected response shape");
        setUsers(data);
      } catch (e: unknown) {
        setErr(e instanceof Error ? e.message : "Failed to load users");
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  return (
    <main className="mx-auto max-w-6xl p-6">
      <header className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">Users</h1>
        <span className="text-sm text-gray-500">{users.length} total</span>
      </header>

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
                <Th>ID</Th>
                <Th>Apple Sub</Th>
                <Th>Name</Th>
                <Th>Email</Th>
                <Th>Created</Th>
                <Th>Updated</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 bg-white">
              {users.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-4 py-10 text-center text-sm text-gray-500"
                  >
                    No users found.
                  </td>
                </tr>
              ) : (
                users.map((u) => (
                  <tr key={u.id} className="hover:bg-gray-50">
                    <Td>{u.id}</Td>
                    <Td className="max-w-xs truncate font-mono">{u.apple_sub}</Td>
                    <Td>{u.name ?? <span className="text-gray-400">—</span>}</Td>
                    <Td>{u.email ?? <span className="text-gray-400">—</span>}</Td>
                    <Td className="whitespace-nowrap">
                      {new Date(u.created_at).toLocaleString()}
                    </Td>
                    <Td className="whitespace-nowrap">
                      {new Date(u.updated_at).toLocaleString()}
                    </Td>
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

function Th({ children }: { children: React.ReactNode }) {
  return (
    <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500">
      {children}
    </th>
  );
}

function Td({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return <td className={`px-4 py-3 text-sm text-gray-800 ${className}`}>{children}</td>;
}
