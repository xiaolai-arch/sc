import { createServer as occupyPort } from 'node:net';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_CONTENT_SECURITY_POLICY,
  startWebServer,
  type WebServer
} from '../../src/main/web-server';

const TOKEN = 'a'.repeat(64);
const EVENT_CHANNEL = 'study-coach:butler:stream-event';

type Frame = { channel: string; payload: unknown };

function resolveChannel(channel: string) {
  if (channel === 'echo') {
    return async (_event: unknown, ...args: unknown[]) => ({ echoed: args[0] ?? null });
  }
  if (channel === 'boom') {
    return async () => {
      throw new Error('sk-abcdefghijklmnop exploded');
    };
  }
  if (channel === 'stream') {
    return async (event: { sender: { send(channel: string, payload: unknown): void } }) => {
      event.sender.send(EVENT_CHANNEL, { requestId: 'r1', event: { type: 'done', text: '答' } });
      return { text: '答' };
    };
  }
  return null;
}

async function start(overrides: Partial<Parameters<typeof startWebServer>[0]> = {}) {
  const base = await mkdtemp(join(tmpdir(), 'asaki-web-'));
  const root = join(base, 'site');
  await mkdir(join(root, 'assets'), { recursive: true });
  await writeFile(
    join(root, 'index.html'),
    '<html><head><title>ASAKI</title></head><body><div id="root"></div></body></html>',
    'utf8'
  );
  await writeFile(join(root, 'assets', 'app.js'), 'console.log(1)', 'utf8');
  await writeFile(join(base, 'secret.txt'), 'outside the web root', 'utf8');
  const server = await startWebServer({
    resolve: resolveChannel,
    port: 0,
    token: TOKEN,
    root,
    ...overrides
  });
  return {
    server,
    root,
    cleanup: async () => {
      await server.close();
      await rm(base, { recursive: true, force: true });
    }
  };
}

/** One page: an event stream plus the request helper that must name it. */
function page(server: WebServer) {
  const id = randomUUID();
  const controller = new AbortController();
  const frames: Frame[] = [];
  let received = '';
  const open = async (): Promise<number> => {
    const response = await fetch(
      `${server.origin}/api/events?id=${id}&token=${TOKEN}`,
      { signal: controller.signal }
    );
    if (response.body) {
      void (async () => {
        const reader = response.body!.getReader();
        const decoder = new TextDecoder();
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            received += decoder.decode(value);
            // Whole frames only; a partial tail waits for the next chunk.
            let cut = received.indexOf('\n\n');
            while (cut !== -1) {
              const frame = received.slice(0, cut);
              received = received.slice(cut + 2);
              if (frame.startsWith('data: ')) {
                frames.push(JSON.parse(frame.slice(6)) as Frame);
              }
              cut = received.indexOf('\n\n');
            }
          }
        } catch {
          // Aborted by `close()`.
        }
      })();
    }
    return response.status;
  };
  const invoke = (channel: string, args: unknown[] = [], headers: Record<string, string> = {}) =>
    fetch(`${server.origin}/api/invoke`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-ASAKI-Token': TOKEN,
        Origin: server.origin,
        ...headers
      },
      body: JSON.stringify({ channel, args, clientId: id })
    });
  const close = () => controller.abort();
  const sent = (channel: string) => frames.filter((frame) => frame.channel === channel);
  return { id, open, invoke, close, sent, frames };
}

/** Raw request, for headers `fetch` will not send (a foreign Host, no Origin). */
function raw(
  port: number,
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {}
): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  return new Promise((settle, fail) => {
    const request = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path,
        method: init.method ?? 'GET',
        headers: init.headers
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          settle({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks).toString('utf8')
          })
        );
      }
    );
    request.on('error', fail);
    request.end(init.body);
  });
}

async function until(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (condition()) return;
    await new Promise((settle) => setTimeout(settle, 20));
  }
  throw new Error('event never arrived');
}

test('the page carries the token in the one inline script the policy allows', async () => {
  const { server, cleanup } = await start();
  try {
    const response = await fetch(server.origin + '/');
    const html = await response.text();
    const nonce = /<script nonce="([^"]+)">window\.__ASAKI_TOKEN__="a{64}"<\/script>/.exec(html);
    expect(nonce).not.toBeNull();
    const policy = response.headers.get('content-security-policy') ?? '';
    expect(policy).toContain(`script-src 'nonce-${nonce![1]}' 'self'`);
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("connect-src 'self'");
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  } finally {
    await cleanup();
  }
});

test('the default policy is strict about where the page may load from', () => {
  expect(DEFAULT_CONTENT_SECURITY_POLICY).not.toContain('unsafe-eval');
  expect(DEFAULT_CONTENT_SECURITY_POLICY).toContain("script-src 'self'");
  expect(DEFAULT_CONTENT_SECURITY_POLICY).toContain("img-src 'self' data: blob:");
});

