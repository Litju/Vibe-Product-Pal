import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { boundedText } from '../lib/schemas.js';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

export default defineTool({
  description: 'Create one canonical Design screen (artboard) with its own route.',
  inputSchema: z.object({
    name: boundedText,
    route: boundedText,
  }),
  execute: (input, ctx) => executeSemanticTool('design_screen_create', input, ctx),
});
