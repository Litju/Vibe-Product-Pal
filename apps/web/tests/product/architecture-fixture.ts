import type { SystemArchitectureDraft } from '@vibeproductpal/domain';

/**
 * A minimal complete architecture for tests that need to get past System.
 *
 * Initializing System transfers Brainstorm authority and nothing else, so any
 * journey that continues to Design has to compose an architecture first, the
 * same way a real project does. Traceability is deliberately omitted here so the
 * fixture works regardless of which decisions a given test confirmed; the
 * traceability rules themselves are covered in the domain composition tests.
 */
export const testArchitecture = (): SystemArchitectureDraft => ({
  actors: [{ name: 'Product builder', summary: 'Owns product decisions.' }],
  capabilities: [
    {
      name: 'Decision tracking',
      outcome: 'Decisions keep their authority.',
      components: ['Workspace client'],
    },
  ],
  components: [
    {
      name: 'Workspace client',
      boundary: 'User-facing workspace.',
      kind: 'Client',
      technology: 'React',
      capabilities: ['Decision tracking'],
      endpoints: ['GET /projects'],
    },
    {
      name: 'Project store',
      boundary: 'Persists decisions and lineage.',
      kind: 'Database',
      technology: 'PostgreSQL',
    },
  ],
  responsibilities: [
    {
      name: 'Decision ownership',
      description: 'Owns consequential decisions.',
      owner: 'Product builder',
      capabilities: ['Decision tracking'],
    },
  ],
  relationships: [
    {
      name: 'Builder owns workspace',
      relationshipType: 'ownership',
      from: { kind: 'actor', name: 'Product builder' },
      to: { kind: 'component', name: 'Workspace client' },
      description: 'The user retains acceptance authority.',
    },
  ],
  flows: [
    {
      name: 'Decision persistence',
      flowType: 'information',
      steps: [
        {
          from: { kind: 'component', name: 'Workspace client' },
          to: { kind: 'component', name: 'Project store' },
          description: 'Confirmed decisions are written once.',
        },
      ],
    },
  ],
  rules: [
    {
      name: 'Explicit confirmation',
      condition: 'A proposal is produced',
      effect: 'It applies only after the user confirms it.',
      appliesTo: [{ kind: 'component', name: 'Workspace client' }],
    },
  ],
  stateModels: [
    {
      name: 'Decision lifecycle',
      subject: { kind: 'component', name: 'Project store' },
      states: [
        { name: 'Proposed', description: 'Awaiting confirmation.' },
        { name: 'Confirmed', description: 'Canonical.' },
      ],
      initialState: 'Proposed',
      transitions: [
        {
          from: 'Proposed',
          to: 'Confirmed',
          trigger: 'User confirms',
          rules: ['Explicit confirmation'],
        },
      ],
    },
  ],
  constraints: [
    {
      name: 'Single writer',
      description: 'Only the application layer writes canonical state.',
      appliesTo: [{ kind: 'component', name: 'Project store' }],
    },
  ],
  failureModes: [
    {
      name: 'Store unavailable',
      description: 'Decisions cannot be persisted.',
      affectedComponents: ['Project store'],
      mitigations: ['Retry with backoff'],
      detection: 'Write failure',
    },
  ],
});
