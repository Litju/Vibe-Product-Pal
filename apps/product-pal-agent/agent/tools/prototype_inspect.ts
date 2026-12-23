import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

export default defineTool({
  description:
    'Inspect bounded Prototype source, search results, diagnostics, runtime, or preview information without mutation. Read every file you need in one call: `operation: "read"` with `paths`.',
  inputSchema: z.union([
    z.object({
      operation: z.literal('read'),
      // Loose on purpose: a path that cannot exist is answered on its own, beside the others.
      paths: z.array(z.string().max(1_000)).min(1).max(20),
    }),
    z.object({ operation: z.literal('read'), path: z.string().min(1).max(240) }),
    z.object({ operation: z.literal('glob'), pattern: z.string().min(1).max(240) }),
    z.object({
      operation: z.literal('grep'),
      pattern: z.string().min(1).max(240),
      path: z.string().min(1).max(240).optional(),
    }),
    z.object({
      focus: z.enum(['source', 'diagnostics', 'runtime', 'preview']).optional(),
    }),
  ]),
  execute: (input, ctx) => executeSemanticTool('prototype_inspect', input, ctx),
});
