import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';
import { workspaceOperationsSchema } from '../lib/workspace-operations.js';

export default defineTool({
  description:
    'Prepare a bounded Prototype source change in the trusted working tree. Pass `operations` (create, modify, delete or rename, each with the sha256 of the bytes it replaces) to add, edit, remove or move files, or the legacy `files` list to replace the content of existing files. The returned promotion object must be passed unchanged to prototype_promote before the change is canonical.',
  inputSchema: z
    .object({
      operations: workspaceOperationsSchema.optional(),
      files: z
        .array(
          z.object({ path: z.string().min(1).max(240), patch: z.string().min(1).max(500_000) }),
        )
        .min(1)
        .max(60)
        .optional(),
    })
    .refine((value) => (value.operations === undefined) !== (value.files === undefined), {
      message: 'Provide exactly one of operations or files.',
    }),
  execute: (input, ctx) => executeSemanticTool('prototype_patch', input, ctx),
});
