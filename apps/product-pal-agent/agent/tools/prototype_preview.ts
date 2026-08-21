import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

export default defineTool({
  description:
    'Start, restart, or stop the bounded live preview for the exact synchronized canonical Prototype revision.',
  inputSchema: z.object({ action: z.enum(['start', 'restart', 'stop']) }),
  execute: (input, ctx) => executeSemanticTool('prototype_preview', input, ctx),
});
