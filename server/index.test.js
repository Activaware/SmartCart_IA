import test from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import { app, db } from './index.js';

let server;
let baseUrl;
let cookieHeader = '';

test.before(async () => {
  process.env.NODE_ENV = 'test';
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  try {
    db.close();
  } catch {}
  setTimeout(() => process.exit(0), 100);
});

test('Health check endpoint', async () => {
  const res = await fetch(`${baseUrl}/api/health`);
  assert.strictEqual(res.status, 200);
  const data = await res.json();
  assert.strictEqual(data.status, 'ok');
});

test('Registration without privacy consent fails', async () => {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Host': '127.0.0.1' },
    body: JSON.stringify({ email: 'noconcent@example.com', password: 'password123', privacyConsent: false })
  });
  assert.strictEqual(res.status, 400);
});

test('Authentication flow: register, login, me, logout', async () => {
  const testEmail = `test_${Date.now()}@example.com`;
  const password = 'securePassword123';

  let res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Host': '127.0.0.1' },
    body: JSON.stringify({ email: testEmail, password, privacyConsent: true })
  });
  assert.strictEqual(res.status, 201);
  const regData = await res.json();
  assert.strictEqual(regData.user.email, testEmail);
  cookieHeader = res.headers.get('set-cookie') || '';

  res = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { cookie: cookieHeader }
  });
  assert.strictEqual(res.status, 200);
  const meData = await res.json();
  assert.strictEqual(meData.user.email, testEmail);

  res = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST',
    headers: { cookie: cookieHeader, 'Host': '127.0.0.1' }
  });
  assert.strictEqual(res.status, 204);
  cookieHeader = res.headers.get('set-cookie') || '';

  res = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { cookie: cookieHeader }
  });
  assert.strictEqual(res.status, 401);

  res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Host': '127.0.0.1' },
    body: JSON.stringify({ email: testEmail, password })
  });
  assert.strictEqual(res.status, 200);
  const loginData = await res.json();
  assert.strictEqual(loginData.user.email, testEmail);
  cookieHeader = res.headers.get('set-cookie') || '';
});

test('Shopping lists CRUD and items', async () => {
  let res = await fetch(`${baseUrl}/api/lists`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie: cookieHeader, 'Host': '127.0.0.1' },
    body: JSON.stringify({ title: 'Supermercado Semanal' })
  });
  assert.strictEqual(res.status, 201);
  const { list } = await res.json();
  assert.ok(list.id);
  assert.strictEqual(list.title, 'Supermercado Semanal');

  res = await fetch(`${baseUrl}/api/lists/${list.id}/items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie: cookieHeader, 'Host': '127.0.0.1' },
    body: JSON.stringify({ name: 'Leite Integral 1L', qty: 2, estPrice: 5.49 })
  });
  assert.strictEqual(res.status, 201);
  const itemData = await res.json();
  assert.strictEqual(itemData.item.name, 'Leite Integral 1L');

  res = await fetch(`${baseUrl}/api/lists/${list.id}/items/bulk`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie: cookieHeader, 'Host': '127.0.0.1' },
    body: JSON.stringify({
      items: [
        { name: 'Arroz 5kg', qty: 1, estPrice: 24.90 },
        { name: 'Feijão Carioca 1kg', qty: 2, estPrice: 7.80 }
      ]
    })
  });
  assert.strictEqual(res.status, 200);

  res = await fetch(`${baseUrl}/api/lists/${list.id}`, {
    method: 'DELETE',
    headers: { cookie: cookieHeader, 'Host': '127.0.0.1' }
  });
  assert.strictEqual(res.status, 204);
});

test('Prices, store geolocation and nearby comparison', async () => {
  const ean = '7891000100101';
  const storeName = 'Supermercado Teste Local';
  const location = { latitude: -23.5505, longitude: -46.6333 };

  let res = await fetch(`${baseUrl}/api/scans/barcode`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie: cookieHeader, 'Host': '127.0.0.1' },
    body: JSON.stringify({ ean, name: 'Café Melitta 500g', price: 18.90, store: storeName, location })
  });
  assert.strictEqual(res.status, 201);

  res = await fetch(`${baseUrl}/api/stores/nearby`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie: cookieHeader, 'Host': '127.0.0.1' },
    body: JSON.stringify({ location, radiusMeters: 2000 })
  });
  assert.strictEqual(res.status, 200);
  const nearbyData = await res.json();
  assert.ok(Array.isArray(nearbyData.stores));
});

test('CSRF protection blocks mismatched Origin header', async () => {
  const res = await fetch(`${baseUrl}/api/lists`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      cookie: cookieHeader,
      'Host': '127.0.0.1',
      'Origin': 'http://evil-site.com'
    },
    body: JSON.stringify({ title: 'Hack List' })
  });
  assert.strictEqual(res.status, 403);
});

test('Metrics endpoint returns operational counters and database stats', async () => {
  const res = await fetch(`${baseUrl}/api/metrics`, {
    headers: { cookie: cookieHeader, 'Host': '127.0.0.1' }
  });
  assert.strictEqual(res.status, 200);
  const data = await res.json();
  assert.ok(typeof data.uptimeSeconds === 'number');
  assert.ok(data.counters);
  assert.ok(data.database);
  assert.ok(typeof data.database.users === 'number');
});

test('AI Assistant endpoint interprets shopping prompts successfully', async () => {
  const res = await fetch(`${baseUrl}/api/ai/parse-prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie: cookieHeader, 'Host': server.address().address + ':' + server.address().port, 'Origin': `http://${server.address().address}:${server.address().port}` },
    body: JSON.stringify({ prompt: 'churrasco para 5' })
  });
  assert.strictEqual(res.status, 200);
  const data = await res.json();
  assert.ok(data.title);
  assert.ok(Array.isArray(data.items));
  assert.ok(data.items.length > 0);
});

