/** Small helpers for the evaluator's side. Nothing here starts a process. */
export const redact = (text, secrets) =>
  secrets.filter(Boolean).reduce((out, secret) => out.split(secret).join('***'), String(text));

export const sleep = (ms) => new Promise((settle) => setTimeout(settle, ms));
