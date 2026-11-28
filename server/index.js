import express from 'express';
import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { randomBytes, randomUUID, scryptSync, timingSafeEqual, createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import {
  INITIAL_PRODUCTS_DB
} from '../src/data/mockData.js';

const here = dirname(fileURLToPath(import.meta.url));
const execFileAsync = promisify(execFile);
const databasePath = resolve(process.env.DATABASE_PATH || `${here}/data/smartcart.sqlite`);
mkdirSync(dirname(databasePath), { recursive: true });

const db = new Database(databasePath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS products (
    ean TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Geral',
    unit TEXT NOT NULL DEFAULT 'un',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS stores (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    normalized_name TEXT NOT NULL,
    latitude REAL NOT NULL CHECK (latitude >= -90 AND latitude <= 90),
    longitude REAL NOT NULL CHECK (longitude >= -180 AND longitude <= 180),
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_stores_normalized_name ON stores(normalized_name);

  CREATE TABLE IF NOT EXISTS price_observations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_ean TEXT NOT NULL REFERENCES products(ean),
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    store_id TEXT REFERENCES stores(id) ON DELETE SET NULL,
    store TEXT NOT NULL,
    price REAL NOT NULL CHECK (price > 0),
    source TEXT NOT NULL CHECK (source IN ('seed', 'barcode', 'nfce', 'checkout')),
    observed_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_prices_product_date
    ON price_observations(product_ean, observed_at DESC);

  CREATE TABLE IF NOT EXISTS shopping_lists (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    raw_text TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_lists_user ON shopping_lists(user_id, updated_at DESC);

  CREATE TABLE IF NOT EXISTS shopping_list_items (
    id TEXT PRIMARY KEY,
    list_id TEXT NOT NULL REFERENCES shopping_lists(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    ean TEXT REFERENCES products(ean),
    quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0),
    estimated_price REAL NOT NULL DEFAULT 0 CHECK (estimated_price >= 0),
    checked INTEGER NOT NULL DEFAULT 0 CHECK (checked IN (0, 1)),
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS receipts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    external_id TEXT NOT NULL,
    store TEXT NOT NULL,
    receipt_date TEXT NOT NULL,
    total REAL NOT NULL CHECK (total >= 0),
    discount_amount REAL NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
    saved_amount REAL NOT NULL DEFAULT 0,
    UNIQUE(user_id, external_id)
  );
  CREATE INDEX IF NOT EXISTS idx_receipts_user_date ON receipts(user_id, receipt_date DESC);

  CREATE TABLE IF NOT EXISTS receipt_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    receipt_id TEXT NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
    product_ean TEXT REFERENCES products(ean),
    name TEXT NOT NULL,
    quantity REAL NOT NULL CHECK (quantity > 0),
    unit_price REAL NOT NULL CHECK (unit_price > 0),
    unit TEXT
  );
`);

const receiptItemColumns = db.pragma('table_info(receipt_items)');
if (!receiptItemColumns.some((column) => column.name === 'item_code')) {
  db.exec('ALTER TABLE receipt_items ADD COLUMN item_code TEXT');
}
if (!receiptItemColumns.some((column) => column.name === 'unit')) {
  db.exec('ALTER TABLE receipt_items ADD COLUMN unit TEXT');
}
const receiptColumns = db.pragma('table_info(receipts)');
if (!receiptColumns.some((column) => column.name === 'discount_amount')) {
  db.exec('ALTER TABLE receipts ADD COLUMN discount_amount REAL NOT NULL DEFAULT 0');
}

const priceObservationColumns = db.pragma('table_info(price_observations)');
if (!priceObservationColumns.some((column) => column.name === 'store_id')) {
  db.exec('ALTER TABLE price_observations ADD COLUMN store_id TEXT REFERENCES stores(id) ON DELETE SET NULL');
}
db.exec('CREATE INDEX IF NOT EXISTS idx_prices_store_product_date ON price_observations(store_id, product_ean, observed_at DESC)');

const userColumns = db.pragma('table_info(users)');
if (!userColumns.some((column) => column.name === 'privacy_consent')) {
  db.exec('ALTER TABLE users ADD COLUMN privacy_consent INTEGER NOT NULL DEFAULT 0');
}
if (!userColumns.some((column) => column.name === 'consent_at')) {
  db.exec('ALTER TABLE users ADD COLUMN consent_at TEXT');
}

const now = () => new Date().toISOString();
const normalizeEmail = (email) => String(email || '').trim().toLowerCase();
if (process.env.NODE_ENV === 'production' && !process.env.SESSION_SECRET) {
  throw new Error('Defina SESSION_SECRET antes de iniciar o backend em produção.');
}
const sessionSecret = process.env.SESSION_SECRET || 'smartcart-local-development-session-secret';
const cookieName = 'smartcart_session';
const sessionLifetime = 60 * 60 * 24 * 7;

function createSession(userId) {
  const expiresAt = Math.floor(Date.now() / 1000) + sessionLifetime;
  const payload = Buffer.from(JSON.stringify({ userId, expiresAt })).toString('base64url');
  const signature = createHmac('sha256', sessionSecret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

function readSession(token) {
  if (!token) return null;
  const [payload, suppliedSignature] = token.split('.');
  if (!payload || !suppliedSignature) return null;
  const expected = createHmac('sha256', sessionSecret).update(payload).digest();
  let actual;
  try {
    actual = Buffer.from(suppliedSignature, 'base64url');
  } catch {
    return null;
  }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const session = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return session.expiresAt > Math.floor(Date.now() / 1000) ? session : null;
  } catch {
    return null;
  }
}

function setSessionCookie(res, userId) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${cookieName}=${createSession(userId)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${sessionLifetime}${secure}`);
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${cookieName}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));

// --- Proteções de API (Item 6) ---

// 1. Security Headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '0');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'");
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

// 2. CSRF / Origin validation for state-changing requests
app.use((req, res, next) => {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const origin = req.headers.origin;
    const host = req.headers.host;
    if (origin && host) {
      try {
        const originHost = new URL(origin).host;
        if (originHost !== host) {
          return res.status(403).json({ error: 'Requisição bloqueada por política de origem (CSRF).' });
        }
      } catch {
        return res.status(403).json({ error: 'Origem inválida.' });
      }
    }
  }
  next();
});

