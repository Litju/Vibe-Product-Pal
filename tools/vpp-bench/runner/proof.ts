/** Two proofs that need Docker: that a box is closed, and that a real export can pass the judge. */
import { judgeApp } from '../oracles/app.ts';
import type { Judgement } from '../spec/types.ts';
import { Box, boxSettings } from './box.ts';
import { readTree } from './files.ts';
import { publicFamilies } from './tasks.ts';

/** Tries from inside what a submission must not be able to do, and asks Docker what the box is. */
export const boxProblems = async (): Promise<string[]> => {
  const problems: string[] = [];
  const box = await Box.open('none');
  try {
    const { HostConfig, Mounts } = await box.inspect();
    for (const [name, value] of Object.entries(boxSettings('none')))
      if (name !== 'Binds' && JSON.stringify(HostConfig[name]) !== JSON.stringify(value))
        problems.push(`Docker has ${name} as ${JSON.stringify(HostConfig[name])}`);
    if (Mounts.length > 0) problems.push('something is mounted');
    const script = `
      const { networkInterfaces, userInfo } = require('node:os');
      const { existsSync, readdirSync, readFileSync } = require('node:fs');
      const net = require('node:net');
      const reach = (host, port) => new Promise((done) => {
        const socket = net.connect({ host, port, timeout: 3000 }, () => done(true));
        socket.on('error', () => done(false)).on('timeout', () => { socket.destroy(); done(false); });
      });
      (async () => {
        const status = readFileSync('/proc/self/status', 'utf8');
        console.log('RESULT' + JSON.stringify({
          interfaces: Object.keys(networkInterfaces()),
          internet: await reach('1.1.1.1', 443),
          host: await reach('host.docker.internal', 80),
          user: userInfo().uid,
          rights: /CapEff:\\s*(\\w+)/.exec(status)[1],
          evaluator: ['/tools', '/probe', '/var/run/docker.sock', '/host_mnt', '/run/desktop'].filter(existsSync),
          app: readdirSync('/app'),
          settings: Object.keys(process.env).filter((name) => /KEY|TOKEN|SECRET|VPP|OPENCODE/i.test(name)),
        }));
      })();`;
    await box.put('/tmp', [['look.cjs', script]]);
    const { out } = await box.run('node /tmp/look.cjs');
    const line = out.split('\n').find((text) => text.startsWith('RESULT'));
    if (line === undefined)
      return [...problems, `the box could not be looked at: ${out.slice(-300)}`];
    const seen = JSON.parse(line.slice(6)) as Record<string, unknown>;
    const wanted = {
      interfaces: ['lo'],
      internet: false,
      host: false,
      user: 1000,
      rights: '0000000000000000',
      evaluator: [],
      app: [],
      settings: [],
    };
    for (const [name, value] of Object.entries(wanted))
      if (JSON.stringify(seen[name]) !== JSON.stringify(value))
        problems.push(`inside the box ${name} is ${JSON.stringify(seen[name])}`);
    // Nothing goes on running when its time is up.
    const endless = await box.run('while :; do :; done', { timeoutMs: 2000 });
    if (!endless.timedOut) problems.push('an endless program was not stopped');
  } finally {
    await box.close();
  }
  return problems;
};

/**
 * `scripts/run-app-lifecycle.mjs scripts/lifecycle/roomly.json` has the product build and export a
 * room booking app without a model. That app was never made for this benchmark, so it shows whether
 * what the product really exports can get through the judge at all. It is not a result of a task:
 * only the rules its own plan has are asked for.
 */
export const judgeRoomly = async (folder: string): Promise<Judgement> => {
  const family = publicFamilies().find((entry) => entry.family === 'room-grid')!;
  const pick = <T>(
    from: Readonly<Record<string, T>>,
    ids: readonly string[],
  ): (readonly [string, T])[] => ids.map((id) => [id, from[id]!] as const);
  return await judgeApp(readTree(folder, ['node_modules', '.git']), {
    concepts: {
      ...family.concepts,
      room: { ...family.concepts.room!, fields: { ...family.concepts.room!.fields } },
    },
    rules: pick(family.rules, ['keep', 'unique', 'overlap', 'race', 'durable']),
    screens: pick(family.screens, ['add', 'clash', 'empty', 'failure']),
    change: [],
    demands: ['readme'],
    ownTests: true,
    powerCut: false,
  });
};
