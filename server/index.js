import { interpretShoppingPrompt } from './aiAssistant.js';
import express from 'express';
import { existsSync, mkdirSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { randomBytes, randomUUID, scryptSync, timingSafeEqual, createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import pg from 'pg';
import {
  INITIAL_PRODUCTS_DB
} from '../src/data/mockData.js';

const here = dirname(fileURLToPath(import.meta.url));
const execFileAsync = promisify(execFile);
const databasePath = resolve(process.env.DATABASE_PATH || `${here}/data/smartcart.sqlite`);
const databaseUrl = String(process.env.DATABASE_URL || '').trim();
const usePostgres = databaseUrl.length > 0;

let sqlite = null;
let pool = null;

/**
 * Converte os placeholders `?` (dialeto SQLite) para `$1, $2...` (dialeto PostgreSQL).
 */
function toPostgresPlaceholders(sql) {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
}

const isReadStatement = (sql) => /^\s*(select|with|pragma)\b/i.test(sql);

/**
 * Executa uma query no driver ativo. Em PostgreSQL usa o pool ou o client de uma transação.
 * Retorna sempre `{ rows, rowCount }`, mantendo uma interface única para os dois bancos.
 */
async function executeOn(client, sql, params = []) {
  if (usePostgres) {
    const runner = client || pool;
    const result = await runner.query(toPostgresPlaceholders(sql), params);
    return { rows: result.rows, rowCount: result.rowCount ?? 0 };
  }

  const statement = sqlite.prepare(sql);
  if (isReadStatement(sql)) {
    const rows = statement.all(...params);
    return { rows, rowCount: rows.length };
  }
  const info = statement.run(...params);
  return { rows: [], rowCount: info.changes };
}

function createExecutor(client = null) {
  return {
    query: (sql, params) => executeOn(client, sql, params),
    all: async (sql, params) => (await executeOn(client, sql, params)).rows,
    get: async (sql, params) => (await executeOn(client, sql, params)).rows[0],
    run: (sql, params) => executeOn(client, sql, params)
  };
}

const db = {
  ...createExecutor(),
  async transaction(callback) {
    if (usePostgres) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await callback(createExecutor(client));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }

    sqlite.exec('BEGIN IMMEDIATE');
    try {
      const result = await callback(createExecutor());
      sqlite.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        sqlite.exec('ROLLBACK');
      } catch {}
      throw error;
    }
  },
  async close() {
    if (usePostgres) {
      await pool.end();
      return;
    }
    if (sqlite) sqlite.close();
  }
};

const isUniqueViolation = (error) => error?.code === 'SQLITE_CONSTRAINT_UNIQUE'
  || error?.code === 'SQLITE_CONSTRAINT_PRIMARYKEY'
  || error?.code === '23505';

async function initializeSchema() {
  const serialId = usePostgres ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY';
  const realType = usePostgres ? 'DOUBLE PRECISION' : 'REAL';

  const schema = `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users(LOWER(email));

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
    latitude ${realType} NOT NULL CHECK (latitude >= -90 AND latitude <= 90),
    longitude ${realType} NOT NULL CHECK (longitude >= -180 AND longitude <= 180),
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_stores_normalized_name ON stores(normalized_name);

  CREATE TABLE IF NOT EXISTS price_observations (
    id ${serialId},
    product_ean TEXT NOT NULL REFERENCES products(ean),
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    store_id TEXT REFERENCES stores(id) ON DELETE SET NULL,
    store TEXT NOT NULL,
    price ${realType} NOT NULL CHECK (price > 0),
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
    estimated_price ${realType} NOT NULL DEFAULT 0 CHECK (estimated_price >= 0),
    checked INTEGER NOT NULL DEFAULT 0 CHECK (checked IN (0, 1)),
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS receipts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    external_id TEXT NOT NULL,
    store TEXT NOT NULL,
    receipt_date TEXT NOT NULL,
    total ${realType} NOT NULL CHECK (total >= 0),
    discount_amount ${realType} NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
    saved_amount ${realType} NOT NULL DEFAULT 0,
    UNIQUE(user_id, external_id)
  );
  CREATE INDEX IF NOT EXISTS idx_receipts_user_date ON receipts(user_id, receipt_date DESC);

  CREATE TABLE IF NOT EXISTS receipt_items (
    id ${serialId},
    receipt_id TEXT NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
    product_ean TEXT REFERENCES products(ean),
    name TEXT NOT NULL,
    quantity ${realType} NOT NULL CHECK (quantity > 0),
    unit_price ${realType} NOT NULL CHECK (unit_price > 0),
    unit TEXT
  );
  `;

  if (usePostgres) {
    await db.run(schema);
  } else {
    sqlite.exec(schema);
  }
}

