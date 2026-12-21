import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { id } from '../lib/schemas.js';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

export default defineTool({
  description:
    'Inspect a bounded canonical projection of any VPP workspace arena without changing project state.',
  inputSchema: z.object({
    arena: z.enum(['Brainstorm', 'System', 'Design', 'Product', 'Prototype', 'Export']).optional(),
    scope: z.enum(['active-arena', 'project-summary']).optional(),
    targetId: id.optional(),
  }),
  execute: (input, ctx) => executeSemanticTool('inspect_workspace', input, ctx),
});
