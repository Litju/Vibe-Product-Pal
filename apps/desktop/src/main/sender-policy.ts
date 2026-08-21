export interface SenderFrameLike {
  readonly url: string;
  readonly parent?: SenderFrameLike | null;
}

export interface SenderEventLike {
  readonly senderFrame: SenderFrameLike | null;
}

export const isAuthorizedSender = (event: SenderEventLike, activeOrigin: string): boolean => {
  const frame = event.senderFrame;
  if (!frame || frame.parent) return false;
  try {
    const senderUrl = new URL(frame.url);
    const expectedUrl = new URL(activeOrigin);
    if (!senderUrl.origin || senderUrl.origin !== expectedUrl.origin) return false;
    if (senderUrl.protocol !== expectedUrl.protocol || senderUrl.host !== expectedUrl.host)
      return false;
    return senderUrl.username === '' && senderUrl.password === '';
  } catch {
    return false;
  }
};
