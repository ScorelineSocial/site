// app/api/auth/refresh/route.ts

import { NextRequest, NextResponse } from 'next/server'
import { jwtVerify, SignJWT, type JWTPayload, errors as JoseErrors } from 'jose'
import { getCloudflareContext } from '@opennextjs/cloudflare'
import { z } from 'zod'

const ACCESS_TTL_SECONDS = 15 * 60 // 15 min
const REFRESH_TTL_SECONDS = 14 * 24 * 60 * 60 // 14 days

const BodySchema = z.object({
  refreshToken: z.string().min(20),
})

function u8(input: string): Uint8Array {
  return new TextEncoder().encode(input)
}

function required<T>(value: T | undefined | null, name: string): T {
  if (value == null || value === '') {
    throw new Error(`Missing ${name}`)
  }
  return value
}

function isRefreshPayload(p: JWTPayload): p is JWTPayload & { typ: 'refresh'; sub: string } {
  return typeof p.sub === 'string' && p.typ === 'refresh'
}

async function signAccess(appleSub: string, iss: string, secret: Uint8Array) {
  // IMPORTANT: use relative time, not numeric seconds
  return await new SignJWT({ typ: 'access' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(appleSub)
    .setIssuer(iss)
    .setIssuedAt()
    .setExpirationTime(`${ACCESS_TTL_SECONDS}s`) // or "15m"
    .sign(secret)
}

async function signRefresh(appleSub: string, iss: string, secret: Uint8Array) {
  // IMPORTANT: use relative time, not numeric seconds
  return await new SignJWT({ typ: 'refresh' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(appleSub)
    .setIssuer(iss)
    .setIssuedAt()
    .setExpirationTime(`${REFRESH_TTL_SECONDS}s`) // or "14d"
    .sign(secret)
}

export async function POST(req: NextRequest) {
  try {
    const parsed = BodySchema.safeParse(await req.json())
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid body' }, { status: 400 })
    }
    const { refreshToken } = parsed.data

    const { env } = getCloudflareContext()
    const issuer: string = (env.TOKEN_ISSUER as string) || 'https://scoreline.social'

    const accessSecretStr = required(process.env.JWT_ACCESS_SECRET, 'process.env.JWT_ACCESS_SECRET')
    const refreshSecretStr = required(process.env.JWT_REFRESH_SECRET, 'process.env.JWT_REFRESH_SECRET')
    const accessSecret = u8(accessSecretStr)
    const refreshSecret = u8(refreshSecretStr)

    // Verify refresh token (stateless)
    let payload: JWTPayload
    try {
      const verified = await jwtVerify(refreshToken, refreshSecret, {
        issuer,
        clockTolerance: 60,
      })
      payload = verified.payload
    } catch (err: unknown) {
      if (err instanceof JoseErrors.JWTExpired) {
        return NextResponse.json({ error: 'Refresh token expired' }, { status: 401 })
      }
      return NextResponse.json({ error: 'Invalid refresh token' }, { status: 401 })
    }

    if (!isRefreshPayload(payload)) {
      return NextResponse.json({ error: 'Wrong token type' }, { status: 401 })
    }

    const appleSub = payload.sub

    const newAccess = await signAccess(appleSub, issuer, accessSecret)
    const newRefresh = await signRefresh(appleSub, issuer, refreshSecret)

    return NextResponse.json({
      ok: true,
      appleSub,
      accessToken: newAccess,
      refreshToken: newRefresh,
      accessTokenExpiresIn: ACCESS_TTL_SECONDS,
      refreshTokenExpiresIn: REFRESH_TTL_SECONDS,
      name: null,
      email: null,
    })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: 'Refresh failed' }, { status: 401 })
  }
}
