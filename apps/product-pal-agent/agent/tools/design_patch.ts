import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { boundedText, id, safeStyle } from '../lib/schemas.js';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

export default defineTool({
  description: 'Persist a bounded visual or content update to an existing Design object.',
  inputSchema: z.object({
    targetId: id,
    changes: z.object({
      name: boundedText.optional(),
      text: boundedText.optional(),
      x: z.number().finite().optional(),
      y: z.number().finite().optional(),
      width: z.number().positive().finite().optional(),
      height: z.number().positive().finite().optional(),
      opacity: z.number().min(0).max(1).optional(),
      visible: z.boolean().optional(),
      style: safeStyle.optional(),
    }),
  }),
  execute: (input, ctx) => executeSemanticTool('design_patch', input, ctx),
});
