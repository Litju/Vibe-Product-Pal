/**
 * The owner's approval of a live run: a signature over exactly what would run. The key that signs
 * stays with the owner. The repository has only its public half, so nobody who can merely run the
 * commands can approve anything, and any later change makes the approval worthless.
 */
import { execFileSync } from 'node:child_process';
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  sign,
  verify,
} from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { BENCH, REPOSITORY, sha256, stable } from './files.ts';
import { isInside } from './holdout.ts';
import type { Limits } from './record.ts';

export const OWNER_KEY = 'live/owner-key.pem';

/** Everything that decides what a live run does, what it may use and how it is judged. */
export interface Statement {
  readonly schema: 'vppbench.approval.v1';
  readonly run: string;
  readonly plan: string;
  readonly tasks: Readonly<Record<string, string>>;
  readonly evaluator: string;
  readonly runner: string;
  readonly protocol: string;
  /** The one commit of the product that is tried. */
  readonly product: string;
  /** Where the requests go, and to which model. */
  readonly upstream: string;
  readonly model: string;
  readonly total: Limits;
}
export interface Approval {
  readonly statement: Statement;
  readonly signature: string;
}

export const keyPrint = (key: KeyObject): string =>
  sha256(key.export({ type: 'spki', format: 'der' }));

/** Only the committed key counts, so replacing it is a change everybody can see. */
export const ownerKey = (): KeyObject => {
  let text: string;
  try {
    text = execFileSync(
      'git',
      [
        '-C',
        REPOSITORY,
        'show',
        `HEAD:${relative(REPOSITORY, BENCH).replaceAll('\\', '/')}/${OWNER_KEY}`,
      ],
      { encoding: 'utf8', stdio: 'pipe' },
    );
  } catch {
    throw new Error(
      `NO_OWNER_KEY: ${OWNER_KEY} is not committed, so nobody can approve a live run. Nothing was sent.`,
    );
  }
  return createPublicKey(text);
};

/** Makes the owner's key. The private half is encrypted and never enters the repository. */
export const makeOwnerKey = (privateFile: string, passphrase: string): string => {
  const at = resolve(privateFile);
  if (isInside(REPOSITORY, at)) throw new Error('keep the private key outside the repository');
  if (existsSync(at)) throw new Error(`there is a file already: ${at}`);
  if (passphrase.length < 12) throw new Error('the passphrase needs at least 12 characters');
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  writeFileSync(
    at,
    privateKey.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase }),
    { mode: 0o600, flag: 'wx' },
  );
  return publicKey.export({ type: 'spki', format: 'pem' }) as string;
};

export const signStatement = (
  statement: Statement,
  privateFile: string,
  passphrase: string,
): Approval => ({
  statement,
  signature: sign(
    null,
    Buffer.from(stable(statement)),
    createPrivateKey({ key: readFileSync(privateFile, 'utf8'), passphrase }),
  ).toString('base64'),
});

/** Refuses anything but the owner's signature under exactly this statement. Returns whose it was. */
export const checkApproval = (
  approval: Approval,
  now: Statement,
  key: KeyObject = ownerKey(),
): string => {
  const signed = approval.statement;
  if (
    !verify(null, Buffer.from(stable(signed)), key, Buffer.from(approval.signature ?? '', 'base64'))
  )
    throw new Error("NOT_APPROVED: the signature is not the owner's. Nothing was sent.");
  const changed = (Object.keys(now) as (keyof Statement)[]).filter(
    (name) => stable(signed[name]) !== stable(now[name]),
  );
  if (changed.length > 0 || stable(signed) !== stable(now))
    throw new Error(
      `NOT_APPROVED: changed since the owner signed: ${changed.join(', ') || 'the statement'}. Nothing was sent.`,
    );
  return keyPrint(key);
};
