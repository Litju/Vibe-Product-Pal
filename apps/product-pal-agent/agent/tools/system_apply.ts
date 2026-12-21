import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

export default defineTool({
  description:
    'Apply the specified pending System architecture proposal after the user explicitly approves it in the conversation. This canonically saves the proposed structure.',
  inputSchema: z.object({ proposalId: z.string().min(1) }),
  execute: (input, ctx) => executeSemanticTool('system_apply', input, ctx),
});
