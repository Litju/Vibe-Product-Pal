import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

export default defineTool({
  description:
    'View the current or an earlier arena without editing it. To advance from the active arena, save the work first. Brainstorm requires eight confirmed Product Brief fields before advancing to System.',
  inputSchema: z.object({
    target: z.enum(['Brainstorm', 'System', 'Design', 'Prototype', 'Export']),
  }),
  execute: (input, ctx) => executeSemanticTool('navigate_arena', input, ctx),
});
