import {
  canonicalJsonStringify,
  cloneArtifactJsonValue,
  deepFreezeArtifactValue,
} from './artifacts';
import type { JsonValue } from './model';

export interface ArtifactFieldPreservation {
  readonly sourcePath: string;
  readonly targetPath: string;
  readonly preserved: boolean;
}

export interface ArtifactMigrationRecord {
  readonly artifactType: string;
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly sourceIdentity: Readonly<{
    readonly artifactType: string;
    readonly schemaVersion: number;
  }>;
  readonly preservedFields: readonly string[];
  readonly fieldPreservations: readonly ArtifactFieldPreservation[];
}

export interface ArtifactMigrationFailure {
  readonly code: 'MIGRATION_FAILED' | 'UNSUPPORTED_SCHEMA_VERSION';
  readonly artifactType: string;
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly reason: string;
}

export type ArtifactMigrationStepResult<TPayload extends JsonValue> =
  | TPayload
  | { readonly ok: true; readonly value: TPayload }
  | { readonly ok: false; readonly reason: string };

export interface ArtifactMigration<
  TFrom extends JsonValue = JsonValue,
  TTo extends JsonValue = JsonValue,
> {
  readonly artifactType: string;
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly preservedFields?: readonly string[];
  readonly fieldMap?: Readonly<Record<string, string>>;
  readonly migrate: (source: TFrom) => ArtifactMigrationStepResult<TTo>;
}

export type ArtifactMigrationResult<TPayload extends JsonValue> =
  | {
      readonly ok: true;
      readonly value: TPayload;
      readonly record: ArtifactMigrationRecord;
    }
  | { readonly ok: false; readonly error: ArtifactMigrationFailure };

export type ArtifactMigrationPreview<TPayload extends JsonValue> =
  ArtifactMigrationResult<TPayload> & {
    readonly mode?: 'preview';
  };

export type ArtifactMigrationApply<TPayload extends JsonValue> =
  ArtifactMigrationResult<TPayload> & {
    readonly mode?: 'apply';
  };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const failed = <T extends JsonValue>(
  artifactType: string,
  fromVersion: number,
  toVersion: number,
  reason: string,
  code: ArtifactMigrationFailure['code'] = 'MIGRATION_FAILED',
): ArtifactMigrationResult<T> => ({
  ok: false,
  error: { code, artifactType, fromVersion, toVersion, reason },
});

const pathParts = (path: string): readonly string[] =>
  path === '' ? [] : path.split('.').filter((part) => part.length > 0);

const atPath = (value: JsonValue, path: string): JsonValue | undefined => {
  let current: unknown = value;
  for (const part of pathParts(path)) {
    if (Array.isArray(current)) {
      const index = Number(part);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) return undefined;
      current = current[index];
    } else if (isRecord(current) && Object.prototype.hasOwnProperty.call(current, part)) {
      current = current[part];
    } else {
      return undefined;
    }
  }
  return current as JsonValue | undefined;
};

const sameJson = (left: JsonValue | undefined, right: JsonValue | undefined): boolean => {
  if (left === undefined || right === undefined) return left === right;
  const leftCanonical = canonicalJsonStringify(left);
  const rightCanonical = canonicalJsonStringify(right);
  return leftCanonical.ok && rightCanonical.ok && leftCanonical.value === rightCanonical.value;
};

const normalizeStep = <T extends JsonValue>(
  result: ArtifactMigrationStepResult<T>,
): { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string } => {
  if (isRecord(result) && result.ok === false) {
    return {
      ok: false,
      reason: typeof result.reason === 'string' ? result.reason : 'Migration returned a failure.',
    };
  }
  if (isRecord(result) && result.ok === true && 'value' in result) {
    return { ok: true, value: result.value as T };
  }
  return { ok: true, value: result as T };
};

export class ArtifactSchemaRegistry {
  private readonly migrations = new Map<string, Map<number, ArtifactMigration>>();

  public register = <TFrom extends JsonValue, TTo extends JsonValue>(
    migration: ArtifactMigration<TFrom, TTo>,
  ): void => {
    if (
      migration.artifactType.trim().length === 0 ||
      !Number.isSafeInteger(migration.fromVersion) ||
      !Number.isSafeInteger(migration.toVersion) ||
      migration.fromVersion < 1 ||
      migration.toVersion <= migration.fromVersion ||
      typeof migration.migrate !== 'function'
    ) {
      throw new TypeError(
        'Artifact migrations require a stable type, increasing versions, and a function.',
      );
    }
    const bySource =
      this.migrations.get(migration.artifactType) ?? new Map<number, ArtifactMigration>();
    if (bySource.has(migration.fromVersion)) {
      throw new Error(
        `Migration already registered for ${migration.artifactType} v${migration.fromVersion}.`,
      );
    }
    bySource.set(migration.fromVersion, Object.freeze({ ...migration }) as ArtifactMigration);
    this.migrations.set(migration.artifactType, bySource);
  };

  public getSupportedVersions = (artifactType: string): readonly number[] => {
    const bySource = this.migrations.get(artifactType);
    if (bySource === undefined) return [];
    const versions = new Set<number>();
    for (const migration of bySource.values()) {
      versions.add(migration.fromVersion);
      versions.add(migration.toVersion);
    }
    return [...versions].sort((left, right) => left - right);
  };

