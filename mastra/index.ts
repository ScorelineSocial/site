// mastra/index.ts

import { Mastra } from '@mastra/core/mastra';
import { PinoLogger } from '@mastra/loggers';
import { refinementWorkflow } from './workflows/refinement-workflow';
import { refinementAgent } from './agents/refinement-agent';

export const mastra = new Mastra({
  workflows: { refinementWorkflow },
  agents: { refinementAgent },
  logger: new PinoLogger({ name: 'Mastra', level: 'info' }),
});
