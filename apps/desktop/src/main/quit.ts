/** Longer than a few containers need to end. A computer that is shutting down does not wait. */
const APPS_LIMIT_MS = 15_000;

const within = async (work: Promise<unknown>, ms: number): Promise<void> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    work.catch(() => undefined),
    new Promise((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
  ]);
  clearTimeout(timer);
};

/** Asks the application server to stop every app and sandbox it started on this computer. */
export const askServerToClose =
  (origin: string, hostToken: string, ask: typeof fetch = fetch) =>
  async (): Promise<void> => {
    await ask(`${origin}/api/host/close`, {
      method: 'POST',
      headers: { 'x-vpp-desktop-host-token': hostToken },
      signal: AbortSignal.timeout(APPS_LIMIT_MS),
    });
  };

/**
 * Ends what this program started, in a limited time. The apps go first, because only the
 * running server knows them. What is left after the limit ends by itself later.
 */
export const endEverything = async (
  stopApps: (() => Promise<void>) | null,
  shutdowns: readonly (() => Promise<void>)[],
  limitMs = APPS_LIMIT_MS,
): Promise<void> => {
  if (stopApps !== null) await within(stopApps(), limitMs);
  await within(Promise.allSettled(shutdowns.map((shutdown) => shutdown())), 6_000);
};