async function ensureColumn(table, column, definition) {
  if (usePostgres) {
    await db.run(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${column} ${definition}`);
    return;
  }
  const columns = sqlite.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((entry) => entry.name === column)) {
    sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

async function runMigrations() {
  const realType = usePostgres ? 'DOUBLE PRECISION' : 'REAL';
  await ensureColumn('receipt_items', 'item_code', 'TEXT');
  await ensureColumn('receipt_items', 'unit', 'TEXT');
  await ensureColumn('receipts', 'discount_amount', `${realType} NOT NULL DEFAULT 0`);
  await ensureColumn('price_observations', 'store_id', 'TEXT REFERENCES stores(id) ON DELETE SET NULL');
  await db.run('CREATE INDEX IF NOT EXISTS idx_prices_store_product_date ON price_observations(store_id, product_ean, observed_at DESC)');
  await ensureColumn('users', 'privacy_consent', 'INTEGER NOT NULL DEFAULT 0');
  await ensureColumn('users', 'consent_at', 'TEXT');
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

async function requireUser(req, res, next) {
  try {
    const cookieHeader = req.headers.cookie || '';
    const token = cookieHeader.split(';').map((part) => part.trim())
      .find((part) => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
    const session = readSession(token);
    if (!session) return res.status(401).json({ error: 'Faça login para continuar.' });
    const user = await db.get('SELECT id, email FROM users WHERE id = ?', [session.userId]);
    if (!user) return res.status(401).json({ error: 'Sessão inválida.' });
    req.user = user;
    next();
  } catch (error) {
    next(error);
  }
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

async function findOrCreateStore(executor, storeName, location, userId) {
  const coordinates = parseCoordinates(location);
  const normalizedName = normalizeStoreName(storeName);
  if (!coordinates || !normalizedName) return null;

  const candidates = await executor.all(
    'SELECT id, name, latitude, longitude FROM stores WHERE normalized_name = ?',
    [normalizedName]
  );
  const nearest = candidates
    .map((store) => ({ store, distance: distanceInMeters(coordinates, store) }))
    .filter((candidate) => candidate.distance <= 300)
    .sort((a, b) => a.distance - b.distance)[0];

  if (nearest) {
    await executor.run('UPDATE stores SET last_seen_at = ? WHERE id = ?', [now(), nearest.store.id]);
    return nearest.store.id;
  }

  const id = randomUUID();
  const timestamp = now();
  await executor.run(`INSERT INTO stores(id, name, normalized_name, latitude, longitude, created_by, created_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [
    id, String(storeName).trim().slice(0, 120), normalizedName,
    coordinates.latitude, coordinates.longitude, userId, timestamp, timestamp
  ]);
  return id;
}

async function ensureProduct(executor, { ean, name, category = 'Geral', unit = 'un' }) {
  const normalizedEan = String(ean || '').trim();
  const normalizedName = String(name || '').trim();
  if (!normalizedEan || normalizedEan.length > 32 || !normalizedName || normalizedName.length > 180) {
    throw Object.assign(new Error('Produto ou EAN inválido.'), { status: 400 });
  }
  await executor.run(`INSERT INTO products(ean, name, category, unit, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(ean) DO UPDATE SET name = excluded.name`, [
    normalizedEan, normalizedName, String(category).slice(0, 80), String(unit).slice(0, 20), now()
  ]);
  return normalizedEan;
}

async function recordPrice(executor, { ean, userId = null, store, location, price, source, observedAt = now() }) {
  const normalizedStore = String(store || '').trim();
  const validPrice = validatePositivePrice(price);
  if (!normalizedStore || normalizedStore.length > 120 || !validPrice) {
    throw Object.assign(new Error('Mercado e preço válido são obrigatórios.'), { status: 400 });
  }
  const storeId = await findOrCreateStore(executor, normalizedStore, location, userId);
  await executor.run(`INSERT INTO price_observations
    (product_ean, user_id, store_id, store, price, source, observed_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  [ean, userId, storeId, normalizedStore, validPrice, source, observedAt]);
}

async function getProductHistory(executor, ean) {
  const rows = await executor.all(`SELECT store, price, observed_at AS date, source
    FROM price_observations WHERE product_ean = ? AND source != 'seed' ORDER BY observed_at ASC, id ASC`, [ean]);
  return rows.map((row) => ({ store: row.store, price: row.price, date: row.date.slice(0, 10), source: row.source }));
}

async function getProducts(executor) {
  const products = await executor.all('SELECT ean, name, category, unit FROM products ORDER BY name ASC');
  return Promise.all(products.map(async (product) => ({
    ...product,
    history: await getProductHistory(executor, product.ean)
  })));
}

async function getLists(executor, userId) {
  const lists = await executor.all(`SELECT id, title, raw_text AS "rawText", updated_at AS "updatedAt"
    FROM shopping_lists WHERE user_id = ? ORDER BY updated_at DESC`, [userId]);
  return Promise.all(lists.map(async (list) => {
    const items = await executor.all(`SELECT id, name, ean, quantity AS qty,
      estimated_price AS "estPrice", checked FROM shopping_list_items WHERE list_id = ? ORDER BY created_at, id`, [list.id]);
    return {
      ...list,
      items: items.map((item) => ({ ...item, checked: Boolean(item.checked) }))
    };
  }));
}

async function getReceipts(executor, userId) {
  const receipts = await executor.all(`SELECT id, external_id AS "externalId", store,
    receipt_date AS date, total, discount_amount AS discount, saved_amount AS "savedAmount"
    FROM receipts WHERE user_id = ? ORDER BY receipt_date DESC, id DESC`, [userId]);
  return Promise.all(receipts.map(async (receipt) => {
    const items = await executor.all(`SELECT name, item_code AS code, unit, quantity AS qty, unit_price AS price
      FROM receipt_items WHERE receipt_id = ? ORDER BY id`, [receipt.id]);
    return { ...receipt, id: receipt.externalId, items };
  }));
}

// Catálogo e preços de demonstração para que o protótipo funcione no primeiro acesso.
async function seedDatabase() {
  const insertProduct = usePostgres
    ? `INSERT INTO products(ean, name, category, unit, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(ean) DO NOTHING`
    : `INSERT OR IGNORE INTO products(ean, name, category, unit, created_at) VALUES (?, ?, ?, ?, ?)`;

  await db.transaction(async (tx) => {
    for (const product of INITIAL_PRODUCTS_DB) {
      await tx.run(insertProduct, [product.ean, product.name, product.category, product.unit, now()]);
      for (const observation of product.history) {
        const existing = await tx.get(`SELECT 1 AS found FROM price_observations
          WHERE product_ean = ? AND store = ? AND price = ? AND source = 'seed' LIMIT 1`,
        [product.ean, observation.store, observation.price]);
        if (existing) continue;
        await tx.run(`INSERT INTO price_observations(product_ean, store, price, source, observed_at)
          VALUES (?, ?, ?, 'seed', ?)`,
        [product.ean, observation.store, observation.price, `${observation.date}T12:00:00.000Z`]);
      }
    }
  });
}

async function initializeDatabase() {
  if (usePostgres) {
    pool = new pg.Pool({
      connectionString: databaseUrl,
      ssl: { rejectUnauthorized: false }
    });
    pool.on('error', (error) => {
      console.error('PostgreSQL pool error:', error.message);
    });
    await pool.query('SELECT 1');
  } else {
    mkdirSync(dirname(databasePath), { recursive: true });
    const { default: Database } = await import('better-sqlite3');
    sqlite = new Database(databasePath);
    sqlite.pragma('journal_mode = WAL');
    sqlite.pragma('foreign_keys = ON');
  }

  await initializeSchema();
  await runMigrations();
  await seedDatabase();

  console.log(usePostgres ? 'PostgreSQL (Neon): conectado' : `SQLite: ${databasePath}`);
}

await initializeDatabase();

app.get('/api/health', (_req, res) => res.json({ status: 'ok', database: usePostgres ? 'postgres' : 'sqlite' }));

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

app.get('/api/metrics', requireUser, async (_req, res) => {
  try {
    const usersCount = await db.get('SELECT COUNT(*) AS count FROM users');
    const listsCount = await db.get('SELECT COUNT(*) AS count FROM shopping_lists');
    const productsCount = await db.get('SELECT COUNT(*) AS count FROM products');
    const pricesCount = await db.get('SELECT COUNT(*) AS count FROM price_observations');
    const receiptsCount = await db.get('SELECT COUNT(*) AS count FROM receipts');
    const storesCount = await db.get('SELECT COUNT(*) AS count FROM stores');

    res.json({
      uptimeSeconds: Math.round(process.uptime()),
      memoryUsage: process.memoryUsage(),
      counters: metricsCounter,
      database: {
        users: Number(usersCount.count),
        lists: Number(listsCount.count),
        products: Number(productsCount.count),
        priceObservations: Number(pricesCount.count),
        receipts: Number(receiptsCount.count),
        stores: Number(storesCount.count)
      }
    });
  } catch (error) {
    res.status(500).json({ error: 'Erro ao coletar métricas.' });
  }
});

app.post('/api/auth/register', async (req, res, next) => {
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
    await db.run('INSERT INTO users(id, email, password_hash, created_at, privacy_consent, consent_at) VALUES (?, ?, ?, ?, 1, ?)',
      [id, email, `${salt}:${hash}`, timestamp, timestamp]);
    setSessionCookie(res, id);
    res.status(201).json({ user: { id, email } });
  } catch (error) {
    if (isUniqueViolation(error)) return res.status(409).json({ error: 'Este e-mail já possui cadastro.' });
    next(error);
  }
});

app.post('/api/auth/login', async (req, res, next) => {
  try {
    const email = normalizeEmail(req.body.email);
    const password = String(req.body.password || '');
    const user = await db.get('SELECT id, email, password_hash AS "passwordHash" FROM users WHERE LOWER(email) = LOWER(?)', [email]);
    if (!user) return res.status(401).json({ error: 'E-mail ou senha incorretos.' });
    const [salt, expectedHex] = user.passwordHash.split(':');
    const expected = Buffer.from(expectedHex, 'hex');
    const supplied = scryptSync(password, salt, expected.length);
    if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
      return res.status(401).json({ error: 'E-mail ou senha incorretos.' });
    }
    setSessionCookie(res, user.id);
    res.json({ user: { id: user.id, email: user.email } });
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/logout', (_req, res) => {
  clearSessionCookie(res);
  res.status(204).end();
});

app.get('/api/auth/me', requireUser, (req, res) => res.json({ user: req.user }));

app.get('/api/bootstrap', requireUser, async (req, res) => {
  const [products, lists, invoices] = await Promise.all([
    getProducts(db),
    getLists(db, req.user.id),
    getReceipts(db, req.user.id)
  ]);
  res.json({ products, lists, invoices });
});

app.post('/api/stores/nearby', requireUser, async (req, res) => {
  const coordinates = parseCoordinates(req.body.location);
  const radiusMeters = Math.min(5000, Math.max(100, Number(req.body.radiusMeters) || 1000));
  if (!coordinates) return res.status(400).json({ error: 'Localização inválida.' });

  const latitudePadding = radiusMeters / 111000;
  const longitudePadding = Math.min(180, radiusMeters / (111000 * Math.max(0.01, Math.cos(coordinates.latitude * Math.PI / 180))));
  const candidates = await db.all(`SELECT id, name, latitude, longitude FROM stores
    WHERE latitude BETWEEN ? AND ? AND longitude BETWEEN ? AND ?`, [
    Math.max(-90, coordinates.latitude - latitudePadding),
    Math.min(90, coordinates.latitude + latitudePadding),
    Math.max(-180, coordinates.longitude - longitudePadding),
    Math.min(180, coordinates.longitude + longitudePadding)
  ]);
  const stores = candidates
    .map((store) => ({ id: store.id, name: store.name, distanceMeters: Math.round(distanceInMeters(coordinates, store)) }))
    .filter((store) => store.distanceMeters <= radiusMeters)
    .sort((a, b) => a.distanceMeters - b.distanceMeters || a.name.localeCompare(b.name, 'pt-BR'));
  res.json({ radiusMeters, stores });
});

app.delete('/api/account/records', requireUser, async (req, res) => {
  const deleted = await db.transaction(async (tx) => {
    const lists = (await tx.run('DELETE FROM shopping_lists WHERE user_id = ?', [req.user.id])).rowCount;
    const receipts = (await tx.run('DELETE FROM receipts WHERE user_id = ?', [req.user.id])).rowCount;
    const prices = (await tx.run("DELETE FROM price_observations WHERE user_id = ? AND source != 'seed'", [req.user.id])).rowCount;
    await tx.run(`DELETE FROM stores WHERE created_by = ?
      AND id NOT IN (SELECT store_id FROM price_observations WHERE store_id IS NOT NULL)`, [req.user.id]);
    await tx.run('UPDATE stores SET created_by = NULL WHERE created_by = ?', [req.user.id]);
    return { lists, receipts, prices };
  });
  res.json({ deleted });
});

app.post('/api/lists', requireUser, async (req, res) => {
  const userListsCount = Number((await db.get('SELECT COUNT(*) AS count FROM shopping_lists WHERE user_id = ?', [req.user.id])).count);
  if (userListsCount >= 50) {
    return res.status(400).json({ error: 'Limite máximo de 50 listas de compras por usuário atingido.' });
  }
  const title = String(req.body.title || '').trim().slice(0, 100) || 'Nova lista';
  const id = randomUUID();
  const timestamp = now();
  await db.run(`INSERT INTO shopping_lists(id, user_id, title, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)`, [id, req.user.id, title, timestamp, timestamp]);
  res.status(201).json({ list: { id, title, rawText: '', updatedAt: timestamp, items: [] } });
});

app.patch('/api/lists/:id', requireUser, async (req, res) => {
  const list = await db.get('SELECT id FROM shopping_lists WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!list) return res.status(404).json({ error: 'Lista não encontrada.' });
  const title = req.body.title === undefined ? null : String(req.body.title).trim().slice(0, 100);
  const rawText = req.body.rawText === undefined ? null : String(req.body.rawText).slice(0, 5000);
  await db.run(`UPDATE shopping_lists SET title = COALESCE(?, title), raw_text = COALESCE(?, raw_text), updated_at = ?
    WHERE id = ?`, [title, rawText, now(), req.params.id]);
  res.json({ lists: await getLists(db, req.user.id) });
});

app.delete('/api/lists/:id', requireUser, async (req, res) => {
  const result = await db.run('DELETE FROM shopping_lists WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!result.rowCount) return res.status(404).json({ error: 'Lista não encontrada.' });
  res.status(204).end();
});

app.post('/api/lists/:id/items', requireUser, async (req, res) => {
  const list = await db.get('SELECT id FROM shopping_lists WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!list) return res.status(404).json({ error: 'Lista não encontrada.' });
  const name = String(req.body.name || '').trim().slice(0, 180);
  const qty = Number(req.body.qty ?? 1);
  const price = Number(req.body.estPrice ?? 0);
  if (!name || !Number.isInteger(qty) || qty < 1 || qty > 999 || !Number.isFinite(price) || price < 0) {
    return res.status(400).json({ error: 'Dados do produto inválidos.' });
  }
  let ean = null;
  if (req.body.ean) {
    ean = (await db.get('SELECT ean FROM products WHERE ean = ?', [String(req.body.ean)]))?.ean || null;
  }
  const item = { id: randomUUID(), listId: list.id, name, ean, qty, estPrice: price, checked: false };
  await db.run(`INSERT INTO shopping_list_items(id, list_id, name, ean, quantity, estimated_price, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`, [item.id, item.listId, item.name, item.ean, item.qty, item.estPrice, now()]);
  await db.run('UPDATE shopping_lists SET updated_at = ? WHERE id = ?', [now(), list.id]);
  res.status(201).json({ item });
});

app.post('/api/lists/:id/items/bulk', requireUser, async (req, res) => {
  const list = await db.get('SELECT id FROM shopping_lists WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!list) return res.status(404).json({ error: 'Lista não encontrada.' });
  if (!Array.isArray(req.body.items) || req.body.items.length > 200) return res.status(400).json({ error: 'Lista de produtos inválida.' });

  await db.transaction(async (tx) => {
    for (const item of req.body.items) {
      const name = String(item.name || '').trim().slice(0, 180);
      const qty = Number(item.qty ?? 1);
      const price = Number(item.estPrice ?? 0);
      if (!name || !Number.isInteger(qty) || qty < 1 || qty > 999 || !Number.isFinite(price) || price < 0) continue;
      const existing = await tx.get(`SELECT 1 AS found FROM shopping_list_items
        WHERE list_id = ? AND LOWER(name) = LOWER(?) LIMIT 1`, [list.id, name]);
      if (existing) continue;
      const ean = item.ean
        ? (await tx.get('SELECT ean FROM products WHERE ean = ?', [String(item.ean)]))?.ean || null
        : null;
      await tx.run(`INSERT INTO shopping_list_items
        (id, list_id, name, ean, quantity, estimated_price, checked, created_at)
        VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
      [randomUUID(), list.id, name, ean, qty, price, now()]);
    }
  });
  await db.run('UPDATE shopping_lists SET updated_at = ? WHERE id = ?', [now(), list.id]);
  res.json({ lists: await getLists(db, req.user.id) });
});

