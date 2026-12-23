import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

const fileChange = z.object({
  path: z.string().min(1).max(240),
  baseSha256: z.string().nullable(),
  currentSha256: z.string().nullable(),
  content: z
    .string()
    .nullable()
    .optional()
    .describe(
      'Leave this out. The exact bytes are recovered from the prepared working tree and checked against currentSha256.',
    ),
});

export default defineTool({
  description:
    'Explicitly promote a previously prepared, trusted Prototype working-tree diff into canonical Product state. Requires direct user direction and exact revision/fingerprint bindings.',
  inputSchema: z.object({
    promotion: z.object({
      projectId: z.string().min(1).max(240),
      sandboxSessionId: z.string().min(1).max(240),
      baseCanonicalRevision: z.number().int().nonnegative(),
      baseWorkingRevision: z.number().int().nonnegative(),
      baseWorkspaceFingerprint: z.string().min(1).max(240),
      diff: z.object({
        projectId: z.string().min(1).max(240),
        sandboxSessionId: z.string().min(1).max(240),
        baseCanonicalRevision: z.number().int().nonnegative(),
        baseWorkspaceFingerprint: z.string().min(1).max(240),
        files: z.array(fileChange).min(1).max(120),
      }),
    }),
  }),
  execute: (input, ctx) => executeSemanticTool('prototype_promote', input, ctx),
});
