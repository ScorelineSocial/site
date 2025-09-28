import { NextRequest, NextResponse } from 'next/server';
import { mastra } from '@/mastra';
import { refinementInputSchema } from '@/mastra/workflows/refinement-workflow';
import {
  verifyAccessToken,
  getIssuerFromEnv,
  getAccessSecretFromEnv,
} from '@/lib/auth';

function getBearerFromRequest(req: NextRequest): string | null {
  const hdr = req.headers.get('authorization') || req.headers.get('Authorization');
  if (hdr && hdr.startsWith('Bearer ')) return hdr.slice('Bearer '.length).trim();
  const cookie = req.cookies.get('accessToken')?.value; // adjust if your cookie differs
  return cookie ?? null;
}

export async function POST(req: NextRequest) {
  try {
    // 1) Session / auth
    const token = getBearerFromRequest(req);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const verified = await verifyAccessToken(token, {
      issuer: getIssuerFromEnv(),
      secret: getAccessSecretFromEnv(),
    });
    if ('status' in verified) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // 2) Validate input
    const body = await req.json();
    const input = refinementInputSchema.parse(body);

    // 3) getWorkflow('<registration key>') → createRunAsync() → run.start({ inputData })
    const wf = mastra.getWorkflow('refinementWorkflow');
    const run = await wf.createRunAsync();
    const result = await run.start({ inputData: input });

    return NextResponse.json(result, { status: 200 });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Unknown error';
    return NextResponse.json(
      { status: 'error', code: 'REFINE_FAILED', message: msg },
      { status: 400 },
    );
  }
}
