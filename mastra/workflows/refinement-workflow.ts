// mastra/workflows/refinement-workflow.ts

import { createStep, createWorkflow } from '@mastra/core/workflows';
import { z } from 'zod';

/**
 * INPUT: broad goal + today's date (date-only or ISO)
 * OUTPUT: strict JSON refinement (refined goal + YYYY-MM-DD timeframe)
 * Timezone logic: America/New_York (date semantics).
 */

// Accept "YYYY-MM-DD" or any ISO-ish string.
const dateOrDateTime = z.string().refine(
  (s) => /^\d{4}-\d{2}-\d{2}(T.*)?$/.test(s),
  'Must be YYYY-MM-DD or ISO datetime'
);

export const refinementInputSchema = z.object({
  goal: z.string().min(3, 'Goal is required'),
  today: dateOrDateTime.describe('YYYY-MM-DD or ISO datetime for current date (ET)'),
  // Optional hints the UX might pass through (agent may consider them)
  hints: z
    .object({
      minDays: z.number().int().positive().max(365).optional(),
      maxDays: z.number().int().positive().max(365).optional(),
      preferWeekdays: z.boolean().optional(),
      avoidWeekends: z.boolean().optional(),
    })
    .optional(),
});

// Strict output shape the app can rely on
export const refinementOutputSchema = z.object({
  status: z.literal('ok'),
  input: z.object({
    goal: z.string(),
    today: z.string(), // YYYY-MM-DD
  }),
  proposal: z.object({
    refined_goal: z.string(),
    timeframe: z.object({
      start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'start must be YYYY-MM-DD'),
      end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'end must be YYYY-MM-DD'),
    }),
    why_these_dates: z.string(),
  }),
  alternatives: z
    .array(
      z.object({
        refined_goal: z.string(),
        timeframe: z.object({
          start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        }),
        why_these_dates: z.string(),
      })
    )
    .default([]),
  notes: z.array(z.string()).default([]),
});

// ---------- helpers (ET date normalization) ----------
/**
 * Returns true if the given ET calendar date is in US DST for America/New_York.
 * Using the same US rule approximation as in your planning workflow.
 */
function isETDST(year: number, month: number, day: number): boolean {
  const firstWday = (y: number, mo: number): number => new Date(Date.UTC(y, mo - 1, 1)).getUTCDay();
  const nthSunday = (y: number, mo: number, n: number): number => {
    const w = firstWday(y, mo);
    const firstSun = 1 + ((7 - w) % 7);
    return firstSun + 7 * (n - 1);
  };
  const dstStartDay = nthSunday(year, 3, 2); // 2nd Sun in March
  const dstEndDay = nthSunday(year, 11, 1);  // 1st Sun in Nov
  if (month === 3 && day === dstStartDay) return true;
  if (month === 11 && day === dstEndDay) return false;
  const afterStart = month > 3 || (month === 3 && day >= dstStartDay);
  const beforeEnd = month < 11 || (month === 11 && day < dstEndDay);
  return afterStart && beforeEnd;
}

/** Convert any date/ISO to "YYYY-MM-DD" in America/New_York. */
function toETDateOnly(input: string): string {
  // If already date-only, assume it's ET date semantics and return.
  if (/^\d{4}-\d{2}-\d{2}$/.test(input)) return input;

  // Otherwise parse and convert to ET date
  const d = new Date(input);
  if (Number.isNaN(d.valueOf())) {
    throw new Error('Invalid date');
  }
  // Derive the ET offset on the resultant UTC timestamp by projecting to ET midnight of that moment.
  // Simpler approach: shift UTC -> ET via fixed guess using current calendar date in ET.
  // We'll compute the ET date by taking the UTC instant and mapping to ET calendar date.

  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  const dayUTC = d.getUTCDate();

  // We won't try to compute ET clock here; instead, get ET date by testing both EDT/EST offsets.
  const makeLocal = (offsetMinutes: number) => {
    const ms = d.getTime() + offsetMinutes * 60 * 1000;
    const dd = new Date(ms);
    const yy = dd.getUTCFullYear();
    const mm = String(dd.getUTCMonth() + 1).padStart(2, '0');
    const ddn = String(dd.getUTCDate()).padStart(2, '0');
    return `${yy}-${mm}-${ddn}`;
  };

  // Guess DST based on calendar date in ET derived from UTC date components.
  const dst = isETDST(y, m, dayUTC);
  return makeLocal(dst ? -240 : -300);
}

