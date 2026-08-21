import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

export default defineTool({
  description:
    'Run one bounded engineering task against the exact synchronized canonical Prototype revision. Never accepts a raw command.',
  inputSchema: z.discriminatedUnion('task', [
    z.object({ task: z.literal('typecheck') }),
    z.object({ task: z.literal('lint') }),
    z.object({ task: z.literal('test') }),
    z.object({ task: z.literal('build') }),
    z.object({ task: z.literal('lock_dependencies') }),
    z.object({ task: z.literal('install_dependencies') }),
    z.object({ task: z.literal('package_script'), name: z.string().min(1).max(128) }),
  ]),
  execute: (input, ctx) => executeSemanticTool('prototype_execute', input, ctx),
});