// 3. Rate Limiter (In-memory token bucket / sliding window per IP)
const rateLimitStore = new Map();
function rateLimiter({ windowMs = 15 * 60 * 1000, max = 300, message = 'Muitas requisições. Tente novamente mais tarde.' } = {}) {
  return (req, res, next) => {
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    const nowTime = Date.now();
    let record = rateLimitStore.get(ip);
    if (!record || record.resetTime < nowTime) {
      record = { count: 1, resetTime: nowTime + windowMs };
      rateLimitStore.set(ip, record);
    } else {
      record.count++;
    }
    if (record.count > max) {
      return res.status(429).json({ error: message });
    }
    next();
  };
}

app.use('/api', rateLimiter({ windowMs: 15 * 60 * 1000, max: 400 }));

const authLimiter = rateLimiter({ windowMs: 15 * 60 * 1000, max: 20, message: 'Muitas tentativas de autenticação. Tente novamente em 15 minutos.' });
app.use('/api/auth/login', authLimiter);
app.use('/api/auth/register', authLimiter);

const uploadLimiter = rateLimiter({ windowMs: 15 * 60 * 1000, max: 25, message: 'Muitos uploads realizados. Tente novamente mais tarde.' });
app.use('/api/scans/nfce/pdf', uploadLimiter);

function requireUser(req, res, next) {
  const cookieHeader = req.headers.cookie || '';
  const token = cookieHeader.split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
  const session = readSession(token);
  if (!session) return res.status(401).json({ error: 'Faça login para continuar.' });
  const user = db.prepare('SELECT id, email FROM users WHERE id = ?').get(session.userId);
  if (!user) return res.status(401).json({ error: 'Sessão inválida.' });
  req.user = user;
  next();
}

function validatePositivePrice(value) {
  const price = Number(value);
  return Number.isFinite(price) && price > 0 ? price : null;
}

function normalizeStoreName(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');
}

function parseCoordinates(location) {
  if (!location) return null;
  const latitude = Number(location.latitude);
  const longitude = Number(location.longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    return null;
  }
  return { latitude, longitude };
}

function distanceInMeters(a, b) {
  const radians = (degrees) => degrees * Math.PI / 180;
  const latitudeDelta = radians(b.latitude - a.latitude);
  const longitudeDelta = radians(b.longitude - a.longitude);
  const arc = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(radians(a.latitude)) * Math.cos(radians(b.latitude)) * Math.sin(longitudeDelta / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(arc), Math.sqrt(1 - arc));
}

