import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { boundedText } from '../lib/schemas.js';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

const field = z.union([boundedText, z.array(boundedText).max(32)]).optional();

export default defineTool({
  description:
    'ACTIVE BRAINSTORM ONLY. Write the live Brainstorm brief. Never use this after Brainstorm has been accepted or while another arena is active. Put every field the conversation actually supports into a single `changes` object — synthesizing a brief is one change, not seven. Only write fields the user has genuinely answered; leave the rest out.',
  inputSchema: z.object({
    changes: z
      .object({
        productDirection: field,
        problem: field,
        audience: field,
        valueProposition: field,
        coreUseCases: field,
        constraints: field,
        successCriteria: field,
        notes: field,
      })
      .strict(),
  }),
  execute: (input, ctx) => executeSemanticTool('brainstorm_update', input, ctx),
});
