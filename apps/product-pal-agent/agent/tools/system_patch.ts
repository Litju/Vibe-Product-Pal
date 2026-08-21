import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { boundedText, id } from '../lib/schemas.js';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

export default defineTool({
  description: 'Persist a bounded update to an existing canonical System component.',
  inputSchema: z.object({
    targetId: id,
    changes: z.object({
      name: boundedText.optional(),
      responsibility: boundedText.optional(),
      technology: boundedText.optional(),
      description: boundedText.optional(),
      notes: boundedText.optional(),
    }),
  }),
  execute: (input, ctx) => executeSemanticTool('system_patch', input, ctx),
});