function findOrCreateStore(storeName, location, userId) {
  const coordinates = parseCoordinates(location);
  const normalizedName = normalizeStoreName(storeName);
  if (!coordinates || !normalizedName) return null;

  const candidates = db.prepare('SELECT id, name, latitude, longitude FROM stores WHERE normalized_name = ?')
    .all(normalizedName);
  const nearest = candidates
    .map((store) => ({ store, distance: distanceInMeters(coordinates, store) }))
    .filter((candidate) => candidate.distance <= 300)
    .sort((a, b) => a.distance - b.distance)[0];

  if (nearest) {
    db.prepare('UPDATE stores SET last_seen_at = ? WHERE id = ?').run(now(), nearest.store.id);
    return nearest.store.id;
  }

  const id = randomUUID();
  const timestamp = now();
  db.prepare(`INSERT INTO stores(id, name, normalized_name, latitude, longitude, created_by, created_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
    id, String(storeName).trim().slice(0, 120), normalizedName,
    coordinates.latitude, coordinates.longitude, userId, timestamp, timestamp
  );
  return id;
}

function ensureProduct({ ean, name, category = 'Geral', unit = 'un' }) {
  const normalizedEan = String(ean || '').trim();
  const normalizedName = String(name || '').trim();
  if (!normalizedEan || normalizedEan.length > 32 || !normalizedName || normalizedName.length > 180) {
    throw Object.assign(new Error('Produto ou EAN inválido.'), { status: 400 });
  }
  db.prepare(`INSERT INTO products(ean, name, category, unit, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(ean) DO UPDATE SET name = excluded.name`).run(
    normalizedEan, normalizedName, String(category).slice(0, 80), String(unit).slice(0, 20), now()
  );
  return normalizedEan;
}

function recordPrice({ ean, userId = null, store, location, price, source, observedAt = now() }) {
  const normalizedStore = String(store || '').trim();
  const validPrice = validatePositivePrice(price);
  if (!normalizedStore || normalizedStore.length > 120 || !validPrice) {
    throw Object.assign(new Error('Mercado e preço válido são obrigatórios.'), { status: 400 });
  }
  const storeId = findOrCreateStore(normalizedStore, location, userId);
  db.prepare(`INSERT INTO price_observations
    (product_ean, user_id, store_id, store, price, source, observed_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(ean, userId, storeId, normalizedStore, validPrice, source, observedAt);
}

function getProductHistory(ean) {
  return db.prepare(`SELECT store, price, observed_at AS date, source
    FROM price_observations WHERE product_ean = ? AND source != 'seed' ORDER BY observed_at ASC, id ASC`).all(ean)
    .map((row) => ({ store: row.store, price: row.price, date: row.date.slice(0, 10), source: row.source }));
}

function getProducts() {
  return db.prepare('SELECT ean, name, category, unit FROM products ORDER BY name ASC').all()
    .map((product) => ({ ...product, history: getProductHistory(product.ean) }));
}

function getLists(userId) {
  const lists = db.prepare(`SELECT id, title, raw_text AS rawText, updated_at AS updatedAt
    FROM shopping_lists WHERE user_id = ? ORDER BY updated_at DESC`).all(userId);
  const getItems = db.prepare(`SELECT id, name, ean, quantity AS qty,
    estimated_price AS estPrice, checked FROM shopping_list_items WHERE list_id = ? ORDER BY created_at, rowid`);
  return lists.map((list) => ({
    ...list,
    items: getItems.all(list.id).map((item) => ({ ...item, checked: Boolean(item.checked) }))
  }));
}

function getReceipts(userId) {
  const receipts = db.prepare(`SELECT id, external_id AS externalId, store,
    receipt_date AS date, total, discount_amount AS discount, saved_amount AS savedAmount
    FROM receipts WHERE user_id = ? ORDER BY receipt_date DESC, rowid DESC`).all(userId);
  const getItems = db.prepare(`SELECT name, item_code AS code, unit, quantity AS qty, unit_price AS price
    FROM receipt_items WHERE receipt_id = ? ORDER BY id`);
  return receipts.map((receipt) => ({ ...receipt, id: receipt.externalId, items: getItems.all(receipt.id) }));
}

// Catálogo e preços de demonstração para que o protótipo funcione no primeiro acesso.
const seedProduct = db.prepare(`INSERT OR IGNORE INTO products(ean, name, category, unit, created_at)
  VALUES (?, ?, ?, ?, ?)`);
const seedPrice = db.prepare(`INSERT INTO price_observations(product_ean, store, price, source, observed_at)
  SELECT ?, ?, ?, 'seed', ? WHERE NOT EXISTS (
    SELECT 1 FROM price_observations WHERE product_ean = ? AND store = ? AND price = ? AND source = 'seed'
  )`);
const seed = db.transaction(() => {
  for (const product of INITIAL_PRODUCTS_DB) {
    seedProduct.run(product.ean, product.name, product.category, product.unit, now());
    for (const observation of product.history) {
      seedPrice.run(product.ean, observation.store, observation.price, `${observation.date}T12:00:00.000Z`,
        product.ean, observation.store, observation.price);
    }
  }
});
seed();

app.get('/api/health', (_req, res) => res.json({ status: 'ok', database: 'sqlite' }));

// --- Observabilidade (Item 9) ---
let metricsCounter = { requests: 0, errors: 0, startTime: Date.now() };

app.use((req, res, next) => {
  const start = Date.now();
  metricsCounter.requests++;
  res.on('finish', () => {
    const duration = Date.now() - start;
    if (req.path !== '/api/health') {
      console.log(JSON.stringify({
        timestamp: new Date().toISOString(),
        level: res.statusCode >= 400 ? 'WARN' : 'INFO',
        method: req.method,
        url: req.originalUrl,
        status: res.statusCode,
        durationMs: duration,
        ip: req.headers['x-forwarded-for'] || req.socket.remoteAddress
      }));
    }
  });
  next();
});

app.get('/api/metrics', requireUser, (_req, res) => {
  try {
    const usersCount = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
    const listsCount = db.prepare('SELECT COUNT(*) AS count FROM shopping_lists').get().count;
    const productsCount = db.prepare('SELECT COUNT(*) AS count FROM products').get().count;
    const pricesCount = db.prepare('SELECT COUNT(*) AS count FROM price_observations').get().count;
    const receiptsCount = db.prepare('SELECT COUNT(*) AS count FROM receipts').get().count;
    const storesCount = db.prepare('SELECT COUNT(*) AS count FROM stores').get().count;

    res.json({
      uptimeSeconds: Math.round(process.uptime()),
      memoryUsage: process.memoryUsage(),
      counters: metricsCounter,
      database: {
        users: usersCount,
        lists: listsCount,
        products: productsCount,
        priceObservations: pricesCount,
        receipts: receiptsCount,
        stores: storesCount
      }
    });
  } catch (error) {
    res.status(500).json({ error: 'Erro ao coletar métricas.' });
  }
});

app.post('/api/auth/register', (req, res, next) => {
  try {
    const email = normalizeEmail(req.body.email);
    const password = String(req.body.password || '');
    const privacyConsent = Boolean(req.body.privacyConsent);
    if (!privacyConsent) {
      return res.status(400).json({ error: 'Você deve aceitar a Política de Privacidade e os Termos LGPD para se cadastrar.' });
    }
    if (!/^\S+@\S+\.\S+$/.test(email) || email.length > 254) {
      return res.status(400).json({ error: 'Informe um e-mail válido.' });
    }
    if (password.length < 8 || password.length > 200) {
      return res.status(400).json({ error: 'A senha deve ter entre 8 e 200 caracteres.' });
    }
    const id = randomUUID();
    const salt = randomBytes(16).toString('hex');
    const hash = scryptSync(password, salt, 64).toString('hex');
    const timestamp = now();
    db.prepare('INSERT INTO users(id, email, password_hash, created_at, privacy_consent, consent_at) VALUES (?, ?, ?, ?, 1, ?)')
      .run(id, email, `${salt}:${hash}`, timestamp, timestamp);
    setSessionCookie(res, id);
    res.status(201).json({ user: { id, email } });
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ error: 'Este e-mail já possui cadastro.' });
    next(error);
  }
});

app.post('/api/auth/login', (req, res) => {
  const email = normalizeEmail(req.body.email);
  const password = String(req.body.password || '');
  const user = db.prepare('SELECT id, email, password_hash AS passwordHash FROM users WHERE email = ?').get(email);
  if (!user) return res.status(401).json({ error: 'E-mail ou senha incorretos.' });
  const [salt, expectedHex] = user.passwordHash.split(':');
  const expected = Buffer.from(expectedHex, 'hex');
  const supplied = scryptSync(password, salt, expected.length);
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
    return res.status(401).json({ error: 'E-mail ou senha incorretos.' });
  }
  setSessionCookie(res, user.id);
  res.json({ user: { id: user.id, email: user.email } });
});

