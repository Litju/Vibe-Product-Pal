import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { boundedText, id, safeStyle } from '../lib/schemas.js';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

export default defineTool({
  description: 'Create one bounded canonical Design object.',
  inputSchema: z.object({
    kind: z.enum([
      'frame',
      'component',
      'text',
      'shape',
      'image-placeholder',
      'button',
      'input',
      'card',
      'navigation',
    ]),
    parentId: id.optional(),
    name: boundedText.optional(),
    text: boundedText.optional(),
    frame: z
      .object({
        x: z.number().finite(),
        y: z.number().finite(),
        width: z.number().positive().finite(),
        height: z.number().positive().finite(),
      })
      .optional(),
    style: safeStyle.optional(),
  }),
  execute: (input, ctx) => executeSemanticTool('design_create', input, ctx),
});
