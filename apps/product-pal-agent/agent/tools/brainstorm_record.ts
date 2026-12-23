import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { criteriaList, discoveryDetails, said } from '../lib/schemas.js';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

const item = z.object({
  kind: z
    .enum([
      'person',
      'evidence',
      'need',
      'concept',
      'requirement',
      'assumption',
      'question',
      'decision',
      'contradiction',
    ])
    .describe(
      'person: who uses it or has a stake. evidence: what shows the problem is real. need: what a person must get done. concept: one way to build it. requirement: one thing the product does, or a quality it has. assumption: taken for granted because nobody knows. question: still open. decision: settled. contradiction: two things that cannot both hold.',
    ),
  text: z.string().min(1).max(2_000).describe("One plain sentence in the person's language."),
  key: z
    .string()
    .max(64)
    .optional()
    .describe('A short name, so other items in this call can link here.'),
  said,
  assumed: z
    .boolean()
    .optional()
    .describe('True when the person does not know and you filled it in.'),
  criteria: criteriaList.describe(
    'requirement: how to tell it works. "Given ..., when ..., then ..." or something measurable. Most important first.',
  ),
  ...discoveryDetails,
});

export default defineTool({
  description:
    'ACTIVE BRAINSTORM ONLY. Add what came out of the conversation to the plan: people, needs, requirements with criteria, alternatives, assumptions, open questions, decisions and contradictions. Send everything from this turn in one call. VibeProductPal gives each item its id; the result lists the ids and what is still weak in the plan. To change something already there, use brainstorm_revise.',
  inputSchema: z.object({ items: z.array(item).min(1).max(30) }),
  execute: (input, ctx) => executeSemanticTool('brainstorm_record', input, ctx),
});
