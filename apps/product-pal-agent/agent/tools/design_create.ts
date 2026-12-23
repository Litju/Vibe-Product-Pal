import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { boundedText, designAction, designBinding, id, safeStyle } from '../lib/schemas.js';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

export default defineTool({
  description:
    'Create one bounded canonical Design object. Bind it when it should show or change data: a collection for a list or table of rows, a form for create or edit, a field inside a form (Input) or a collection (Text), a detail view, a metric (count, sum or avg) or a filter. Use entity and field names from the accepted System data model. Give a Button a submitInput action to submit its enclosing form, or a navigate action to open another screen.',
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
    binding: designBinding.optional(),
    action: designAction.optional(),
  }),
  execute: (input, ctx) => executeSemanticTool('design_create', input, ctx),
});
