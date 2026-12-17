export const openCodeSessionHeaders = (sessionId?: string): Record<string, string> => {
  if (sessionId !== undefined && sessionId.trim().length === 0)
    throw new Error('An Eve session id is required.');
  return {
    ...(sessionId === undefined ? {} : { 'x-opencode-session': sessionId }),
    'user-agent': 'VibeProductPal/1.0.0',
  };
};
