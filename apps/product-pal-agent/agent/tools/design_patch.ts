import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { boundedText, designAction, designBinding, id, safeStyle } from '../lib/schemas.js';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

export default defineTool({
  description:
    'Persist a bounded visual, content, action or data-binding update to an existing Design object. Set binding to connect an element to an entity, field or metric of the System data model when it should show or change data, for example to turn a static Card into a collection.',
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
      action: designAction.optional(),
      binding: designBinding.optional(),
    }),
  }),
  execute: (input, ctx) => executeSemanticTool('design_patch', input, ctx),
});
