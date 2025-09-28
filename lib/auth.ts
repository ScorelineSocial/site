// lib/auth.ts

import { NextRequest, NextResponse } from 'next/server'
import { getCloudflareContext } from '@opennextjs/cloudflare'
import { jwtVerify, errors as JoseErrors, type JWTPayload } from 'jose'

type AccessPayload = JWTPayload & { typ?: string; sub?: string }

function u8(s: string) {
  return new TextEncoder().encode(s)
}
function required<T>(v: T | undefined | null, name: string): T {
  if (v == null || (typeof v === 'string' && v.length === 0)) {
    throw new Error(`Missing ${name}`)
  }
  return v
}

export function getIssuerFromEnv(): string {
  const { env } = getCloudflareContext()
  return (env.TOKEN_ISSUER as string) || 'https://scoreline.social'
}

export function getAccessSecretFromEnv(): Uint8Array {
  const secret = required(process.env.JWT_ACCESS_SECRET, 'process.env.JWT_ACCESS_SECRET')
  return u8(secret)
}

/**
 * Verifies a Bearer access token from the Authorization header on the request.
 * Returns { appleSub } on success, or a NextResponse with a 401 error on failures.
 *
 * By default, issuer and secret are read from env (Cloudflare + process.env).
 */
export async function verifyAccessFromRequest(
  req: NextRequest,
  opts?: { issuer?: string; secret?: Uint8Array }
): Promise<{ appleSub: string } | NextResponse> {
  const auth = req.headers.get('authorization') || req.headers.get('Authorization')
  if (!auth || !auth.startsWith('Bearer ')) {
    return NextResponse.json({ error: 'Missing or invalid Authorization header' }, { status: 401 })
  }

  const token = auth.slice('Bearer '.length).trim()

  const issuer = opts?.issuer ?? getIssuerFromEnv()
  const secret = opts?.secret ?? getAccessSecretFromEnv()

  try {
    const { payload } = await jwtVerify(token, secret, { issuer, clockTolerance: 60 })
    const p = payload as AccessPayload

    if (p.typ !== 'access' || typeof p.sub !== 'string') {
      return NextResponse.json({ error: 'Wrong token type' }, { status: 401 })
    }

    return { appleSub: p.sub }
  } catch (err: unknown) {
    if (err instanceof JoseErrors.JWTExpired) {
      return NextResponse.json({ error: 'Token expired' }, { status: 401 })
    }
    return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
  }
}

/**
 * Lower-level helper if you already extracted the token elsewhere.
 */
export async function verifyAccessToken(
  token: string,
  opts?: { issuer?: string; secret?: Uint8Array }
): Promise<{ appleSub: string } | NextResponse> {
  const issuer = opts?.issuer ?? getIssuerFromEnv()
  const secret = opts?.secret ?? getAccessSecretFromEnv()

  try {
    const { payload } = await jwtVerify(token, secret, { issuer, clockTolerance: 60 })
    const p = payload as AccessPayload
    if (p.typ !== 'access' || typeof p.sub !== 'string') {
      return NextResponse.json({ error: 'Wrong token type' }, { status: 401 })
    }
    return { appleSub: p.sub }
  } catch (err: unknown) {
    if (err instanceof JoseErrors.JWTExpired) {
      return NextResponse.json({ error: 'Token expired' }, { status: 401 })
    }
    return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
  }
}
