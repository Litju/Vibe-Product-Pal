import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

export default defineTool({
  description: 'Inspect the current selected object, file, or frame without mutating it.',
  inputSchema: z.object({}),
  execute: (input, ctx) => executeSemanticTool('inspect_selection', input, ctx),
});
