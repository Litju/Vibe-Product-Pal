import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { boundedText } from '../lib/schemas.js';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

const name = z.string().min(1).max(200);
const trace = z
  .array(z.string().min(1).max(128))
  .max(32)
  .optional()
  .describe(
    'REQUIRED on actors, capabilities, components and responsibilities. Ids of accepted Brainstorm decisions this element answers to, taken from the accepted brief — for example product-direction, primary-user, problem, core-use-cases, constraints-and-boundaries. Only ids the accepted snapshot actually contains are allowed; a proposal where nothing traces back is rejected.',
  );

const endpoint = z.object({
  kind: z.enum(['actor', 'component']),
  name,
});

export default defineTool({
  description:
    'ACTIVE SYSTEM ARCHITECTURE REQUEST: call this tool when the active arena is System and the user asks for an architecture proposal. Derive it from the accepted Brainstorm brief. Elements are referred to by name; VibeProductPal assigns all identifiers. This produces a proposal for the user to inspect and apply — it does not change the project by itself. Compose an architecture that fits THIS product; never reuse a generic template.',
  inputSchema: z.object({
    actors: z
      .array(z.object({ name, summary: boundedText, traceIds: trace }))
      .max(24)
      .optional()
      .describe('People or external systems that interact with the product.'),
    capabilities: z
      .array(
        z.object({
          name,
          outcome: boundedText,
          components: z.array(name).max(24).optional(),
          traceIds: trace,
        }),
      )
      .max(24)
      .optional(),
    components: z
      .array(
        z.object({
          name,
          boundary: boundedText.describe('What this component owns and is responsible for.'),
          kind: z
            .enum([
              'Client',
              'Service',
              'API',
              'Database',
              'Auth',
              'Worker',
              'Queue',
              'Storage',
              'ExternalService',
              'Boundary',
            ])
            .optional(),
          technology: boundedText.optional(),
          capabilities: z.array(name).max(24).optional(),
          endpoints: z.array(boundedText).max(32).optional(),
          traceIds: trace,
        }),
      )
      .max(40)
      .optional(),
    responsibilities: z
      .array(
        z.object({
          name,
          description: boundedText,
          owner: name.describe('The name of an actor defined in this proposal.'),
          capabilities: z.array(name).max(24).optional(),
          traceIds: trace,
        }),
      )
      .max(24)
      .optional(),
    relationships: z
      .array(
        z.object({
          name,
          relationshipType: z.enum([
            'collaboration',
            'dependency',
            'ownership',
            'request',
            'data',
            'event',
          ]),
          from: endpoint,
          to: endpoint,
          description: boundedText,
          traceIds: trace,
        }),
      )
      .max(60)
      .optional(),
    flows: z
      .array(
        z.object({
          name,
          flowType: z.enum(['information', 'control']),
          steps: z
            .array(z.object({ from: endpoint, to: endpoint, description: boundedText }))
            .min(1)
            .max(24),
          traceIds: trace,
        }),
      )
      .max(24)
      .optional(),
    rules: z
      .array(
        z.object({
          name,
          condition: boundedText,
          effect: boundedText,
          appliesTo: z.array(endpoint).max(24).optional(),
          traceIds: trace,
        }),
      )
      .max(24)
      .optional(),
    stateModels: z
      .array(
        z.object({
          name,
          subject: endpoint,
          states: z
            .array(z.object({ name, description: boundedText }))
            .min(1)
            .max(24),
          initialState: name,
          transitions: z
            .array(
              z.object({
                from: name.describe('The name of a state defined in this state model.'),
                to: name.describe('The name of a state defined in this state model.'),
                trigger: boundedText,
                rules: z
                  .array(name)
                  .max(24)
                  .optional()
                  .describe(
                    'Names of rules defined in the rules array of this same proposal. Use the rule name exactly, never its condition or description.',
                  ),
              }),
            )
            .max(48)
            .optional(),
          traceIds: trace,
        }),
      )
      .max(16)
      .optional(),
    constraints: z
      .array(
        z.object({
          name,
          description: boundedText,
          appliesTo: z.array(endpoint).max(24).optional(),
          traceIds: trace,
        }),
      )
      .max(24)
      .optional(),
    failureModes: z
      .array(
        z.object({
          name,
          description: boundedText,
          affectedComponents: z.array(name).max(24).optional(),
          mitigations: z.array(boundedText).max(16).optional(),
          detection: boundedText,
          traceIds: trace,
        }),
      )
      .max(24)
      .optional(),
  }),
  execute: (input, ctx) => executeSemanticTool('system_compose', input, ctx),
});
