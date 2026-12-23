import { parseProductPrototypeArtifact } from '@vibeproductpal/contracts';
import { sha256Text, type JsonValue } from '@vibeproductpal/domain';

/**
 * What the agent sees of a generated repository.
 *
 * A full-stack Product is hundreds of kilobytes. The agent needs to know what
 * exists, what it implements and what is missing; it reads the few files it is
 * about to change with `prototype_inspect`.
 */
export const productProjectionForAgent = (payload: JsonValue | null): JsonValue | null => {
  const parsed = parseProductPrototypeArtifact(payload);
  if (!parsed.ok || parsed.value.implementation === undefined) return payload;
  const { source, implementation, screens, projectId, upstreamDesignSnapshotId } = parsed.value;
  return {
    projectId,
    upstreamDesignSnapshotId,
    screens: screens.map(({ id, route, title }) => ({ id, route, title })),
    source: {
      revision: source?.revision ?? 0,
      entrypoint: source?.entrypoint ?? '',
      scripts: source?.scripts ?? {},
      files: (source?.files ?? []).map(({ path, content, origin }) => ({
        path,
        origin,
        bytes: new TextEncoder().encode(content).length,
        sha256: sha256Text(content),
      })),
    },
    implementation: {
      profile: implementation.profile,
      specFingerprint: implementation.specFingerprint,
      upstream: implementation.upstream,
      requirements: implementation.requirements,
      endpoints: implementation.endpoints,
      predicates: implementation.predicates.map(({ id, statement }) => ({ id, statement })),
      gaps: implementation.gaps,
    },
  } as unknown as JsonValue;
};
