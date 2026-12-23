import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

export default defineTool({
  description:
    'Run bounded engineering tasks against the exact synchronized Prototype source. Never accepts a raw command. Use `checks` to install what is needed and run every check the app defines in one call; it stops at the first failure and lists what has not run in `notRun`. Its last step, `requirements`, observes a separate copy of the running app from outside: only that proves a requirement, and tests the app runs on itself do not. A check that already passed for exactly the same source is answered from that result.',
  inputSchema: z.discriminatedUnion('task', [
    z.object({ task: z.literal('checks') }),
    z.object({ task: z.literal('typecheck') }),
    z.object({ task: z.literal('lint') }),
    z.object({ task: z.literal('test') }),
    z.object({ task: z.literal('build') }),
    z.object({ task: z.literal('requirements') }),
    z.object({ task: z.literal('lock_dependencies') }),
    z.object({ task: z.literal('install_dependencies') }),
    z.object({ task: z.literal('package_script'), name: z.string().min(1).max(128) }),
  ]),
  execute: (input, ctx) => executeSemanticTool('prototype_execute', input, ctx),
});
