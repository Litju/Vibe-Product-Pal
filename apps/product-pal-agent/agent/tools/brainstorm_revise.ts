import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { criteriaList, discoveryDetails, said } from '../lib/schemas.js';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

const change = z.object({
  id: z
    .string()
    .min(1)
    .max(64)
    .describe(
      'An id from the plan, such as req-002. To confirm, also a brief line such as problem.',
    ),
  action: z
    .enum(['revise', 'remove', 'confirm', 'resolve'])
    .describe(
      'revise: change it; send only the fields that change, the earlier version is kept. remove: take it out, on the record. confirm: the person agreed to your proposal. resolve: a question is answered or a contradiction settled.',
    ),
  text: z.string().min(1).max(2_000).optional().describe('revise: the new sentence.'),
  resolution: z.string().min(1).max(2_000).optional().describe('resolve: the answer, or what won.'),
  said,
  why: z.string().max(500).optional().describe('Why it changes, in a few words.'),
  criteria: criteriaList.describe(
    'revise a requirement: criteria to add. Change an existing one by its own ac- id.',
  ),
  ...discoveryDetails,
});

export default defineTool({
  description:
    'ACTIVE BRAINSTORM ONLY. Change, remove, confirm or resolve items already in the plan, by id. Keep the id when the same thing is reworded. When it becomes a different thing, remove it and add a new one. What the person said can only be changed with their own words in "said".',
  inputSchema: z.object({ changes: z.array(change).min(1).max(30) }),
  execute: (input, ctx) => executeSemanticTool('brainstorm_revise', input, ctx),
});