  public preview = <TPayload extends JsonValue>(
    artifactType: string,
    fromVersion: number,
    toVersion: number,
    source: TPayload,
  ): ArtifactMigrationPreview<TPayload> => this.run(artifactType, fromVersion, toVersion, source);

  public apply = <TPayload extends JsonValue>(
    artifactType: string,
    fromVersion: number,
    toVersion: number,
    source: TPayload,
  ): ArtifactMigrationApply<TPayload> => this.run(artifactType, fromVersion, toVersion, source);

  private run = <TPayload extends JsonValue>(
    artifactType: string,
    fromVersion: number,
    toVersion: number,
    source: TPayload,
  ): ArtifactMigrationResult<TPayload> => {
    if (fromVersion >= toVersion) {
      return fromVersion === toVersion
        ? {
            ok: true,
            value: cloneArtifactJsonValue(source),
            record: {
              artifactType,
              fromVersion,
              toVersion,
              sourceIdentity: { artifactType, schemaVersion: fromVersion },
              preservedFields: [],
              fieldPreservations: [],
            },
          }
        : failed(
            artifactType,
            fromVersion,
            toVersion,
            'Forward-unknown schema versions cannot be migrated.',
            'UNSUPPORTED_SCHEMA_VERSION',
          );
    }
    if (
      !Number.isSafeInteger(fromVersion) ||
      !Number.isSafeInteger(toVersion) ||
      fromVersion < 1 ||
      toVersion < 1
    ) {
      return failed(
        artifactType,
        fromVersion,
        toVersion,
        'Schema versions must be positive safe integers.',
      );
    }
    const sourceCheck = canonicalJsonStringify(source);
    if (!sourceCheck.ok) {
      return failed(
        artifactType,
        fromVersion,
        toVersion,
        `Migration source is not canonical JSON: ${sourceCheck.error.code}.`,
      );
    }
    let current: JsonValue = cloneArtifactJsonValue(source);
    const allPreservations: ArtifactFieldPreservation[] = [];
    const preservedFields: string[] = [];
    let version = fromVersion;
    while (version < toVersion) {
      const migration = this.migrations.get(artifactType)?.get(version);
      if (migration === undefined || migration.toVersion > toVersion) {
        return failed(
          artifactType,
          fromVersion,
          toVersion,
          `No migration is registered from schema version ${version}.`,
        );
      }
      const sourceBefore = deepFreezeArtifactValue(cloneArtifactJsonValue(current));
      let step: ArtifactMigrationStepResult<JsonValue>;
      try {
        step = migration.migrate(sourceBefore);
      } catch (error) {
        const reason =
          error instanceof Error ? error.message : 'Migration threw a non-error value.';
        return failed(artifactType, fromVersion, toVersion, reason);
      }
      const normalized = normalizeStep(step);
      if (!normalized.ok) return failed(artifactType, fromVersion, toVersion, normalized.reason);
      const next = canonicalJsonStringify(normalized.value);
      if (!next.ok)
        return failed(
          artifactType,
          fromVersion,
          toVersion,
          `Migration output is not canonical JSON: ${next.error.code}.`,
        );
      const fields = migration.preservedFields ?? Object.keys(migration.fieldMap ?? {});
      const fieldMap = migration.fieldMap ?? {};
      for (const sourcePath of fields) {
        const targetPath = fieldMap[sourcePath] ?? sourcePath;
        const preserved = sameJson(
          atPath(sourceBefore, sourcePath),
          atPath(normalized.value, targetPath),
        );
        allPreservations.push({ sourcePath, targetPath, preserved });
        preservedFields.push(sourcePath);
        if (!preserved) {
          return failed(
            artifactType,
            fromVersion,
            toVersion,
            `Migration did not preserve mapped field ${sourcePath}.`,
          );
        }
      }
      current = cloneArtifactJsonValue(normalized.value);
      version = migration.toVersion;
    }
    const record: ArtifactMigrationRecord = {
      artifactType,
      fromVersion,
      toVersion,
      sourceIdentity: { artifactType, schemaVersion: fromVersion },
      preservedFields,
      fieldPreservations: allPreservations,
    };
    const output = {
      ok: true as const,
      value: deepFreezeArtifactValue(cloneArtifactJsonValue(current)),
      record,
    };
    return output as unknown as ArtifactMigrationResult<TPayload>;
  };
}

export const previewArtifactMigration = <TPayload extends JsonValue>(
  registry: ArtifactSchemaRegistry,
  artifactType: string,
  fromVersion: number,
  toVersion: number,
  source: TPayload,
): ArtifactMigrationPreview<TPayload> =>
  registry.preview(artifactType, fromVersion, toVersion, source);

export const applyArtifactMigration = <TPayload extends JsonValue>(
  registry: ArtifactSchemaRegistry,
  artifactType: string,
  fromVersion: number,
  toVersion: number,
  source: TPayload,
): ArtifactMigrationApply<TPayload> => registry.apply(artifactType, fromVersion, toVersion, source);

export const formatMigrationFailure = (failure: ArtifactMigrationFailure): string =>
  `${failure.code}:${failure.artifactType}:${failure.fromVersion}->${failure.toVersion}:${failure.reason}`;
