import { defineAgent, defineDynamic } from 'eve';
import { mockModel } from 'eve/evals';
import { createOpenAI } from '@ai-sdk/openai';
import { appendFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { openCodeSessionHeaders } from './lib/opencode-session.js';
import { statelessOpenCodeModel } from './lib/opencode-model.js';

const modelName = process.env.VPP_EVE_MODEL ?? 'gpt-5.6-luna';
const providerId = process.env.VPP_EVE_PROVIDER ?? 'opencode-go';
const goBaseUrl = 'https://opencode.ai/zen/go/v1';
const goResponsesEndpoint = `${goBaseUrl}/responses`;
const goResponsesBaseUrl = (() => {
  const configured = process.env.VPP_EVE_BASE_URL?.trim();
  if (configured === undefined || configured === '') return goBaseUrl;
  const base = configured.endsWith('/responses')
    ? configured.slice(0, -'/responses'.length)
    : configured;
  if (base.startsWith('https://opencode.ai/') && !base.startsWith(goBaseUrl)) return goBaseUrl;
  return base;
})();

if (providerId !== 'opencode-go') throw new Error('Product Pal requires the OpenCode Go provider.');

type JsonRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is JsonRecord =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const safeProviderLabel = (value: unknown): string | undefined =>
  typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/u.test(value) ? value : undefined;

/** OpenCode rejects top-level oneOf/anyOf tool schemas; Eve still validates the original input. */
const openCodeToolParameters = (schema: unknown): unknown => {
  if (!isRecord(schema)) return schema;
  const alternatives = Array.isArray(schema.oneOf)
    ? schema.oneOf
    : Array.isArray(schema.anyOf)
      ? schema.anyOf
      : undefined;
  if (alternatives === undefined || !alternatives.every(isRecord)) return schema;
  const branches = alternatives;
  const propertyNames = [
    ...new Set(
      branches.flatMap((branch) =>
        isRecord(branch.properties) ? Object.keys(branch.properties) : [],
      ),
    ),
  ];
  const properties: JsonRecord = {};
  for (const name of propertyNames) {
    const candidates = branches
      .map((branch) => (isRecord(branch.properties) ? branch.properties[name] : undefined))
      .filter(isRecord);
    if (candidates.length === 0) continue;
    const literals = candidates.flatMap((candidate) =>
      Array.isArray(candidate.enum)
        ? candidate.enum
        : 'const' in candidate
          ? [candidate.const]
          : [],
    );
    properties[name] =
      literals.length === 0 ? candidates[0]! : { type: 'string', enum: [...new Set(literals)] };
  }
  const required = propertyNames.filter((name) =>
    branches.every((branch) => Array.isArray(branch.required) && branch.required.includes(name)),
  );
  return {
    ...(schema.$schema === undefined ? {} : { $schema: schema.$schema }),
    type: 'object',
    properties,
    ...(required.length === 0 ? {} : { required }),
    additionalProperties: false,
  };
};

const openCodeResponsesRequestBody = (body: Record<string, any>): Record<string, any> => {
  const normalized: Record<string, any> = {
    ...body,
    ...(Array.isArray(body.tools)
      ? {
          tools: body.tools.map((tool: unknown) => {
            if (!isRecord(tool)) return tool;
            if (tool.type === 'function' && isRecord(tool.parameters))
              return {
                ...tool,
                parameters: openCodeToolParameters(tool.parameters),
              };
            if (!isRecord(tool.function)) return tool;
            return {
              ...tool,
              function: {
                ...tool.function,
                parameters: openCodeToolParameters(tool.function.parameters),
              },
            };
          }),
        }
      : {}),
  };
  const inputText = JSON.stringify(normalized.input ?? normalized.messages ?? '');
  const inputItems = Array.isArray(normalized.input)
    ? normalized.input
    : Array.isArray(normalized.messages)
      ? normalized.messages
      : [];
  const latestUserIndex = [...inputItems]
    .map((item, index) => ({ item, index }))
    .reverse()
    .find(({ item }) => isRecord(item) && item.role === 'user')?.index;
  const latestUser = latestUserIndex === undefined ? undefined : inputItems[latestUserIndex];
  const latestUserText = JSON.stringify(latestUser ?? '');
  const sessionBootstrapMessage =
    'Initialize this Product Pal session. Do not call tools or change any workspace. Wait for the next user instruction.';
  if (latestUserText.includes(sessionBootstrapMessage)) normalized.tool_choice = 'none';
  return normalized;
};

interface ProviderRequestShape {
  hasImage: boolean;
  imageCount: number;
  imageBytes: number;
  imageMediaType: string;
  toolCount: number;
  contextBytes: number;
  systemComposeRouting: string;
  routingEvidence: string;
}

const emptyProviderRequestShape = (): ProviderRequestShape => ({
  hasImage: false,
  imageCount: 0,
  imageBytes: 0,
  imageMediaType: 'none',
  toolCount: 0,
  contextBytes: 0,
  systemComposeRouting: 'not-requested',
  routingEvidence: 'none',
});

const providerRequestShape = (body: Record<string, any>): ProviderRequestShape => {
  const shape = emptyProviderRequestShape();
  const mediaTypes = new Set<string>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!isRecord(value)) return;
    const type = typeof value.type === 'string' ? value.type : '';
    if (type === 'input_image' || type === 'image' || type === 'file') {
      shape.hasImage = true;
      shape.imageCount += 1;
      if (typeof value.mediaType === 'string') mediaTypes.add(value.mediaType);
      const source =
        typeof value.data === 'string'
          ? value.data
          : typeof value.image_url === 'string'
            ? value.image_url
            : isRecord(value.image_url) && typeof value.image_url.url === 'string'
              ? value.image_url.url
              : undefined;
      if (source?.startsWith('data:') === true) {
        const encoded = source.match(/^data:[^;,]+;base64,(.*)$/u)?.[1];
        if (encoded !== undefined) {
          try {
            shape.imageBytes += Buffer.byteLength(encoded, 'base64');
          } catch {
            /* shape metrics must never break provider dispatch */
          }
        }
      }
    }
    Object.values(value).forEach(visit);
  };
  visit(body.input ?? body.messages ?? null);
  shape.toolCount = Array.isArray(body.tools) ? body.tools.length : 0;
  const inputItems = Array.isArray(body.input)
    ? body.input
    : Array.isArray(body.messages)
      ? body.messages
      : [];
  const latestUser = [...inputItems]
    .reverse()
    .find((item) => isRecord(item) && item.role === 'user');
  const latestUserText = JSON.stringify(latestUser ?? '');
  const inputText = JSON.stringify(body.input ?? body.messages ?? '');
  const nonToolRequestText = JSON.stringify(
    Object.fromEntries(Object.entries(body).filter(([key]) => key !== 'tools')),
  );
  const userItemEvidence = inputItems
    .filter((item) => isRecord(item) && item.role === 'user')
    .slice(-4)
    .map((item) => {
      const raw = JSON.stringify(isRecord(item) ? (item.content ?? item) : item);
      return `${raw.length}:${raw.includes('route-log') ? 'route' : 'no-route'}:${raw.includes('System') ? 'system' : 'no-system'}:${raw.includes('architecture') ? 'arch' : 'no-arch'}`;
    })
    .join('|');
  const latestSystemSignalIndex = inputText.lastIndexOf('[Active arena: System]');
  shape.routingEvidence = [
    inputText.includes('brainstorm_update') ? 'brainstorm-history' : 'no-brainstorm-history',
    /route[- ]log/u.test(inputText) ? 'route-log' : 'no-route-log',
    /architecture proposal|architecture/u.test(inputText) ? 'architecture' : 'no-architecture',
    inputText.length > 0 ? `input-${inputText.length}` : 'input-empty',
    `keys-${
      Object.keys(body)
        .filter((key) => key !== 'tools')
        .sort()
        .join(',') || 'none'
    }`,
    `input-shape-${
      Array.isArray(body.input)
        ? body.input
            .slice(-8)
            .map((item) =>
              isRecord(item)
                ? `${String(item.role ?? '-')}:${String(item.type ?? '-')}`
                : typeof item,
            )
            .join('|')
        : typeof body.input
    }`,
    /route[- ]log/u.test(nonToolRequestText) ? 'non-tool-route-log' : 'non-tool-no-route-log',
    /architecture proposal|architecture/u.test(nonToolRequestText)
      ? 'non-tool-architecture'
      : 'non-tool-no-architecture',
    `users-${userItemEvidence || 'none'}`,
  ].join(',');
  shape.systemComposeRouting =
    latestUserText.includes('[Active arena: System]') || latestSystemSignalIndex >= 0
      ? /system_compose|architecture proposal|architecture/u.test(
          latestUserText.slice(-1000) +
            (latestSystemSignalIndex >= 0 ? inputText.slice(latestSystemSignalIndex) : '') +
            inputText,
        )
        ? body.tool_choice?.name === 'system_compose'
          ? 'forced'
          : 'requested-not-forced'
        : 'system-without-compose-intent'
      : 'not-system';
  try {
    shape.contextBytes = Buffer.byteLength(
      JSON.stringify(body.input ?? body.messages ?? null) ?? 'null',
      'utf8',
    );
  } catch {
    shape.contextBytes = 0;
  }
  shape.imageMediaType = [...mediaTypes].sort().join(',') || 'none';
  return shape;
};

