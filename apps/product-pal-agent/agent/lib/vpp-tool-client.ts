import type { ToolContext } from 'eve/tools';

export type SemanticToolResult =
  | {
      readonly ok: true;
      readonly arena: 'Brainstorm' | 'System' | 'Design' | 'Prototype' | 'Export';
      readonly revision: number;
      readonly changed: readonly { readonly id: string; readonly summary: string }[];
      readonly data?: unknown;
    }
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
      readonly recoverable: boolean;
    };

export const executeSemanticTool = async (
  toolName: string,
  input: unknown,
  ctx: ToolContext,
): Promise<SemanticToolResult> => {
  if (process.env.VPP_EVE_MOCK_TOOLS === '1' && process.env.NODE_ENV !== 'production')
    return {
      ok: true,
      arena: 'Brainstorm',
      revision: 2,
      changed: [{ id: 'fixture-target', summary: `${toolName} persisted` }],
    };
  const deploymentHost = process.env.VERCEL_URL?.trim();
  const endpoint =
    process.env.VPP_TOOL_CALLBACK_USE_DEPLOYMENT_URL === '1' &&
    process.env.VERCEL === '1' &&
    deploymentHost !== undefined &&
    /^[a-z0-9-]+\.vercel\.app$/iu.test(deploymentHost)
      ? `https://${deploymentHost}/api/eve/tools`
      : process.env.VPP_TOOL_CALLBACK_URL;
  const token = process.env.VPP_TOOL_CALLBACK_TOKEN;
  if (!endpoint || !token)
    return {
      ok: false,
      code: 'RUNTIME_UNAVAILABLE',
      message: 'The trusted VPP tool gateway is unavailable.',
      recoverable: true,
    };
  const currentPrincipal = ctx.session.auth.current;
  const principal =
    currentPrincipal?.principalType === 'user'
      ? currentPrincipal
      : process.env.NODE_ENV !== 'production' && currentPrincipal?.principalType === 'local-dev'
        ? { principalType: 'user' as const, principalId: 'gate3-local' }
        : process.env.VPP_DESKTOP_RUNTIME === '1' && currentPrincipal?.principalType === 'runtime'
          ? { principalType: 'runtime' as const, principalId: 'vibeproductpal-desktop' }
          : null;
  // The principal is advisory only. VibeProductPal resolves the authoritative
  // identity server-side from the durable Eve session binding it wrote during an
  // authenticated request, and cross-checks anything sent here against it. When
  // the runtime carries no verified principal the fields are omitted rather than
  // guessed, so the gateway falls back to the binding instead of trusting us.
  const assertedPrincipal =
    principal !== null && principal.principalId.trim().length > 0 ? principal : null;
  const protectionBypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET?.trim();
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        ...(protectionBypass === undefined || protectionBypass.length === 0
          ? {}
          : { 'x-vercel-protection-bypass': protectionBypass }),
      },
      body: JSON.stringify({
        eveSessionId: ctx.session.id,
        callId: ctx.callId,
        toolName,
        ...(assertedPrincipal === null
          ? {}
          : {
              principalType: assertedPrincipal.principalType,
              principalId: assertedPrincipal.principalId,
            }),
        input,
      }),
      redirect: 'error',
      signal: ctx.abortSignal,
    });
    if (!response.ok) {
      const rejected = (await response.json().catch(() => undefined)) as unknown;
      const rejectedRecord =
        rejected !== null && typeof rejected === 'object' && !Array.isArray(rejected)
          ? (rejected as { readonly [key: string]: unknown })
          : null;
      const nestedError =
        rejectedRecord?.error !== null &&
        typeof rejectedRecord?.error === 'object' &&
        !Array.isArray(rejectedRecord.error)
          ? (rejectedRecord.error as { readonly [key: string]: unknown })
          : null;
      const details = nestedError ?? rejectedRecord;
      if (
        details !== null &&
        typeof details.code === 'string' &&
        typeof details.message === 'string'
      )
        return {
          ok: false,
          code: details.code,
          message: details.message,
          recoverable:
            typeof details.recoverable === 'boolean'
              ? details.recoverable
              : typeof rejectedRecord?.recoverable === 'boolean'
                ? rejectedRecord.recoverable
                : response.status >= 500,
        };
      return {
        ok: false,
        code: 'GATEWAY_FAILED',
        message: `The trusted VPP tool gateway rejected the action (${response.status}).`,
        recoverable: response.status >= 500,
      };
    }
    return (await response.json()) as SemanticToolResult;
  } catch {
    return {
      ok: false,
      code: 'GATEWAY_FAILED',
      message: 'The trusted VPP tool gateway could not complete the action.',
      recoverable: true,
    };
  }
};
