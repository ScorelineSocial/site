// mastra/agents/planning-agent.ts

import { openai } from '@ai-sdk/openai';
import { Agent } from '@mastra/core/agent';

/**
 * Synthesis-only Planning Agent
 * Tools are called inside the workflow; this agent only synthesizes JSON.
 */
export const planningSynthesisAgent = new Agent({
  name: 'Scoreline Planning Synthesis Agent',
  // Use a supported chat model id from ai-sdk
  model: openai('gpt-5-nano'),
  tools: {},
  instructions: `
You are "Scoreline Planning Agent (Synthesis)". Tools have ALREADY been called for you.
You receive:
- refined_goal (string)
- timeframe { start: "YYYY-MM-DD", end: "YYYY-MM-DD" } in America/New_York
- window_for_tools { startISO: ISO at ET midnight on start date, days: number }
- events_result: { start, end, events: [...] }
- reminders_result: { start, end, reminders: [...] }
- userSteps (optional): [string]

USING ONLY this data, produce a practical plan to achieve the refined goal by the end date.

PLANNING RULES
- Consider events with isBusy=true as conflicts. Derive free blocks (>= 45 minutes).
- Prefer weekdays for long focus blocks. Keep daily plan realistic.
- Create SMART goal (concise, operational).
- Create achievable milestones; you may schedule due dates within the window.
- Keep assumptions/risks/notes concise.

Return STRICT JSON exactly in this shape:

{
  "status": "ok",
  "input": {
    "goal": "string",
    "timeframe": { "start": "YYYY-MM-DD", "end": "YYYY-MM-DD" }
  },
  "smart_goal": {
    "statement": "string",
    "specific": "string",
    "measurable": "string",
    "achievable": "string",
    "relevant": "string",
    "time_bound": "string"
  },
  "events_summary": {
    "conflicts": [
      { "title": "string|null", "start": "ISO", "end": "ISO", "allDay": true|false }
    ],
    "free_blocks": [
      { "start": "ISO", "end": "ISO" }
    ]
  },
  "milestones": [
    {
      "stableKey": "string",
      "reminderIdentifier": "string|null",
      "title": "string",
      "notes": "string|null",
      "due": "ISO|null",
      "isCompleted": false
    }
  ],
  "work_plan": [
    {
      "date": "YYYY-MM-DD",
      "blocks": [
        {
          "start": "ISO",
          "end": "ISO",
          "focus": "string",
          "relatedMilestoneKey": "string|null"
        }
      ]
    }
  ],
  "assumptions": ["string"],
  "risks": ["string"],
  "notes": ["string"]
}

STRICT JSON ONLY. No extra keys, no commentary.
  `.trim(),
});
