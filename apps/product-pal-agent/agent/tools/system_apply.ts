import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

export default defineTool({
  description:
    'Apply the pending System architecture proposal after the user explicitly approves it in the conversation. This canonically saves the proposed structure.',
  inputSchema: z.object({}),
  execute: (input, ctx) => executeSemanticTool('system_apply', input, ctx),
});
