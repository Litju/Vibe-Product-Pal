import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

export default defineTool({
  description:
    'Reopen the Product Brief for editing when the user explicitly asks for it, including agreement to an earlier offer to reopen. Inspect the workspace first. This preserves later work and marks it for review.',
  inputSchema: z
    .object({
      expectedCanonicalRevision: z.number().int().nonnegative(),
    })
    .strict(),
  execute: (input, ctx) => executeSemanticTool('reopen_brainstorm', input, ctx),
});