app.post('/api/auth/logout', (_req, res) => {
  clearSessionCookie(res);
  res.status(204).end();
});

app.get('/api/auth/me', requireUser, (req, res) => res.json({ user: req.user }));

app.get('/api/bootstrap', requireUser, (req, res) => {
  res.json({ products: getProducts(), lists: getLists(req.user.id), invoices: getReceipts(req.user.id) });
});

app.post('/api/stores/nearby', requireUser, (req, res) => {
  const coordinates = parseCoordinates(req.body.location);
  const radiusMeters = Math.min(5000, Math.max(100, Number(req.body.radiusMeters) || 1000));
  if (!coordinates) return res.status(400).json({ error: 'Localização inválida.' });

  const latitudePadding = radiusMeters / 111000;
  const longitudePadding = Math.min(180, radiusMeters / (111000 * Math.max(0.01, Math.cos(coordinates.latitude * Math.PI / 180))));
  const candidates = db.prepare(`SELECT id, name, latitude, longitude FROM stores
    WHERE latitude BETWEEN ? AND ? AND longitude BETWEEN ? AND ?`)
    .all(
      Math.max(-90, coordinates.latitude - latitudePadding),
      Math.min(90, coordinates.latitude + latitudePadding),
      Math.max(-180, coordinates.longitude - longitudePadding),
      Math.min(180, coordinates.longitude + longitudePadding)
    );
  const stores = candidates
    .map((store) => ({ id: store.id, name: store.name, distanceMeters: Math.round(distanceInMeters(coordinates, store)) }))
    .filter((store) => store.distanceMeters <= radiusMeters)
    .sort((a, b) => a.distanceMeters - b.distanceMeters || a.name.localeCompare(b.name, 'pt-BR'));
  res.json({ radiusMeters, stores });
});

