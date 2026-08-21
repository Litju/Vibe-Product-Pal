import type { AcceptedSnapshot, DomainError, ProductProject } from '@vibeproductpal/domain';

export type ApplicationErrorCode =
  | 'MALFORMED_COMMAND'
  | 'UNKNOWN_COMMAND'
  | 'NO_ACTIVE_PROJECT'
  | 'ACTIVE_PROJECT_CONFLICT'
  | 'IDEMPOTENCY_CONFLICT'
  | DomainError['code'];

export interface ApplicationError {
  readonly code: ApplicationErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number>>;
}

export interface CommandData {
  readonly kind: 'project-created' | 'project-updated';
  readonly project: ProductProject;
  readonly replayed: boolean;
  readonly snapshot?: AcceptedSnapshot;
}

export type ApplicationResult =
  | { readonly ok: true; readonly data: CommandData }
  | { readonly ok: false; readonly error: ApplicationError };
