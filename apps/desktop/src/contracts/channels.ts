/**
 * The desktop host's IPC channels.
 *
 * Host facts, window lifecycle and genuinely native affordances only. There is
 * no project channel: project state, application commands and Product Pal all
 * resolve through the canonical application server the window is served from.
 */
export const IPC_CHANNELS = Object.freeze({
  getRuntimeInfo: 'vpp:app:get-runtime-info:v1',
  getSecurityPosture: 'vpp:app:get-security-posture:v1',
  requestClose: 'vpp:app:request-close:v1',
  chooseExportDirectory: 'vpp:host:choose-export-directory:v1',
  revealInFileManager: 'vpp:host:reveal-in-file-manager:v1',
  notify: 'vpp:host:notify:v1',
} as const);

export const IPC_CHANNEL_LIST = Object.freeze(Object.values(IPC_CHANNELS));
