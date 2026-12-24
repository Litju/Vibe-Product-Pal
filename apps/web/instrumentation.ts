/**
 * Runs once when a server starts. One that ended without cleaning up may have left containers
 * on this computer, and waiting for the next app to be started could leave them for days.
 */
export const register = async (): Promise<void> => {
  // Next leaves this branch out of code for other runtimes only in this very form.
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    if (process.env.NEXT_PHASE === 'phase-production-build') return;
    try {
      const { serverPlatform } = await import('./src/server/platform');
      const reaped = serverPlatform().executionSandbox?.().reapAbandoned?.();
      // Nobody waits for it. Without Docker there is nothing to find.
      reaped?.catch(() => undefined);
    } catch {
      // A platform that refuses to start says so to the first request.
    }
  }
};