app.patch('/api/lists/:listId/items/:itemId', requireUser, async (req, res) => {
  const item = await db.get(`SELECT i.id, i.list_id AS "listId" FROM shopping_list_items i
    JOIN shopping_lists l ON l.id = i.list_id WHERE i.id = ? AND i.list_id = ? AND l.user_id = ?`,
  [req.params.itemId, req.params.listId, req.user.id]);
  if (!item) return res.status(404).json({ error: 'Produto não encontrado na lista.' });
  if (req.body.checked !== undefined && typeof req.body.checked !== 'boolean') return res.status(400).json({ error: 'Estado inválido.' });
  if (req.body.qty !== undefined && (!Number.isInteger(Number(req.body.qty)) || Number(req.body.qty) < 1 || Number(req.body.qty) > 999)) {
    return res.status(400).json({ error: 'Quantidade inválida.' });
  }
  await db.run(`UPDATE shopping_list_items SET checked = COALESCE(?, checked), quantity = COALESCE(?, quantity)
    WHERE id = ?`, [req.body.checked === undefined ? null : Number(req.body.checked), req.body.qty ?? null, item.id]);
  await db.run('UPDATE shopping_lists SET updated_at = ? WHERE id = ?', [now(), item.listId]);
  res.json({ lists: await getLists(db, req.user.id) });
});

