import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

export default defineTool({
  description:
    'Compatibility alias for bounded Prototype preview/check operations. Prefer prototype_execute and prototype_preview.',
  inputSchema: z.object({ action: z.enum(['refresh-preview', 'run-checks', 'run-tests']) }),
  execute: (input, ctx) => executeSemanticTool('prototype_run', input, ctx),
});
