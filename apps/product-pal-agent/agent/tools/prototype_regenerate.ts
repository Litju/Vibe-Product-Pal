import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

export default defineTool({
  description:
    'Rebuild the generated full-stack app after the accepted System or Design changed. Files nobody edited follow the new architecture; edited files are kept and returned as conflicts. Use only when Product is stale against accepted upstream work.',
  inputSchema: z.object({}),
  execute: (input, ctx) => executeSemanticTool('prototype_regenerate', input, ctx),
});
