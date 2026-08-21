import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

export default defineTool({
  description:
    'Checkpoint through VPP authority and navigate to the requested arena in the same Product Pal session.',
  inputSchema: z.object({
    target: z.enum(['Brainstorm', 'System', 'Design', 'Prototype', 'Export']),
  }),
  execute: (input, ctx) => executeSemanticTool('navigate_arena', input, ctx),
});
