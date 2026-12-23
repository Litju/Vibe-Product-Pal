import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

export default defineTool({
  description:
    'ACTIVE SYSTEM ONLY. After the plan changed, inspect_workspace lists the affected parts in staleParts. Use this for the ones that still fit the changed requirement as they are. Change the others with system_patch or a new system_compose.',
  inputSchema: z.object({
    partIds: z.array(z.string().min(1).max(200)).min(1).max(64),
  }),
  execute: (input, ctx) => executeSemanticTool('system_review', input, ctx),
});
