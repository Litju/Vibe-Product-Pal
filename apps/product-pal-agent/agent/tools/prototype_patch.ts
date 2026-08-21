import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

export default defineTool({
  description:
    'Prepare a bounded Prototype source patch in the trusted working tree. The returned promotion object must be passed unchanged to prototype_promote before the change is canonical.',
  inputSchema: z.object({
    files: z
      .array(z.object({ path: z.string().min(1).max(240), patch: z.string().min(1).max(500_000) }))
      .min(1)
      .max(50),
  }),
  execute: (input, ctx) => executeSemanticTool('prototype_patch', input, ctx),
});
