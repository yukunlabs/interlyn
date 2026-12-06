/** HTTP front for tests/support/mock-llm.ts (127.0.0.1, random port), recording every request. */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { mockLlmRoute, type MockLlmOptions, type RecordedRequest } from '../support/mock-llm';

export interface ServerOptions extends MockLlmOptions {
  /** Delay between SSE events, to observe streaming and cancellation. */
  eventDelayMs?: number;
}

export async function startMockLlmServer() {
  const requests: RecordedRequest[] = [];
  /** Requests whose connection the client closed before the response finished. */
  let aborted = 0;
  let options: ServerOptions = {};

  const server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => (body += chunk));
    req.on('end', () => {
      // CORS, as the real APIs allow browser calls; the extension also holds host permission.
      const cors = {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
        'access-control-allow-methods': 'GET, POST, OPTIONS',
      };
      if (req.method === 'OPTIONS') {
        res.writeHead(204, cors).end();
        return;
      }
      const path = new URL(req.url ?? '/', 'http://x').pathname;
      const routed = mockLlmRoute(req.method ?? 'GET', path, body, options);
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(req.headers)) {
        if (typeof value === 'string') headers[key] = value;
      }
      requests.push({ provider: routed.provider, path, headers, body: routed.body });
      res.writeHead(routed.response.status, { ...routed.response.headers, ...cors });

      const delay = options.eventDelayMs ?? 0;
      const streaming = routed.response.headers['content-type']?.includes('event-stream') === true;
      if (delay === 0 || routed.response.status !== 200 || !streaming) {
        res.end(routed.response.body);
        return;
      }
      const events = routed.response.body.split(/(?<=\n\n)/);
      let finished = false;
      res.on('close', () => {
        if (!finished) aborted += 1;
      });
      const writeNext = () => {
        if (res.destroyed) return;
        const event = events.shift();
        if (event === undefined) {
          finished = true;
          res.end();
          return;
        }
        res.write(event);
        setTimeout(writeNext, delay);
      };
      writeNext();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin,
    requests,
    setOptions(next: ServerOptions) {
      options = next;
    },
    get aborted() {
      return aborted;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