test('assets are served with their type and the security headers', async () => {
  const { server, cleanup } = await start();
  try {
    const script = await fetch(`${server.origin}/assets/app.js`);
    expect(script.status).toBe(200);
    expect(script.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(script.headers.get('content-security-policy')).not.toBeNull();

    const head = await raw(server.port, '/assets/app.js', { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.body).toBe('');

    expect((await fetch(`${server.origin}/nope.js`)).status).toBe(404);
    expect((await fetch(`${server.origin}/assets/`)).status).toBe(404);
    expect(
      (await raw(server.port, '/assets/app.js', { method: 'POST' })).status
    ).toBe(405);
  } finally {
    await cleanup();
  }
});

test('a path that escapes the web root is refused', async () => {
  const { server, cleanup } = await start();
  try {
    for (const path of ['/..%2fsecret.txt', '/%2e%2e%2fsecret.txt', '/assets/..%2f..%2fsecret.txt']) {
      const response = await raw(server.port, path);
      expect([403, 404]).toContain(response.status);
      expect(response.body).not.toContain('outside the web root');
    }
    // On Windows a backslash separates just as well.
    const backslash = await raw(server.port, '/assets/..%5c..%5csecret.txt');
    expect(backslash.body).not.toContain('outside the web root');
  } finally {
    await cleanup();
  }
});

test('only the loopback names this process answers on are accepted', async () => {
  const { server, cleanup } = await start();
  try {
    expect((await fetch(server.origin + '/')).status).toBe(200);
    const localhost = await fetch(`http://localhost:${server.port}/`);
    expect(localhost.status).toBe(200);

    const foreign = await raw(server.port, '/', { headers: { Host: `rebind.example:${server.port}` } });
    expect(foreign.status).toBe(403);
    expect(foreign.body).not.toContain('__ASAKI_TOKEN__');
  } finally {
    await cleanup();
  }
});

test('the event stream needs the token and a well-formed page id', async () => {
  const { server, cleanup } = await start();
  try {
    expect(await page(server).open()).toBe(200);
    expect(
      (
        await fetch(`${server.origin}/api/events?id=${randomUUID()}&token=${'b'.repeat(64)}`)
      ).status
    ).toBe(403);
    expect((await fetch(`${server.origin}/api/events?id=not-a-uuid&token=${TOKEN}`)).status).toBe(403);
    expect((await fetch(`${server.origin}/api/events?id=${randomUUID()}`)).status).toBe(403);
  } finally {
    await cleanup();
  }
});

test('a call must prove the token, its origin and its open event stream', async () => {
  const { server, cleanup } = await start();
  try {
    const first = page(server);
    const second = page(server);
    await first.open();
    await second.open();

    const ok = await first.invoke('echo', ['你好']);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ value: { echoed: '你好' } });

    const token = await first.invoke('echo', [], { 'X-ASAKI-Token': 'b'.repeat(64) });
    expect(token.status).toBe(403);
    const origin = await first.invoke('echo', [], { Origin: 'http://evil.example' });
    expect(origin.status).toBe(403);
    const type = await first.invoke('echo', [], { 'Content-Type': 'text/plain' });
    expect(type.status).toBe(403);
    const wrongPort = await first.invoke('echo', [], {
      Origin: `http://127.0.0.1:${server.port + 1}`
    });
    expect(wrongPort.status).toBe(403);
    // No Origin header at all (a form post, a curl) is not same-origin either.
    const anonymous = await raw(server.port, '/api/invoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-ASAKI-Token': TOKEN },
      body: JSON.stringify({ channel: 'echo', args: [], clientId: first.id })
    });
    expect(anonymous.status).toBe(403);
    expect((await fetch(`${server.origin}/api/invoke`)).status).toBe(403);

    // A page served as localhost:port is same-origin under that spelling.
    const localOrigin = await raw(server.port, '/api/invoke', {
      method: 'POST',
      headers: {
        Host: `localhost:${server.port}`,
        'Content-Type': 'application/json',
        'X-ASAKI-Token': TOKEN,
        Origin: `http://localhost:${server.port}`
      },
      body: JSON.stringify({ channel: 'echo', args: [1], clientId: first.id })
    });
    expect(localOrigin.status).toBe(200);
    first.close();
    second.close();
  } finally {
    await cleanup();
  }
});

