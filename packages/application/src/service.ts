import {
  acceptArenaSnapshot,
  advanceArena,
  canonicalize,
  createProject,
  editArenaWorking,
  reopenArena,
  type AcceptedSnapshot,
  type DomainError,
  type ProductProject,
} from '@vibeproductpal/domain';
import {
  parseProductProjectCommand,
  type ApplicationError,
  type ApplicationResult,
  type ProductProjectCommand,
} from '@vibeproductpal/contracts';
import type { ActiveProjectPorts } from './ports';

const error = (
  code: ApplicationError['code'],
  message: string,
  details?: Readonly<Record<string, string | number>>,
): ApplicationResult => ({
  ok: false,
  error: { code, message, ...(details === undefined ? {} : { details }) },
});

const domainError = (value: DomainError): ApplicationResult =>
  error(value.code, value.message, value.details);

const success = (
  kind: 'project-created' | 'project-updated',
  project: ProductProject,
  replayed: boolean,
  snapshot?: AcceptedSnapshot,
): ApplicationResult => ({
  ok: true,
  data: { kind, project, replayed, ...(snapshot === undefined ? {} : { snapshot }) },
});

const replay = (result: ApplicationResult): ApplicationResult =>
  result.ok ? { ...result, data: { ...result.data, replayed: true } } : result;

export class ActiveProjectApplicationService {
  public constructor(private readonly ports: ActiveProjectPorts) {}

  public execute(input: unknown): ApplicationResult {
    const parsed = parseProductProjectCommand(input);
    if (!parsed.ok) return error(parsed.error.code, parsed.error.message);
    const command = parsed.command;
    const fingerprint = canonicalize(command);
    const prior = this.ports.idempotency.get(command.idempotencyKey);
    if (prior !== undefined) {
      return prior.fingerprint === fingerprint
        ? replay(prior.result)
        : error(
            'IDEMPOTENCY_CONFLICT',
            'The idempotency key was already used with a different command.',
          );
    }
    const result = this.dispatch(command);
    this.ports.idempotency.put(command.idempotencyKey, { fingerprint, result });
    return result;
  }

  private dispatch(command: ProductProjectCommand): ApplicationResult {
    if (command.type === 'create-project') {
      const active = this.ports.projects.getActive();
      if (active !== undefined)
        return error('ACTIVE_PROJECT_CONFLICT', 'An active project already exists.', {
          activeProjectId: active.projectId,
        });
      const projectId = command.projectId ?? this.ports.ids.next('project');
      const project = createProject(projectId, this.ports.clock.now());
      this.ports.projects.putActive(project);
      return success('project-created', project, false);
    }
    const project = this.ports.projects.getActive();
    if (project === undefined) return error('NO_ACTIVE_PROJECT', 'No active project exists.');
    if (command.type === 'edit-arena-working') {
      const result = editArenaWorking(
        project,
        command.projectId,
        command.arena,
        command.payload,
        command.expectedWorkingRevision,
        'user-manual',
        this.ports.clock.now(),
      );
      if (!result.ok) return domainError(result.error);
      if (result.value.changed) this.ports.projects.putActive(result.value.project);
      return success('project-updated', result.value.project, false);
    }
    if (command.type === 'accept-arena-snapshot') {
      const result = acceptArenaSnapshot(
        project,
        command.projectId,
        command.arena,
        command.expectedWorkingRevision,
        this.ports.ids.next('snapshot'),
        this.ports.clock.now(),
      );
      if (!result.ok) return domainError(result.error);
      if (result.value.changed) this.ports.projects.putActive(result.value.project);
      return success('project-updated', result.value.project, false, result.value.snapshot);
    }
    const result =
      command.type === 'reopen-arena'
        ? reopenArena(project, command.projectId, command.from, command.to, this.ports.clock.now())
        : advanceArena(
            project,
            command.projectId,
            command.from,
            command.to,
            command.predecessorSnapshotId,
            this.ports.clock.now(),
          );
    if (!result.ok) return domainError(result.error);
    if (result.value.changed) this.ports.projects.putActive(result.value.project);
    return success('project-updated', result.value.project, false);
  }
}
