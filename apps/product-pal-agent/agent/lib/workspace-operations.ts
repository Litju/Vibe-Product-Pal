import { z } from 'zod';

/**
 * The agent-facing mirror of WorkspaceOperation in @vibeproductpal/domain
 * (workspace-tree.ts). The web route and eve-tools re-validate with the domain
 * parser, which is the authority; this schema only shapes what the model sees.
 */
const WORKSPACE_MAX_OPERATIONS = 60;
const WORKSPACE_MAX_PATH = 180;
const WORKSPACE_MAX_FILE_CHARS = 512 * 1024;

const workspacePath = z.string().min(1).max(WORKSPACE_MAX_PATH);
const sha256Hex = z
  .string()
  .regex(/^[a-f0-9]{64}$/u, 'baseSha256 must be a lowercase sha256 hex digest');
const fileContent = z.string().max(WORKSPACE_MAX_FILE_CHARS);

export const workspaceOperationSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('create'),
    path: workspacePath,
    content: fileContent,
  }),
  z.strictObject({
    type: z.literal('modify'),
    path: workspacePath,
    baseSha256: sha256Hex,
    content: fileContent,
  }),
  z.strictObject({
    type: z.literal('delete'),
    path: workspacePath,
    baseSha256: sha256Hex,
  }),
  z.strictObject({
    type: z.literal('rename'),
    path: workspacePath,
    to: workspacePath,
    baseSha256: sha256Hex,
    content: fileContent.optional(),
  }),
]);

export const workspaceOperationsSchema = z
  .array(workspaceOperationSchema)
  .min(1)
  .max(WORKSPACE_MAX_OPERATIONS);
