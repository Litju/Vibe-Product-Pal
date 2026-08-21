import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { boundedText, id } from '../lib/schemas.js';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

export default defineTool({
  description: 'Persist a relationship between two existing canonical System components.',
  inputSchema: z.object({
    sourceId: id,
    targetId: id,
    relationship: boundedText,
    label: boundedText.optional(),
  }),
  execute: (input, ctx) => executeSemanticTool('system_connect', input, ctx),
});
