import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

export default defineTool({
  description:
    'Read bounded, sanitized Prototype preview status, runtime errors, or logs without mutating canonical state.',
  inputSchema: z.object({ query: z.enum(['status', 'errors', 'logs']) }),
  execute: (input, ctx) => executeSemanticTool('prototype_runtime', input, ctx),
});