app.delete('/api/lists/:listId/items/:itemId', requireUser, async (req, res) => {
  const result = await db.run(`DELETE FROM shopping_list_items WHERE id = ? AND list_id = ? AND list_id IN
    (SELECT id FROM shopping_lists WHERE user_id = ?)`,
  [req.params.itemId, req.params.listId, req.user.id]);
  if (!result.rowCount) return res.status(404).json({ error: 'Produto não encontrado na lista.' });
  await db.run('UPDATE shopping_lists SET updated_at = ? WHERE id = ?', [now(), req.params.listId]);
  res.status(204).end();
});

app.delete('/api/lists/:id/items', requireUser, async (req, res) => {
  const list = await db.get('SELECT id FROM shopping_lists WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!list) return res.status(404).json({ error: 'Lista não encontrada.' });
  await db.run('DELETE FROM shopping_list_items WHERE list_id = ?', [list.id]);
  await db.run('UPDATE shopping_lists SET updated_at = ? WHERE id = ?', [now(), list.id]);
  res.status(204).end();
});

app.post('/api/scans/barcode', requireUser, async (req, res) => {
  try {
    const ean = await ensureProduct(db, req.body);
    await recordPrice(db, { ean, userId: req.user.id, store: req.body.store, location: req.body.location, price: req.body.price, source: 'barcode' });
    const product = await db.get('SELECT ean, name, category, unit FROM products WHERE ean = ?', [ean]);
    res.status(201).json({ product: { ...product, history: await getProductHistory(db, ean) } });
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

app.post('/api/scans/nfce', requireUser, async (req, res) => {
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
    await db.transaction(async (tx) => {
      await tx.run(`INSERT INTO receipts(id, user_id, external_id, store, receipt_date, total, discount_amount, saved_amount)
        VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
      [receiptId, req.user.id, String(externalId).slice(0, 120), String(store).trim().slice(0, 120), receiptDate, receiptTotal, discount]);
      for (const item of items) {
        const qty = Number(item.qty);
        const price = validatePositivePrice(item.price);
        if (!Number.isFinite(qty) || qty <= 0 || qty > 9999 || !price) throw Object.assign(new Error('Item da NFC-e inválido.'), { status: 400 });
        const name = String(item.name || '').trim().slice(0, 180);
        if (!name) throw Object.assign(new Error('Produto da NFC-e sem descrição.'), { status: 400 });
        let ean = null;
        if (item.ean) ean = await ensureProduct(tx, { ean: item.ean, name, category: item.category, unit: item.unit });
        await tx.run(`INSERT INTO receipt_items(receipt_id, product_ean, name, quantity, unit_price, item_code, unit)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [receiptId, ean, name, qty, price, item.code ? String(item.code).slice(0, 40) : null,
          item.unit ? String(item.unit).slice(0, 12) : null]);
        if (ean) await recordPrice(tx, { ean, userId: req.user.id, store, location: req.body.location, price, source: 'nfce', observedAt: `${receiptDate}T12:00:00.000Z` });
      }
    });
    const invoices = await getReceipts(db, req.user.id);
    res.status(201).json({ invoice: invoices.find((receipt) => receipt.externalId === String(externalId)) });
  } catch (error) {
    if (isUniqueViolation(error)) return res.status(409).json({ error: 'Esta NFC-e já foi importada.' });
    res.status(error.status || 400).json({ error: error.message });
  }
});

app.post('/api/receipts/checkout', requireUser, async (req, res) => {
  const id = String(req.body.id || '').slice(0, 120);
  const store = String(req.body.store || '').trim().slice(0, 120);
  const items = req.body.items;
  if (!id || !store || !Array.isArray(items) || !items.length) return res.status(400).json({ error: 'Compra inválida.' });
  try {
    await db.transaction(async (tx) => {
      const date = now().slice(0, 10);
      const total = items.reduce((sum, item) => sum + Number(item.price) * Number(item.qty), 0);
      if (!Number.isFinite(total) || total <= 0) throw Object.assign(new Error('Total inválido.'), { status: 400 });
      const receiptId = randomUUID();
      await tx.run(`INSERT INTO receipts(id, user_id, external_id, store, receipt_date, total, saved_amount)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [receiptId, req.user.id, id, store, date, total, Number(req.body.savedAmount) || 0]);
      for (const item of items) {
        const qty = Number(item.qty);
        const price = validatePositivePrice(item.price);
        if (!item.name || !Number.isInteger(qty) || qty < 1 || !price) throw Object.assign(new Error('Item da compra inválido.'), { status: 400 });
        const productEan = item.ean
          ? await ensureProduct(tx, { ean: item.ean, name: item.name, category: item.category, unit: item.unit })
          : null;
        await tx.run(`INSERT INTO receipt_items(receipt_id, product_ean, name, quantity, unit_price)
          VALUES (?, ?, ?, ?, ?)`,
        [receiptId, productEan, String(item.name).slice(0, 180), qty, price]);
        if (productEan) await recordPrice(tx, { ean: productEan, userId: req.user.id, store, location: req.body.location, price, source: 'checkout' });
      }
    });
    res.status(201).json({ invoices: await getReceipts(db, req.user.id) });
  } catch (error) {
    if (isUniqueViolation(error)) return res.status(409).json({ error: 'Esta compra já foi salva.' });
    res.status(error.status || 400).json({ error: error.message });
  }
});

app.post('/api/ai/parse-prompt', requireUser, async (req, res) => {
  try {
    const prompt = String(req.body?.prompt || '').trim();
    if (!prompt) {
      return res.status(400).json({ error: 'Informe o prompt de compras.' });
    }
    const result = await interpretShoppingPrompt(prompt);
    return res.json(result);
  } catch (err) {
    console.error('Erro ao interpretar prompt com IA:', err);
    return res.status(500).json({ error: 'Falha ao processar assistente de IA.' });
  }
});

app.post('/api/nearby-prices', requireUser, async (req, res) => {
  const coordinates = parseCoordinates(req.body.location);
  const radiusMeters = Math.min(50000, Math.max(250, Number(req.body.radiusMeters) || 5000));
  const list = await db.get('SELECT id FROM shopping_lists WHERE id = ? AND user_id = ?',
    [String(req.body.listId || ''), req.user.id]);
  if (!coordinates) return res.status(400).json({ error: 'Localização inválida.' });
  if (!list) return res.status(404).json({ error: 'Lista não encontrada.' });

  const listItems = await db.all(`SELECT id, name, ean, quantity AS qty
    FROM shopping_list_items WHERE list_id = ? ORDER BY created_at, id`, [list.id]);
  if (!listItems.length) return res.status(400).json({ error: 'Adicione produtos à lista antes de comparar.' });

  const latitudePadding = radiusMeters / 111000;
  const longitudePadding = Math.min(180, radiusMeters / (111000 * Math.max(0.01, Math.cos(coordinates.latitude * Math.PI / 180))));
  const nearbyStoreCandidates = await db.all(`SELECT id, name, latitude, longitude FROM stores
    WHERE latitude BETWEEN ? AND ? AND longitude BETWEEN ? AND ?`, [
    Math.max(-90, coordinates.latitude - latitudePadding),
    Math.min(90, coordinates.latitude + latitudePadding),
    Math.max(-180, coordinates.longitude - longitudePadding),
    Math.min(180, coordinates.longitude + longitudePadding)
  ]);
  const nearbyStores = nearbyStoreCandidates.map((store) => ({
    ...store,
    distanceMeters: Math.round(distanceInMeters(coordinates, store))
  })).filter((store) => store.distanceMeters <= radiusMeters);

  const pricesByStore = new Map();
  const freshnessThreshold = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  for (const store of nearbyStores) {
    const observations = await db.all(`SELECT product_ean AS ean, price, observed_at AS "observedAt"
      FROM price_observations
      WHERE store_id = ? AND observed_at >= ? AND source != 'seed'
      ORDER BY observed_at DESC, id DESC`,
    [store.id, freshnessThreshold]);
    const sampleCounts = new Map();
    const latestPrices = new Map();
    for (const observation of observations) {
      sampleCounts.set(observation.ean, (sampleCounts.get(observation.ean) || 0) + 1);
      if (!latestPrices.has(observation.ean)) latestPrices.set(observation.ean, observation);
    }
    for (const [ean, observation] of latestPrices) {
      observation.sampleCount = sampleCounts.get(ean);
    }
    pricesByStore.set(store.id, latestPrices);
  }

  const stores = nearbyStores.map((store) => {
    const prices = pricesByStore.get(store.id) || new Map();
    const items = listItems.map((item) => {
      const observation = item.ean ? prices.get(item.ean) : null;
      return {
        name: item.name,
        qty: item.qty,
        unitPrice: observation?.price ?? null,
        subtotal: observation ? observation.price * item.qty : null,
        latestObservedAt: observation?.observedAt ?? null,
        sampleCount: Number(observation?.sampleCount ?? 0),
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

app.get('/api/products/:ean/prices', requireUser, async (req, res) => {
  const history = await getProductHistory(db, req.params.ean);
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

const distDir = resolve(here, '..', 'dist');
if (existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get(/^(?!\/api).*/, (_req, res) => {
    res.sendFile(join(distDir, 'index.html'));
  });
}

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
  const host = process.env.HOST || (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');
  app.listen(port, host, () => {
    console.log(`SmartCart API disponível em http://${host}:${port}`);
  });
}
