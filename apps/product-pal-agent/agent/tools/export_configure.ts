import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

export default defineTool({
  description: 'Persist the canonical VPP Export working profile without external publication.',
  inputSchema: z.object({ profile: z.enum(['complete-project', 'clean-source']) }),
  execute: (input, ctx) => executeSemanticTool('export_configure', input, ctx),
});
