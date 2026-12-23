import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';

async function startTestServer(options = {}) {
  const app = createApp(options);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    baseUrl,
    close: () => new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())))
  };
}

test('GET /health and GET /api/health return ok status and no-store header', async (t) => {
  const srv = await startTestServer();
  t.after(() => srv.close());

  for (const endpoint of ['/health', '/api/health']) {
    const res = await fetch(`${srv.baseUrl}${endpoint}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const body = await res.json();
    assert.equal(body.status, 'ok');
    assert.equal(typeof body.uptimeSeconds, 'number');
    assert.ok(body.uptimeSeconds >= 0);
    assert.ok(!Number.isNaN(Date.parse(body.timestamp)));
  }
});

test('GET /api/loops supports width=8/16 and rejects invalid width with 400', async (t) => {
  const srv = await startTestServer();
  t.after(() => srv.close());

  const res = await fetch(`${srv.baseUrl}/api/loops?width=8`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const loops = await res.json();
  assert.equal(loops.length, 6);
  assert.equal(loops[0].simdWidth, 8);
  assert.equal(loops[0].lanes.length, 8);

  const badRes = await fetch(`${srv.baseUrl}/api/loops?width=12`);
  assert.equal(badRes.status, 400);
});

test('POST /api/simulate computes cycles and validates bounds', async (t) => {
  const srv = await startTestServer();
  t.after(() => srv.close());

  const addRes = await fetch(`${srv.baseUrl}/api/simulate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kernel: 'add', n: 64, peCount: 8 })
  });
  assert.equal(addRes.status, 200);
  const addBody = await addRes.json();
  assert.equal(addBody.cycles.scalar, 320);
  assert.equal(addBody.cycles.vector, 76);
  assert.equal(addBody.cycles.array, 24);

  const stencilRes = await fetch(`${srv.baseUrl}/api/simulate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kernel: 'stencil', n: 10, peCount: 4 })
  });
  assert.equal(stencilRes.status, 200);
  const stencilBody = await stencilRes.json();
  assert.equal(stencilBody.effectiveN, 8);
  assert.equal(stencilBody.cycles.array, 27);

  for (const invalidPayload of [
    { kernel: 'invalid', n: 64, peCount: 8 },
    { kernel: 'add', n: 0, peCount: 8 },
    { kernel: 'stencil', n: 2, peCount: 4 },
    { kernel: 'add', n: 64, peCount: 0 }
  ]) {
    const errRes = await fetch(`${srv.baseUrl}/api/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(invalidPayload)
    });
    assert.equal(errRes.status, 400);
  }
});

test('POST /api/analyze handles valid loops, 400 bad inputs, and 404 unknown loopId', async (t) => {
  const srv = await startTestServer();
  t.after(() => srv.close());

  const okRes = await fetch(`${srv.baseUrl}/api/analyze`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ loopId: 1, width: 16 })
  });
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.verified, true);
  assert.equal(okBody.verdict, 'Vectorizable');
  assert.equal(okBody.simdWidth, 16);

  const badRes = await fetch(`${srv.baseUrl}/api/analyze`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ loopId: 'abc', width: 16 })
  });
  assert.equal(badRes.status, 400);

  const notFoundRes = await fetch(`${srv.baseUrl}/api/analyze`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ loopId: 999, width: 16 })
  });
  assert.equal(notFoundRes.status, 404);
});

test('Unknown /api/* route returns explicit 404 JSON response', async (t) => {
  const srv = await startTestServer();
  t.after(() => srv.close());

  const res = await fetch(`${srv.baseUrl}/api/unknown`);
  assert.equal(res.status, 404);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const body = await res.json();
  assert.match(body.error, /not found/i);
});