test('bad requests, unknown channels and failed handlers each get their own answer', async () => {
  const { server, cleanup } = await start();
  try {
    const current = page(server);
    expect(await current.open()).toBe(200);

    const broken = await raw(server.port, '/api/invoke', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-ASAKI-Token': TOKEN,
        Origin: server.origin
      },
      body: '{"channel":'
    });
    expect(broken.status).toBe(400);
    expect(JSON.parse(broken.body).error).toBe('请求格式无效。');

    const notArray = await raw(server.port, '/api/invoke', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-ASAKI-Token': TOKEN,
        Origin: server.origin
      },
      body: JSON.stringify({ channel: 'echo', args: 'x', clientId: current.id })
    });
    expect(notArray.status).toBe(400);

    const unknown = await current.invoke('no-such-channel');
    expect(unknown.status).toBe(501);
    expect(((await unknown.json()) as { error: string }).error).toContain('本地 Web 版中不可用');

    const failed = await current.invoke('boom');
    expect(failed.status).toBe(500);
    const error = ((await failed.json()) as { error: string }).error;
    expect(error).toContain('[redacted]');
    expect(error).not.toContain('sk-abc');

    const body = 'x'.repeat(10_000_001);
    const tooLarge = await current.invoke('echo', [body]);
    expect(tooLarge.status).toBe(413);
    current.close();
  } finally {
    await cleanup();
  }
});

test('handler events reach only the page that asked; broadcasts reach every page', async () => {
  const { server, cleanup } = await start();
  try {
    const first = page(server);
    const second = page(server);
    await first.open();
    await second.open();
    // The server registers a page when its stream connects; give both a beat.
    await until(() => server.clientCount() === 2);

    const response = await first.invoke('stream');
    expect(await response.json()).toEqual({ value: { text: '答' } });
    await until(() => first.sent(EVENT_CHANNEL).length === 1);
    await new Promise((settle) => setTimeout(settle, 50));
    expect(second.sent(EVENT_CHANNEL)).toHaveLength(0);

    server.broadcast('study-coach:conversations:changed', { conversationId: 'c1' });
    await until(() => first.sent('study-coach:conversations:changed').length === 1);
    await until(() => second.sent('study-coach:conversations:changed').length === 1);

    first.close();
    second.close();
  } finally {
    await cleanup();
  }
});

test('a call naming a page whose stream is not open is refused with a reason', async () => {
  const { server, cleanup } = await start();
  try {
    const stray = page(server);
    const response = await stray.invoke('echo', [1]);
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toContain('刷新页面');
  } finally {
    await cleanup();
  }
});

test('an occupied port steps to the next one instead of failing to start', async () => {
  const blocker = occupyPort();
  const occupied: number = await new Promise<number>((settle) => {
    blocker.listen(0, '127.0.0.1', () => settle((blocker.address() as { port: number }).port));
  });
  const { server, cleanup } = await start({ port: occupied, portAttempts: 3 });
  try {
    expect(server.port).toBe(occupied + 1);
    expect(server.origin).toBe(`http://127.0.0.1:${occupied + 1}`);
  } finally {
    await cleanup();
    await new Promise<void>((settle) => blocker.close(() => settle()));
  }
});

test('when every candidate is taken the OS is asked for a free port', async () => {
  const blocker = occupyPort();
  const occupied: number = await new Promise<number>((settle) => {
    blocker.listen(0, '127.0.0.1', () => settle((blocker.address() as { port: number }).port));
  });
  const { server, cleanup } = await start({ port: occupied, portAttempts: 1 });
  try {
    expect(server.port).not.toBe(occupied);
    expect((await fetch(server.origin + '/')).status).toBe(200);
  } finally {
    await cleanup();
    await new Promise<void>((settle) => blocker.close(() => settle()));
  }
});

test('the token is random unless a test injects one', async () => {
  const first = await start({ token: undefined });
  const second = await start({ token: undefined });
  try {
    const a = (await (await fetch(first.server.origin + '/')).text()).match(/__ASAKI_TOKEN__="([a-f0-9]+)"/);
    const b = (await (await fetch(second.server.origin + '/')).text()).match(/__ASAKI_TOKEN__="([a-f0-9]+)"/);
    expect(a![1]).toHaveLength(64);
    expect(a![1]).not.toBe(b![1]);
    expect(first.server.token).toBe(a![1]);
  } finally {
    await first.cleanup();
    await second.cleanup();
  }
});

test('close ends every event stream and refuses further requests', async () => {
  const { server, cleanup } = await start();
  const current = page(server);
  expect(await current.open()).toBe(200);
  await until(() => server.clientCount() === 1);
  await server.close();
  await until(() => server.clientCount() === 0);
  await expect(fetch(server.origin + '/')).rejects.toThrow();
  current.close();
  await cleanup();
});

test('a policy can be switched off, for tests of everything else', async () => {
  const { server, cleanup } = await start({ contentSecurityPolicy: null });
  try {
    const response = await fetch(server.origin + '/');
    expect(response.headers.get('content-security-policy')).toBeNull();
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  } finally {
    await cleanup();
  }
});