const providerDiagnosticPath = (): string | undefined => {
  const path = process.env.VPP_EVE_DIAGNOSTICS_FILE?.trim();
  return path === undefined || path === '' ? undefined : path;
};

const appendProviderDiagnostic = (fields: string): void => {
  const path = providerDiagnosticPath();
  if (path === undefined) return;
  try {
    appendFileSync(
      path,
      `${new Date().toISOString()} provider=opencode-go model=${modelName} endpoint=${goResponsesEndpoint} ${fields}\n`,
      'utf8',
    );
  } catch {
    /* provider diagnostics must never break the request */
  }
};

const providerResponseClassification = async (
  response: Response,
  shape: ProviderRequestShape,
  startedAt: number,
): Promise<void> => {
  let errorType = 'none';
  let errorCode = 'none';
  if (!response.ok) {
    try {
      const parsed: unknown = await response.clone().json();
      const root = isRecord(parsed) ? parsed : {};
      const error = isRecord(root.error) ? root.error : root;
      errorType = safeProviderLabel(error.type) ?? 'HTTP_ERROR';
      errorCode = safeProviderLabel(error.code) ?? 'none';
    } catch {
      errorType = 'HTTP_ERROR';
    }
  }
  let responseToolNames = 'none';
  try {
    const responseText = await response.clone().text();
    const names = [
      ...responseText.matchAll(
        /(?:tool_call|function_call|tool_use)[^\n]{0,400}?name["'=:\\s]+["']?([A-Za-z0-9_-]+)/giu,
      ),
    ]
      .map((match) => match[1])
      .filter((name): name is string => name !== undefined);
    responseToolNames = [...new Set(names)].slice(0, 12).join(',') || 'none';
  } catch {
    responseToolNames = 'unreadable';
  }
  appendProviderDiagnostic(
    [
      `httpStatus=${response.status}`,
      `providerRequestLatencyMs=${Math.round((performance.now() - startedAt) * 10) / 10}`,
      `providerRequestId=${response.headers.get('x-request-id') ?? response.headers.get('request-id') ?? 'none'}`,
      `errorType=${errorType}`,
      `errorCode=${errorCode}`,
      `hasImage=${shape.hasImage}`,
      `imageCount=${shape.imageCount}`,
      `imageBytes=${shape.imageBytes}`,
      `imageMediaType=${shape.imageMediaType}`,
      `toolCount=${shape.toolCount}`,
      `contextBytes=${shape.contextBytes}`,
      `systemComposeRouting=${shape.systemComposeRouting}`,
      `routingEvidence=${shape.routingEvidence}`,
      `responseToolNames=${responseToolNames}`,
    ].join(' '),
  );
};

/**
 * How long one provider request may take before it is abandoned.
 *
 * A request with no deadline is worse than a failed one: the assistant sits
 * "thinking" forever, nothing is written to diagnostics, and the person is
 * given no reason and no way forward. A bounded request always ends in either
 * an answer or a reported failure.
 */
const providerRequestTimeoutMs = (): number => {
  const configured = Number.parseInt(process.env.VPP_EVE_PROVIDER_TIMEOUT_MS?.trim() ?? '', 10);
  return Number.isFinite(configured) && configured > 0 ? configured : 120_000;
};

const createOpenCodeGoModel = (sessionId?: string) => {
  const openCodeGo = createOpenAI({
    name: 'opencode-go',
    baseURL: goResponsesBaseUrl,
    apiKey: process.env.OPENCODE_API_KEY,
    headers: openCodeSessionHeaders(sessionId),
    fetch: async (input, init) => {
      const startedAt = performance.now();
      const deadline = AbortSignal.timeout(providerRequestTimeoutMs());
      // The caller's own cancellation still has to win; the deadline only adds a
      // second way for the request to end.
      const signal = init?.signal == null ? deadline : AbortSignal.any([init.signal, deadline]);
      let requestInit = init === undefined ? { signal } : { ...init, signal };
      let shape = emptyProviderRequestShape();
      try {
        if (typeof init?.body === 'string') {
          const body = openCodeResponsesRequestBody(JSON.parse(init.body) as Record<string, any>);
          if (Array.isArray(body.input)) {
            for (const item of body.input) {
              if (!isRecord(item) || !Array.isArray(item.content)) continue;
              for (const part of item.content) {
                if (isRecord(part) && part.type === 'input_image' && part.detail === undefined)
                  part.detail = 'auto';
              }
            }
          }
          shape = providerRequestShape(body);
          requestInit = { ...requestInit, body: JSON.stringify(body) };
        }
        const response = await fetch(input, requestInit);
        await providerResponseClassification(response, shape, startedAt);
        return response;
      } catch (caught) {
        appendProviderDiagnostic(
          [
            'httpStatus=none',
            `providerRequestLatencyMs=${Math.round((performance.now() - startedAt) * 10) / 10}`,
            'providerRequestId=none',
            `errorType=${caught instanceof Error ? caught.name : 'unknown'}`,
            `errorCode=${deadline.aborted ? 'PROVIDER_DEADLINE' : 'NETWORK'}`,
            `hasImage=${shape.hasImage}`,
            `imageCount=${shape.imageCount}`,
            `imageBytes=${shape.imageBytes}`,
            `imageMediaType=${shape.imageMediaType}`,
            `toolCount=${shape.toolCount}`,
            `contextBytes=${shape.contextBytes}`,
          ].join(' '),
        );
        throw caught;
      }
    },
  });
  return statelessOpenCodeModel(openCodeGo.responses(modelName));
};

/* Keep image detail explicit while preserving the SDK request shape sent to Responses. */
const openCodeGoModel = createOpenCodeGoModel();

let handledFixtureToolResults = 0;
const fixtureModel = mockModel({
  modelId: 'product-pal-contract-fixture',
  provider: 'vpp-evals',
  respond: ({ lastUserMessage, toolResults, userMessageCount }) => {
    if (userMessageCount === 1 && toolResults.length === 0) handledFixtureToolResults = 0;
    if (toolResults.length > handledFixtureToolResults) {
      handledFixtureToolResults = toolResults.length;
      return 'The requested workspace change is canonically persisted.';
    }
    const prompt = (lastUserMessage ?? '').toLowerCase();
    if (prompt.includes('inspect the current workspace'))
      return { toolCalls: [{ name: 'inspect_workspace', input: { scope: 'active-arena' } }] };
    if (prompt.includes('inspect my selection'))
      return { toolCalls: [{ name: 'inspect_selection', input: {} }] };
    if (prompt.includes('add that requirement to the plan'))
      return {
        toolCalls: [
          {
            name: 'brainstorm_record',
            input: {
              items: [
                {
                  kind: 'requirement',
                  text: 'Volunteers see who has each tool',
                  said: 'We also need volunteers to see who has each tool',
                  criteria: ['Given a lent tool, when the list opens, then it names the borrower'],
                },
              ],
            },
          },
        ],
      };
    const postponed = prompt.match(/move requirement (req-\d+) to later/u)?.[1];
    if (postponed !== undefined)
      return {
        toolCalls: [
          {
            name: 'brainstorm_revise',
            input: {
              changes: [
                { id: postponed, action: 'revise', scope: 'later', said: lastUserMessage ?? '' },
              ],
            },
          },
        ],
      };
    const primaryUser = lastUserMessage?.match(/(?:primary|target) user to (.+)$/iu)?.[1]?.trim();
    if (primaryUser !== undefined)
      return {
        toolCalls: [
          {
            name: 'brainstorm_update',
            input: { changes: { field: 'audience', value: primaryUser } },
          },
        ],
      };
    const productDirection = lastUserMessage?.match(/product direction to (.+)$/iu)?.[1]?.trim();
    if (productDirection !== undefined)
      return {
        toolCalls: [
          {
            name: 'brainstorm_update',
            input: { changes: { field: 'productDirection', value: productDirection } },
          },
        ],
      };
    const systemName = lastUserMessage
      ?.match(
        /(?:system component|component name) (?:name )?to (.+?)(?:\. apply it now\.)?$/iu,
      )?.[1]
      ?.trim();
    if (systemName !== undefined)
      return {
        toolCalls: [
          {
            name: 'system_patch',
            input: { targetId: 'component-001', changes: { name: systemName } },
          },
        ],
      };
    if (prompt.includes('connect the system components'))
      return {
        toolCalls: [
          {
            name: 'system_connect',
            input: {
              sourceId: 'component-001',
              targetId: 'component-002',
              relationship: 'request',
            },
          },
        ],
      };
    if (prompt.includes('remove system component'))
      return { toolCalls: [{ name: 'system_remove', input: { targetId: 'component-002' } }] };
    if (prompt.includes('apply the pending system proposal'))
      return { toolCalls: [{ name: 'system_apply', input: {} }] };
    if (prompt.includes('move the design frame'))
      return {
        toolCalls: [
          { name: 'design_patch', input: { targetId: 'frame-001', changes: { x: 64, y: 48 } } },
        ],
      };
    if (prompt.includes('create a design frame'))
      return {
        toolCalls: [
          {
            name: 'design_create',
            input: {
              kind: 'frame',
              name: 'Details',
              frame: { x: 24, y: 24, width: 320, height: 240 },
            },
          },
        ],
      };
    if (prompt.includes('remove design node'))
      return { toolCalls: [{ name: 'design_remove', input: { targetId: 'node-002' } }] };
    if (prompt.includes('replace prototype source'))
      return {
        toolCalls: [
          {
            name: 'prototype_patch',
            input: {
              files: [
                {
                  path: 'src/App.tsx',
                  patch: 'export default function App(){return <main>Ready</main>}',
                },
              ],
            },
          },
        ],
      };
    if (prompt.includes('inspect prototype diagnostics'))
      return { toolCalls: [{ name: 'prototype_inspect', input: { focus: 'diagnostics' } }] };
    if (prompt.includes('start the prototype'))
      return { toolCalls: [{ name: 'prototype_preview', input: { action: 'start' } }] };
    if (prompt.includes('look at the running app'))
      return {
        toolCalls: [{ name: 'prototype_browser', input: { action: 'observe', viewport: 360 } }],
      };
    if (prompt.includes('run prototype tests'))
      return { toolCalls: [{ name: 'prototype_run', input: { action: 'run-tests' } }] };
    if (prompt.includes('clean source'))
      return { toolCalls: [{ name: 'export_configure', input: { profile: 'clean-source' } }] };
    if (prompt.trim() === 'next.' || prompt.includes('go to design')) {
      const target = prompt.includes('system')
        ? 'System'
        : prompt.includes('design')
          ? 'Design'
          : prompt.includes('prototype')
            ? 'Prototype'
            : 'Export';
      return { toolCalls: [{ name: 'navigate_arena', input: { target } }] };
    }
    return `Product Pal turn ${userMessageCount} considered the request without changing the workspace: ${lastUserMessage}`;
  },
});

export default defineAgent({
  model:
    process.env.VERCEL !== '1' && process.env.VPP_EVE_MOCK_MODEL === '1'
      ? fixtureModel
      : defineDynamic({
          fallback: openCodeGoModel,
          events: {
            'step.started': (_event, ctx) => createOpenCodeGoModel(ctx.session.id),
          },
        }),
  modelContextWindowTokens: 200_000,
  // The sum over every step, tokens served from cache included. Measured on a small two-entity
  // project: 2M was used up after 37 steps, before the first change request was done, though no
  // step was over 96k and about 97% came from cache.
  limits: { maxInputTokensPerSession: 8_000_000, maxOutputTokensPerSession: 250_000 },
});
