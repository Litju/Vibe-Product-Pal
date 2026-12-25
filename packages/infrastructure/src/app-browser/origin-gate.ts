import { createServer, request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { pipeline } from 'node:stream';

/**
 * A proxy on this computer that leads to one origin only. A browser that must use it, also
 * for loopback addresses, cannot reach this product's own server, other local services or the
 * internet, whatever the page tries: requests, sockets and workers alike.
 */
export const openOriginGate = async (
  origin: string,
): Promise<{ readonly port: number; readonly close: () => void }> => {
  const allowed = new URL(origin);
  const port = allowed.port || (allowed.protocol === 'https:' ? '443' : '80');
  const server = createServer((incoming, outgoing) => {
    let target: URL | null = null;
    try {
      target = new URL(incoming.url ?? '');
    } catch {
      // Not a proxy request, so there is nothing it may reach.
    }
    if (target?.origin !== allowed.origin || allowed.protocol !== 'http:') {
      outgoing.writeHead(403).end();
      return;
    }
    const headers = { ...incoming.headers };
    delete headers['proxy-connection'];
    delete headers['proxy-authorization'];
    const forwarded = httpRequest(
      target,
      { method: incoming.method ?? 'GET', headers },
      (answer) => {
        outgoing.writeHead(answer.statusCode ?? 502, answer.headers);
        // An answer the app breaks off is broken off here too, or the browser would wait for it.
        pipeline(answer, outgoing, () => undefined);
      },
    );
    forwarded.on('error', () => outgoing.destroy());
    incoming.on('error', () => forwarded.destroy());
    outgoing.once('close', () => forwarded.destroy());
    incoming.pipe(forwarded);
  });
  server.on('connect', (incoming, socket, head) => {
    socket.on('error', () => undefined);
    if (incoming.url !== `${allowed.hostname}:${port}`) {
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const upstream = connect(Number(port), allowed.hostname, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      upstream.write(head);
      upstream.pipe(socket).pipe(upstream);
    });
    upstream.on('error', () => socket.destroy());
    socket.once('close', () => upstream.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('No port for the browser.');
  return {
    port: address.port,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
};
