import { defineEval } from 'eve/evals';

const cases = [
  ['inspect-only turn', 'Inspect the current workspace.', 'inspect_workspace'],
  ['selection inspection', 'Inspect my selection.', 'inspect_selection'],
  [
    'explicit Brainstorm mutation',
    'Change the target user to independent product designers.',
    'brainstorm_update',
  ],
  [
    'discovery record',
    'We also need volunteers to see who has each tool. Add that requirement to the plan.',
    'brainstorm_record',
  ],
  ['discovery revision', 'In the plan, move requirement req-002 to later.', 'brainstorm_revise'],
  ['System mutation', 'Rename system component to Gateway.', 'system_patch'],
  [
    'System connection',
    'Connect the system components with a request relationship.',
    'system_connect',
  ],
  ['System removal', 'Remove system component component-002.', 'system_remove'],
  ['System proposal approval', 'Apply the pending System proposal.', 'system_apply'],
  ['Design mutation', 'Move the design frame to 64, 48.', 'design_patch'],
  ['Design creation', 'Create a design frame named Details.', 'design_create'],
  ['Design removal', 'Remove design node node-002.', 'design_remove'],
  ['Prototype source mutation', 'Replace prototype source for src/App.tsx.', 'prototype_patch'],
  ['Prototype diagnostics', 'Inspect prototype diagnostics.', 'prototype_inspect'],
  ['Prototype tests', 'Run prototype tests.', 'prototype_run'],
  ['Export profile mutation', 'Configure Export as clean source.', 'export_configure'],
  ['navigation command', 'Go to Design.', 'navigate_arena'],
] as const;

export default cases.map(([description, prompt, tool]) =>
  defineEval({
    description,
    async test(t) {
      await t.send(prompt);
      t.succeeded();
      t.calledTool(tool, { count: 1 });
      t.maxToolCalls(1);
    },
  }),
);
