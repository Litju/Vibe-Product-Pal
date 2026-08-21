import { NextResponse, type NextRequest } from 'next/server';
import type { Arena, JsonValue } from '@vibeproductpal/domain';
import type { CanonicalProjectRecord, SemanticCommandContext } from '@vibeproductpal/application';
import { openWebProject, workspaceFor } from './services';

export type JsonRecord = Readonly<Record<string, unknown>>;

export const isRecord = (value: unknown): value is JsonRecord =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export const isJsonValue = (value: unknown): value is JsonValue => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  return isRecord(value) && Object.values(value).every(isJsonValue);
};

export const isArena = (value: unknown): value is Arena =>
  value === 'Brainstorm' ||
  value === 'System' ||
  value === 'Design' ||
  value === 'Product' ||
  value === 'Export';

export const validProjectId = (projectId: string): boolean =>
  /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(projectId);

export const requireProjectId = (projectId: string): NextResponse | null =>
  validProjectId(projectId)
    ? null
    : NextResponse.json(
        {
          success: false,
          error: { code: 'INVALID_PROJECT_ID', message: 'The project id is invalid.' },
        },
        { status: 400 },
      );

export const jsonBody = async (request: NextRequest): Promise<JsonRecord | null> => {
  try {
    const value: unknown = await request.json();
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
};

export const requiredString = (body: JsonRecord, key: string): string | null =>
  typeof body[key] === 'string' && body[key].trim().length > 0 ? body[key].trim() : null;

export const optionalString = (body: JsonRecord, key: string): string | undefined =>
  typeof body[key] === 'string' ? body[key] : undefined;

export const requiredNumber = (body: JsonRecord, key: string): number | null =>
  typeof body[key] === 'number' && Number.isSafeInteger(body[key]) && body[key] >= 0
    ? body[key]
    : null;

export type StrictNumberField =
  | { readonly kind: 'missing' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'valid'; readonly value: number };

export const strictNumberField = (body: JsonRecord, key: string): StrictNumberField => {
  if (!(key in body)) return { kind: 'missing' };
  const value = requiredNumber(body, key);
  return value === null ? { kind: 'invalid' } : { kind: 'valid', value };
};

export const invalidExpectedWorkingRevision = (body: JsonRecord): NextResponse | null => {
  const field = strictNumberField(body, 'expectedWorkingRevision');
  return field.kind === 'invalid'
    ? NextResponse.json(
        {
          success: false,
          error: {
            code: 'INVALID_EXPECTED_WORKING_REVISION',
            message: 'expectedWorkingRevision must be a non-negative safe integer.',
          },
        },
        { status: 400 },
      )
    : null;
};

export const commandContextFor = (
  record: CanonicalProjectRecord,
  arena: Arena,
  body: JsonRecord,
  fallbackCommandId: string,
): SemanticCommandContext => {
  const requestedRevision = requiredNumber(body, 'expectedWorkingRevision');
  const commandId = optionalString(body, 'commandId') ?? fallbackCommandId;
  const sourceUserInstructionId = optionalString(body, 'sourceUserInstructionId') ?? commandId;
  return {
    projectId: record.project.projectId,
    commandId,
    idempotencyKey: optionalString(body, 'idempotencyKey') ?? commandId,
    expectedWorkingRevision: requestedRevision ?? record.project.arenas[arena].workingRevision,
    ...(typeof body.workspaceFingerprint === 'string'
      ? { workspaceFingerprint: body.workspaceFingerprint }
      : {}),
    authority: { classification: 'user-directed', sourceUserInstructionId },
  };
};

export const badRequest = (message: string): NextResponse =>
  NextResponse.json(
    { success: false, error: { code: 'INVALID_REQUEST', message } },
    { status: 400 },
  );

export const serviceFailure = (message: string, status = 500): NextResponse =>
  NextResponse.json({ success: false, error: { code: 'SERVICE_FAILURE', message } }, { status });

export const mutationResponse = (result: unknown): NextResponse => {
  if (
    isRecord(result) &&
    result.success === false &&
    isRecord(result.error) &&
    typeof result.error.code === 'string'
  ) {
    const code = result.error.code;
    const status =
      code.includes('STALE') || code.includes('FINGERPRINT') || code === 'CONFLICT'
        ? 409
        : code === 'PERSISTENCE_FAILED' || code === 'REPOSITORY_FAILURE'
          ? 503
          : 422;
    return NextResponse.json(result, { status });
  }
  return NextResponse.json(result, { status: 200 });
};

export const workspaceResponse = async (projectId: string, arena: Arena): Promise<NextResponse> => {
  try {
    return NextResponse.json({ success: true, ...(await workspaceFor(projectId, arena)) });
  } catch (error) {
    return serviceFailure(
      error instanceof Error ? error.message : 'The workspace could not be read.',
    );
  }
};

export const projectResponse = async (projectId: string): Promise<NextResponse> => {
  try {
    const record = await openWebProject(projectId);
    return NextResponse.json({
      success: true,
      project: record.project,
      canonicalRevision: record.project.revision,
    });
  } catch (error) {
    return serviceFailure(
      error instanceof Error ? error.message : 'The project could not be opened.',
    );
  }
};
