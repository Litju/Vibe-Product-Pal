import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { id } from '../lib/schemas.js';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

export default defineTool({
  description: 'Remove an existing System target through VPP history and recovery authority.',
  inputSchema: z.object({ targetId: id }),
  execute: (input, ctx) => executeSemanticTool('system_remove', input, ctx),
});
