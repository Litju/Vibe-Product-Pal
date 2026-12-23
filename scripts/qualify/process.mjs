import { connect } from 'node:net';

/** Small helpers for the evaluator's side. Nothing here starts a process. */
export const redact = (text, secrets) =>
  secrets.filter(Boolean).reduce((out, secret) => out.split(secret).join('***'), String(text));

export const portOpen = (port) =>
  new Promise((resolve) => {
    const socket = connect({ port, host: '127.0.0.1' });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
    socket.setTimeout(1000, () => {
      socket.destroy();
      resolve(false);
    });
  });

export const sleep = (ms) => new Promise((settle) => setTimeout(settle, ms));
