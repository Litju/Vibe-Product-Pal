export interface ExecutableVersion {
  readonly fixedFileVersion: string;
  readonly fileVersion: string | undefined;
  readonly productVersion: string | undefined;
}
export function windowsFileVersion(version: string): string;
export function readExecutableVersion(executable: string): Promise<ExecutableVersion>;
export function verifyPackagedVersion(
  executable: string,
  version: string,
): Promise<ExecutableVersion>;
