// app/api/auth/apple/route.ts

import { NextRequest, NextResponse } from 'next/server'
import { createRemoteJWKSet, jwtVerify, SignJWT } from 'jose'
import { getCloudflareContext } from '@opennextjs/cloudflare'
import { z } from 'zod'

const appleJWKS = createRemoteJWKSet(new URL('https://appleid.apple.com/auth/keys'))

const BodySchema = z.object({
  identityToken: z.string().min(1),
  nonce: z.string().min(1),
  authorizationCode: z.string().optional().nullable(),
  email: z.string().email().optional().nullable(),
  fullName: z.string().optional().nullable(),
})

const ACCESS_TTL_SECONDS = 15 * 60       // 15 minutes
const REFRESH_TTL_SECONDS = 14 * 24 * 60 * 60 // 14 days

function required<T>(v: T | undefined, name: string): T {
  if (!v) throw new Error(`Missing env: ${name}`)
  return v
}
function u8(s: string) { return new TextEncoder().encode(s) }

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input)
  const digest = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('')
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
      return NextResponse.json({ error: 'Invalid body', details: parsed.error.flatten() }, { status: 400 })
    }
    const { identityToken, nonce, email, fullName } = parsed.data

    const { env } = getCloudflareContext()
    const bundleId = required(env.APPLE_BUNDLE_ID as string | undefined, 'APPLE_BUNDLE_ID')
    const accessSecret = u8(required(process.env.JWT_ACCESS_SECRET as string | undefined, 'JWT_ACCESS_SECRET'))
    const refreshSecret = u8(required(process.env.JWT_REFRESH_SECRET as string | undefined, 'JWT_REFRESH_SECRET'))
    const issuer = (env.TOKEN_ISSUER as string) || 'https://scoreline.social'

    // Verify Apple identity token
    const { payload } = await jwtVerify(identityToken, appleJWKS, {
      issuer: 'https://appleid.apple.com',
      audience: bundleId,
    })

    // Check nonce (SHA-256 hex of the original)
    const expectedNonce = await sha256Hex(nonce)
    if (payload.nonce !== expectedNonce) {
      return NextResponse.json({ error: 'Invalid nonce' }, { status: 401 })
    }

    const appleSub = String(payload.sub)
    const emailFromToken = typeof payload.email === 'string' ? payload.email : undefined
    const name = fullName && fullName.trim() !== '' ? fullName : null
    const emailFinal = emailFromToken ?? (email ? String(email) : null)

    // Stateless tokens
    const accessToken = await signAccess(appleSub, issuer, accessSecret)
    const refreshToken = await signRefresh(appleSub, issuer, refreshSecret)

    return NextResponse.json({
      ok: true,
      appleSub,
      name,
      email: emailFinal,
      accessToken,
      refreshToken,
      accessTokenExpiresIn: ACCESS_TTL_SECONDS,
      refreshTokenExpiresIn: REFRESH_TTL_SECONDS,
    })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
  }
}