app.delete('/api/account/records', requireUser, (req, res) => {
  const clearUserRecords = db.transaction((userId) => {
    const lists = db.prepare('DELETE FROM shopping_lists WHERE user_id = ?').run(userId).changes;
    const receipts = db.prepare('DELETE FROM receipts WHERE user_id = ?').run(userId).changes;
    const prices = db.prepare("DELETE FROM price_observations WHERE user_id = ? AND source != 'seed'").run(userId).changes;
    db.prepare(`DELETE FROM stores WHERE created_by = ?
      AND NOT EXISTS (SELECT 1 FROM price_observations WHERE store_id = stores.id)`).run(userId);
    db.prepare(`UPDATE stores SET created_by = NULL WHERE created_by = ?`).run(userId);
    return { lists, receipts, prices };
  });
  res.json({ deleted: clearUserRecords(req.user.id) });
});

app.post('/api/lists', requireUser, (req, res) => {
  const userListsCount = db.prepare('SELECT COUNT(*) AS count FROM shopping_lists WHERE user_id = ?').get(req.user.id).count;
  if (userListsCount >= 50) {
    return res.status(400).json({ error: 'Limite máximo de 50 listas de compras por usuário atingido.' });
  }
  const title = String(req.body.title || '').trim().slice(0, 100) || 'Nova lista';
  const id = randomUUID();
  const timestamp = now();
  db.prepare(`INSERT INTO shopping_lists(id, user_id, title, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)`).run(id, req.user.id, title, timestamp, timestamp);
  res.status(201).json({ list: { id, title, rawText: '', updatedAt: timestamp, items: [] } });
});