test('Cache-Control headers for index.html and hashed dist/assets/*', async (t) => {
  const tmpDist = fs.mkdtempSync(path.join(os.tmpdir(), 'simd-dist-'));
  fs.mkdirSync(path.join(tmpDist, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(tmpDist, 'index.html'), '<!doctype html><html><body>SIMD</body></html>');
  fs.writeFileSync(path.join(tmpDist, 'assets', 'app-xyz789.js'), 'console.log("simd");');

  t.after(() => fs.rmSync(tmpDist, { recursive: true, force: true }));

  const srv = await startTestServer({ distPath: tmpDist });
  t.after(() => srv.close());

  const htmlRes = await fetch(`${srv.baseUrl}/`);
  assert.equal(htmlRes.status, 200);
  assert.equal(htmlRes.headers.get('cache-control'), 'no-cache');

  const assetRes = await fetch(`${srv.baseUrl}/assets/app-xyz789.js`);
  assert.equal(assetRes.status, 200);
  assert.equal(assetRes.headers.get('cache-control'), 'public, max-age=31536000, immutable');
});

test('Rate limiter returns 429 with Retry-After and X-RateLimit-* headers when limit exceeded', async (t) => {
  const srv = await startTestServer({ rateLimitMax: 2, rateLimitWindowMs: 60000 });
  t.after(() => srv.close());

  const r1 = await fetch(`${srv.baseUrl}/api/loops`);
  assert.equal(r1.status, 200);
  assert.equal(r1.headers.get('x-ratelimit-limit'), '2');
  assert.equal(r1.headers.get('x-ratelimit-remaining'), '1');

  const r2 = await fetch(`${srv.baseUrl}/api/loops`);
  assert.equal(r2.status, 200);
  assert.equal(r2.headers.get('x-ratelimit-remaining'), '0');

  const r3 = await fetch(`${srv.baseUrl}/api/loops`);
  assert.equal(r3.status, 429);
  assert.equal(r3.headers.get('x-ratelimit-limit'), '2');
  assert.equal(r3.headers.get('x-ratelimit-remaining'), '0');
  assert.ok(Number(r3.headers.get('retry-after')) >= 1);
  const body = await r3.json();
  assert.match(body.error, /too many requests/i);
});

test('Security headers include Content-Security-Policy and Permissions-Policy', async (t) => {
  const srv = await startTestServer();
  t.after(() => srv.close());

  const res = await fetch(`${srv.baseUrl}/api/health`);
  assert.equal(res.status, 200);
  assert.equal(
    res.headers.get('content-security-policy'),
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self' http://localhost:* http://127.0.0.1:*; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"
  );
  assert.equal(
    res.headers.get('permissions-policy'),
    'camera=(), microphone=(), geolocation=(), payment=()'
  );
});

test('Rate limiter ignores X-Forwarded-For by default and respects it when trustProxy is enabled', async (t) => {
  const unproxied = await startTestServer({ rateLimitMax: 1, rateLimitWindowMs: 60000 });
  t.after(() => unproxied.close());

  const u1 = await fetch(`${unproxied.baseUrl}/api/loops`, {
    headers: { 'X-Forwarded-For': '203.0.113.10' }
  });
  assert.equal(u1.status, 200);

  const u2 = await fetch(`${unproxied.baseUrl}/api/loops`, {
    headers: { 'X-Forwarded-For': '203.0.113.11' }
  });
  assert.equal(u2.status, 429);

  const proxied = await startTestServer({ trustProxy: 1, rateLimitMax: 1, rateLimitWindowMs: 60000 });
  t.after(() => proxied.close());

  const p1 = await fetch(`${proxied.baseUrl}/api/loops`, {
    headers: { 'X-Forwarded-For': '203.0.113.10' }
  });
  assert.equal(p1.status, 200);

  const p2 = await fetch(`${proxied.baseUrl}/api/loops`, {
    headers: { 'X-Forwarded-For': '203.0.113.10' }
  });
  assert.equal(p2.status, 429);

  const p3 = await fetch(`${proxied.baseUrl}/api/loops`, {
    headers: { 'X-Forwarded-For': '203.0.113.11' }
  });
  assert.equal(p3.status, 200);

  const loopback = await startTestServer({ trustProxy: 'loopback', rateLimitMax: 1, rateLimitWindowMs: 60000 });
  t.after(() => loopback.close());
  assert.equal((await fetch(`${loopback.baseUrl}/api/loops`, { headers: { 'X-Forwarded-For': '203.0.113.20' } })).status, 200);
  assert.equal((await fetch(`${loopback.baseUrl}/api/loops`, { headers: { 'X-Forwarded-For': '203.0.113.21' } })).status, 200);

  const prevTrustProxy = process.env.TRUST_PROXY;
  process.env.TRUST_PROXY = '1';
  t.after(() => {
    if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = prevTrustProxy;
  });
  const envProxied = await startTestServer({ rateLimitMax: 1, rateLimitWindowMs: 60000 });
  t.after(() => envProxied.close());
  assert.equal((await fetch(`${envProxied.baseUrl}/api/loops`, { headers: { 'X-Forwarded-For': '203.0.113.30' } })).status, 200);
  assert.equal((await fetch(`${envProxied.baseUrl}/api/loops`, { headers: { 'X-Forwarded-For': '203.0.113.31' } })).status, 200);
});