const gatherInput = createStep({
  id: 'refine-normalize-input',
  description:
    'Normalize inputs: coerce today to YYYY-MM-DD (America/New_York). Pass through goal and optional hints.',
  inputSchema: refinementInputSchema,
  outputSchema: z.object({
    goal: z.string(),
    today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    hints: refinementInputSchema.shape.hints.optional(),
  }),
  execute: async ({ inputData }) => {
    if (!inputData) throw new Error('Input data not found');
    const { goal, today, hints } = inputData;

    const todayET = toETDateOnly(today);

    return { goal, today: todayET, hints };
  },
});

import { refinementAgent } from '../agents/refinement-agent';

const runRefinement = createStep({
  id: 'refine-generate-proposal',
  description:
    'Ask the refinementAgent to produce a refined goal and YYYY-MM-DD timeframe (ET) with strict JSON.',
  inputSchema: z.object({
    goal: z.string(),
    today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    hints: refinementInputSchema.shape.hints.optional(),
  }),
  outputSchema: refinementOutputSchema,
  execute: async ({ inputData, mastra }) => {
    if (!inputData) throw new Error('Input data not found');

  const agent = mastra?.getAgent('refinementAgent') ?? refinementAgent;

    // Build a single, explicit prompt requesting STRICT JSON only.
    const prompt = `
Return STRICT JSON only in the required format.

Inputs:
- goal: ${JSON.stringify(inputData.goal)}
- today: ${JSON.stringify(inputData.today)}
- hints: ${JSON.stringify(inputData.hints ?? {})}

Requirements:
- Interpret "today" as America/New_York date.
- Propose a concrete timeframe with start >= today and end > start.
- All dates must be "YYYY-MM-DD" (no times).
- Provide 1–2 alternatives.
- Keep "why_these_dates" concise (1–2 sentences).
    `.trim();

    const response = await agent.stream([{ role: 'user', content: prompt }]);

    let buf = '';
    for await (const chunk of response.textStream) buf += chunk;

    const startIdx = buf.indexOf('{');
    const endIdx = buf.lastIndexOf('}');
    if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
      throw new Error('Agent did not return JSON');
    }

    const rawJson = buf.slice(startIdx, endIdx + 1);
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch (e) {
      console.error('Failed to parse agent JSON', e);
      throw new Error('Failed to parse agent JSON');
    }

    const refined = refinementOutputSchema.parse(parsed);
    // Validate basic ordering: start >= today, end > start
    const start = refined.proposal.timeframe.start;
    const end = refined.proposal.timeframe.end;
    if (start < inputData.today) {
      throw new Error('Refinement produced a start date before today');
    }
    if (end <= start) {
      throw new Error('Refinement produced an invalid end date');
    }
    // Also validate alternatives (best-effort)
    for (const alt of refined.alternatives ?? []) {
      if (alt.timeframe.start < inputData.today) {
        throw new Error('An alternative starts before today');
      }
      if (alt.timeframe.end <= alt.timeframe.start) {
        throw new Error('An alternative has invalid dates');
      }
    }

    return refined;
  },
});

export const refinementWorkflow = createWorkflow({
  id: 'refinement-workflow',
  inputSchema: refinementInputSchema,
  outputSchema: refinementOutputSchema,
})
  .then(gatherInput)
  .then(runRefinement);

refinementWorkflow.commit();

export type RefinementWorkflowInput = z.infer<typeof refinementInputSchema>;
export type RefinementWorkflowOutput = z.infer<typeof refinementOutputSchema>;
