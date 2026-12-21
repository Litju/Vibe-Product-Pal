import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

export default defineTool({
  description:
    'View or advance one arena when the user asks. Explicitly reopen an earlier arena only at the user?s direction after inspecting its canonical revision. For forward navigation supply the inspected working revision of the current active arena.',
  inputSchema: z.object({
    target: z.enum(['Brainstorm', 'System', 'Design', 'Prototype', 'Export']),
    action: z.literal('reopen').optional(),
    expectedCanonicalRevision: z.number().int().nonnegative().optional(),
    expectedWorkingRevision: z.number().int().nonnegative().optional(),
  }),
  execute: (input, ctx) => executeSemanticTool('navigate_arena', input, ctx),
});