app.patch('/api/lists/:id', requireUser, (req, res) => {
  const list = db.prepare('SELECT id FROM shopping_lists WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!list) return res.status(404).json({ error: 'Lista não encontrada.' });
  const title = req.body.title === undefined ? undefined : String(req.body.title).trim().slice(0, 100);
  const rawText = req.body.rawText === undefined ? undefined : String(req.body.rawText).slice(0, 5000);
  db.prepare(`UPDATE shopping_lists SET title = COALESCE(?, title), raw_text = COALESCE(?, raw_text), updated_at = ?
    WHERE id = ?`).run(title, rawText, now(), req.params.id);
  res.json({ lists: getLists(req.user.id) });
});

app.delete('/api/lists/:id', requireUser, (req, res) => {
  const result = db.prepare('DELETE FROM shopping_lists WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  if (!result.changes) return res.status(404).json({ error: 'Lista não encontrada.' });
  res.status(204).end();
});

app.post('/api/lists/:id/items', requireUser, (req, res) => {
  const list = db.prepare('SELECT id FROM shopping_lists WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!list) return res.status(404).json({ error: 'Lista não encontrada.' });
  const name = String(req.body.name || '').trim().slice(0, 180);
  const qty = Number(req.body.qty ?? 1);
  const price = Number(req.body.estPrice ?? 0);
  if (!name || !Number.isInteger(qty) || qty < 1 || qty > 999 || !Number.isFinite(price) || price < 0) {
    return res.status(400).json({ error: 'Dados do produto inválidos.' });
  }
  let ean = null;
  if (req.body.ean) {
    ean = db.prepare('SELECT ean FROM products WHERE ean = ?').get(String(req.body.ean))?.ean || null;
  }
  const item = { id: randomUUID(), listId: list.id, name, ean, qty, estPrice: price, checked: false };
  db.prepare(`INSERT INTO shopping_list_items(id, list_id, name, ean, quantity, estimated_price, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(item.id, item.listId, item.name, item.ean, item.qty, item.estPrice, now());
  db.prepare('UPDATE shopping_lists SET updated_at = ? WHERE id = ?').run(now(), list.id);
  res.status(201).json({ item });
});

app.post('/api/lists/:id/items/bulk', requireUser, (req, res) => {
  const list = db.prepare('SELECT id FROM shopping_lists WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!list) return res.status(404).json({ error: 'Lista não encontrada.' });
  if (!Array.isArray(req.body.items) || req.body.items.length > 200) return res.status(400).json({ error: 'Lista de produtos inválida.' });
  const insert = db.prepare(`INSERT INTO shopping_list_items
    (id, list_id, name, ean, quantity, estimated_price, checked, created_at)
    SELECT ?, ?, ?, ?, ?, ?, 0, ? WHERE NOT EXISTS (
      SELECT 1 FROM shopping_list_items WHERE list_id = ? AND lower(name) = lower(?)
    )`);
  const addItems = db.transaction((items) => {
    for (const item of items) {
      const name = String(item.name || '').trim().slice(0, 180);
      const qty = Number(item.qty ?? 1);
      const price = Number(item.estPrice ?? 0);
      if (!name || !Number.isInteger(qty) || qty < 1 || qty > 999 || !Number.isFinite(price) || price < 0) continue;
      const ean = item.ean ? (db.prepare('SELECT ean FROM products WHERE ean = ?').get(String(item.ean))?.ean || null) : null;
      insert.run(randomUUID(), list.id, name, ean, qty, price, now(), list.id, name);
    }
  });
  addItems(req.body.items);
  db.prepare('UPDATE shopping_lists SET updated_at = ? WHERE id = ?').run(now(), list.id);
  res.json({ lists: getLists(req.user.id) });
});

app.patch('/api/lists/:listId/items/:itemId', requireUser, (req, res) => {
  const item = db.prepare(`SELECT i.id, i.list_id AS listId FROM shopping_list_items i
    JOIN shopping_lists l ON l.id = i.list_id WHERE i.id = ? AND i.list_id = ? AND l.user_id = ?`)
    .get(req.params.itemId, req.params.listId, req.user.id);
  if (!item) return res.status(404).json({ error: 'Produto não encontrado na lista.' });
  if (req.body.checked !== undefined && typeof req.body.checked !== 'boolean') return res.status(400).json({ error: 'Estado inválido.' });
  if (req.body.qty !== undefined && (!Number.isInteger(Number(req.body.qty)) || Number(req.body.qty) < 1 || Number(req.body.qty) > 999)) {
    return res.status(400).json({ error: 'Quantidade inválida.' });
  }
  db.prepare(`UPDATE shopping_list_items SET checked = COALESCE(?, checked), quantity = COALESCE(?, quantity)
    WHERE id = ?`).run(req.body.checked === undefined ? null : Number(req.body.checked), req.body.qty ?? null, item.id);
  db.prepare('UPDATE shopping_lists SET updated_at = ? WHERE id = ?').run(now(), item.listId);
  res.json({ lists: getLists(req.user.id) });
});

app.delete('/api/lists/:listId/items/:itemId', requireUser, (req, res) => {
  const result = db.prepare(`DELETE FROM shopping_list_items WHERE id = ? AND list_id = ? AND list_id IN
    (SELECT id FROM shopping_lists WHERE user_id = ?)`)
    .run(req.params.itemId, req.params.listId, req.user.id);
  if (!result.changes) return res.status(404).json({ error: 'Produto não encontrado na lista.' });
  db.prepare('UPDATE shopping_lists SET updated_at = ? WHERE id = ?').run(now(), req.params.listId);
  res.status(204).end();
});

app.delete('/api/lists/:id/items', requireUser, (req, res) => {
  const list = db.prepare('SELECT id FROM shopping_lists WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!list) return res.status(404).json({ error: 'Lista não encontrada.' });
  db.prepare('DELETE FROM shopping_list_items WHERE list_id = ?').run(list.id);
  db.prepare('UPDATE shopping_lists SET updated_at = ? WHERE id = ?').run(now(), list.id);
  res.status(204).end();
});

app.post('/api/scans/barcode', requireUser, (req, res) => {
  try {
    const ean = ensureProduct(req.body);
    recordPrice({ ean, userId: req.user.id, store: req.body.store, location: req.body.location, price: req.body.price, source: 'barcode' });
    res.status(201).json({ product: { ...db.prepare('SELECT ean, name, category, unit FROM products WHERE ean = ?').get(ean), history: getProductHistory(ean) } });
  } catch (error) {
    res.status(error.status || 400).json({ error: error.message });
  }
});

app.post('/api/scans/nfce/pdf', requireUser, async (req, res) => {
  const encodedPdf = String(req.body.pdfBase64 || '');
  if (!encodedPdf || encodedPdf.length > 1_900_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encodedPdf)) {
    return res.status(400).json({ error: 'Envie um arquivo PDF válido de até 1,4 MB.' });
  }

  const pdf = Buffer.from(encodedPdf, 'base64');
  if (pdf.length > 1_400_000 || pdf.subarray(0, 5).toString() !== '%PDF-') {
    return res.status(400).json({ error: 'O arquivo enviado não é um PDF válido ou excede 1,4 MB.' });
  }

  let tempDirectory;
  try {
    tempDirectory = await mkdtemp(resolve(tmpdir(), 'smartcart-nfce-'));
    const pdfPath = resolve(tempDirectory, 'receipt.pdf');
    await writeFile(pdfPath, pdf, { mode: 0o600 });
    const { stdout } = await execFileAsync('python3', [resolve(here, 'parse_nfce_pdf.py'), pdfPath], {
      timeout: 20_000,
      maxBuffer: 2 * 1024 * 1024
    });
    const preview = JSON.parse(stdout);
    if (preview.error) return res.status(422).json({ error: preview.error });
    res.json({ preview });
  } catch (error) {
    console.error('NFC-e PDF parsing failed:', error.message);
    res.status(500).json({ error: 'Não foi possível processar o PDF. Verifique se o Python e as dependências do servidor estão instalados.' });
  } finally {
    if (tempDirectory) await rm(tempDirectory, { recursive: true, force: true }).catch(() => {});
  }
});

app.post('/api/scans/nfce', requireUser, (req, res) => {
  const { id: externalId, store, date, items } = req.body;
  if (!externalId || !String(store || '').trim() || !Array.isArray(items) || !items.length || items.length > 500) {
    return res.status(400).json({ error: 'Dados da NFC-e inválidos.' });
  }
  const receiptId = randomUUID();
  const receiptDate = /^\d{4}-\d{2}-\d{2}$/.test(String(date)) ? String(date) : now().slice(0, 10);
  const calculatedTotal = items.reduce((sum, item) => sum + Number(item.price) * Number(item.qty), 0);
  const submittedTotal = Number(req.body.total);
  const receiptTotal = Number.isFinite(submittedTotal) && submittedTotal > 0 ? submittedTotal : calculatedTotal;
  const discount = Number(req.body.discount ?? 0);
  if (!Number.isFinite(receiptTotal) || receiptTotal <= 0) return res.status(400).json({ error: 'Total da NFC-e inválido.' });
  if (!Number.isFinite(discount) || discount < 0) return res.status(400).json({ error: 'Desconto da NFC-e inválido.' });

  try {
    const saveReceipt = db.transaction(() => {
      db.prepare(`INSERT INTO receipts(id, user_id, external_id, store, receipt_date, total, discount_amount, saved_amount)
        VALUES (?, ?, ?, ?, ?, ?, ?, 0)`).run(receiptId, req.user.id, String(externalId).slice(0, 120), String(store).trim().slice(0, 120), receiptDate, receiptTotal, discount);
      const addItem = db.prepare(`INSERT INTO receipt_items(receipt_id, product_ean, name, quantity, unit_price, item_code, unit)
        VALUES (?, ?, ?, ?, ?, ?, ?)`);
      for (const item of items) {
        const qty = Number(item.qty);
        const price = validatePositivePrice(item.price);
        if (!Number.isFinite(qty) || qty <= 0 || qty > 9999 || !price) throw Object.assign(new Error('Item da NFC-e inválido.'), { status: 400 });
        const name = String(item.name || '').trim().slice(0, 180);
        if (!name) throw Object.assign(new Error('Produto da NFC-e sem descrição.'), { status: 400 });
        let ean = null;
        if (item.ean) ean = ensureProduct({ ean: item.ean, name, category: item.category, unit: item.unit });
        addItem.run(receiptId, ean, name, qty, price, item.code ? String(item.code).slice(0, 40) : null,
          item.unit ? String(item.unit).slice(0, 12) : null);
        if (ean) recordPrice({ ean, userId: req.user.id, store, location: req.body.location, price, source: 'nfce', observedAt: `${receiptDate}T12:00:00.000Z` });
      }
    });
    saveReceipt();
    res.status(201).json({ invoice: getReceipts(req.user.id).find((receipt) => receipt.externalId === String(externalId)) });
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ error: 'Esta NFC-e já foi importada.' });
    res.status(error.status || 400).json({ error: error.message });
  }
});

app.post('/api/receipts/checkout', requireUser, (req, res) => {
  const id = String(req.body.id || '').slice(0, 120);
  const store = String(req.body.store || '').trim().slice(0, 120);
  const items = req.body.items;
  if (!id || !store || !Array.isArray(items) || !items.length) return res.status(400).json({ error: 'Compra inválida.' });
  const result = db.transaction(() => {
    const date = now().slice(0, 10);
    const total = items.reduce((sum, item) => sum + Number(item.price) * Number(item.qty), 0);
    if (!Number.isFinite(total) || total <= 0) throw Object.assign(new Error('Total inválido.'), { status: 400 });
    db.prepare(`INSERT INTO receipts(id, user_id, external_id, store, receipt_date, total, saved_amount)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(randomUUID(), req.user.id, id, store, date, total, Number(req.body.savedAmount) || 0);
    const addItem = db.prepare(`INSERT INTO receipt_items(receipt_id, product_ean, name, quantity, unit_price)
      VALUES (?, ?, ?, ?, ?)`);
    for (const item of items) {
      const qty = Number(item.qty);
      const price = validatePositivePrice(item.price);
      if (!item.name || !Number.isInteger(qty) || qty < 1 || !price) throw Object.assign(new Error('Item da compra inválido.'), { status: 400 });
      const productEan = item.ean
        ? ensureProduct({ ean: item.ean, name: item.name, category: item.category, unit: item.unit })
        : null;
      addItem.run(db.prepare('SELECT id FROM receipts WHERE user_id = ? AND external_id = ?').get(req.user.id, id).id,
        productEan, String(item.name).slice(0, 180), qty, price);
      if (productEan) recordPrice({ ean: productEan, userId: req.user.id, store, location: req.body.location, price, source: 'checkout' });
    }
  });
  try {
    result();
    res.status(201).json({ invoices: getReceipts(req.user.id) });
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ error: 'Esta compra já foi salva.' });
    res.status(error.status || 400).json({ error: error.message });
  }
});

app.post('/api/nearby-prices', requireUser, (req, res) => {
  const coordinates = parseCoordinates(req.body.location);
  const radiusMeters = Math.min(50000, Math.max(250, Number(req.body.radiusMeters) || 5000));
  const list = db.prepare('SELECT id FROM shopping_lists WHERE id = ? AND user_id = ?')
    .get(String(req.body.listId || ''), req.user.id);
  if (!coordinates) return res.status(400).json({ error: 'Localização inválida.' });
  if (!list) return res.status(404).json({ error: 'Lista não encontrada.' });

  const listItems = db.prepare(`SELECT id, name, ean, quantity AS qty
    FROM shopping_list_items WHERE list_id = ? ORDER BY created_at, rowid`).all(list.id);
  if (!listItems.length) return res.status(400).json({ error: 'Adicione produtos à lista antes de comparar.' });

  const latitudePadding = radiusMeters / 111000;
  const longitudePadding = Math.min(180, radiusMeters / (111000 * Math.max(0.01, Math.cos(coordinates.latitude * Math.PI / 180))));
  const nearbyStoreCandidates = db.prepare(`SELECT id, name, latitude, longitude FROM stores
    WHERE latitude BETWEEN ? AND ? AND longitude BETWEEN ? AND ?`)
    .all(
      Math.max(-90, coordinates.latitude - latitudePadding),
      Math.min(90, coordinates.latitude + latitudePadding),
      Math.max(-180, coordinates.longitude - longitudePadding),
      Math.min(180, coordinates.longitude + longitudePadding)
    );
  const nearbyStores = nearbyStoreCandidates.map((store) => ({
    ...store,
    distanceMeters: Math.round(distanceInMeters(coordinates, store))
  })).filter((store) => store.distanceMeters <= radiusMeters);

  const recentPrices = db.prepare(`WITH observations AS (
      SELECT product_ean, price, observed_at,
        COUNT(*) OVER (PARTITION BY product_ean) AS sample_count,
        ROW_NUMBER() OVER (PARTITION BY product_ean ORDER BY observed_at DESC, id DESC) AS row_number
      FROM price_observations
      WHERE store_id = ? AND observed_at >= ? AND source != 'seed'
    )
    SELECT product_ean AS ean, price, observed_at AS observedAt, sample_count AS sampleCount
    FROM observations WHERE row_number = 1`);

  const stores = nearbyStores.map((store) => {
    const prices = new Map(recentPrices.all(store.id, new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString())
      .map((entry) => [entry.ean, entry]));
    const items = listItems.map((item) => {
      const observation = item.ean ? prices.get(item.ean) : null;
      return {
        name: item.name,
        qty: item.qty,
        unitPrice: observation?.price ?? null,
        subtotal: observation ? observation.price * item.qty : null,
        latestObservedAt: observation?.observedAt ?? null,
        sampleCount: observation?.sampleCount ?? 0,
        available: Boolean(observation)
      };
    });
    const availableItems = items.filter((item) => item.available);
    if (!availableItems.length) return null;
    return {
      id: store.id,
      name: store.name,
      distanceMeters: store.distanceMeters,
      matchedItems: availableItems.length,
      totalItems: items.length,
      coveragePercent: Math.round(availableItems.length / items.length * 100),
      knownSubtotal: availableItems.reduce((sum, item) => sum + item.subtotal, 0),
      missingItems: items.filter((item) => !item.available).map((item) => item.name),
      items
    };
  }).filter(Boolean).sort((a, b) => b.coveragePercent - a.coveragePercent
    || a.knownSubtotal - b.knownSubtotal || a.distanceMeters - b.distanceMeters);

  res.json({ radiusMeters, freshnessDays: 30, stores });
});

app.get('/api/products/:ean/prices', requireUser, (req, res) => {
  const history = getProductHistory(req.params.ean);
  if (!history.length) return res.status(404).json({ error: 'Produto sem histórico de preços.' });
  const prices = history.map((entry) => entry.price);
  res.json({
    ean: req.params.ean,
    count: prices.length,
    min: Math.min(...prices),
    max: Math.max(...prices),
    average: prices.reduce((sum, price) => sum + price, 0) / prices.length,
    history
  });
});

app.use((error, req, res, _next) => {
  metricsCounter.errors++;
  console.error(JSON.stringify({
    timestamp: new Date().toISOString(),
    level: 'ERROR',
    message: error.message,
    stack: error.stack,
    url: req.originalUrl,
    method: req.method
  }));
  res.status(500).json({ error: 'Erro interno do servidor.' });
});

export { app, db };

if (process.env.NODE_ENV !== 'test') {
  const port = Number(process.env.PORT || 3001);
  const host = process.env.HOST || '127.0.0.1';
  app.listen(port, host, () => {
    console.log(`SmartCart API disponível em http://${host}:${port}`);
    console.log(`SQLite: ${databasePath}`);
  });
}
