import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';

const { Pool } = pg;

function safeJsonParse(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

export async function initDatabase({
  databaseUrl = process.env.DATABASE_URL || '',
  dataDir,
  jsonFile,
  sampleProducts,
  defaultSettings,
  defaultCarousel = [],
}) {
  const cleanUrl = String(databaseUrl || '').trim();
  if (cleanUrl && /^postgres(ql)?:\/\//i.test(cleanUrl)) {
    return initPostgresDatabase({
      connectionString: cleanUrl,
      sampleProducts,
      defaultSettings,
      defaultCarousel,
    });
  }
  return initSqliteDatabase({
    dataDir,
    jsonFile,
    sampleProducts,
    defaultSettings,
    defaultCarousel,
  });
}

// ==================== POSTGRESQL (PERSISTENT CLOUD FOR RENDER) ====================
async function initPostgresDatabase({ connectionString, sampleProducts, defaultSettings, defaultCarousel }) {
  const isLocal = /localhost|127\.0\.0\.1/i.test(connectionString);
  const pool = new Pool({
    connectionString,
    ssl: isLocal ? false : { rejectUnauthorized: false },
    max: 8,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
  });

  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL UNIQUE,
      phone TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'Customer',
      provider TEXT NOT NULL DEFAULT 'local',
      google_sub TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      last_login_at TEXT NOT NULL DEFAULT '',
      data_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      price DOUBLE PRECISION NOT NULL DEFAULT 0,
      cost DOUBLE PRECISION NOT NULL DEFAULT 0,
      wholesale_price DOUBLE PRECISION NOT NULL DEFAULT 0,
      stock INTEGER NOT NULL DEFAULT 0,
      size TEXT NOT NULL DEFAULT '',
      image TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      data_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      customer TEXT NOT NULL DEFAULT '',
      customer_email TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      total DOUBLE PRECISION NOT NULL DEFAULT 0,
      method TEXT NOT NULL DEFAULT 'whatsapp',
      status TEXT NOT NULL DEFAULT 'Pending Payment',
      payment_status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      data_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS carousel (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      subtitle TEXT NOT NULL DEFAULT '',
      type TEXT NOT NULL DEFAULT 'image',
      url TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS kv_store (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admin_audit_logs (
      id TEXT PRIMARY KEY,
      actor TEXT NOT NULL DEFAULT 'Admin',
      action TEXT NOT NULL,
      target TEXT NOT NULL DEFAULT '',
      details TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS system_alerts (
      id TEXT PRIMARY KEY,
      severity TEXT NOT NULL DEFAULT 'high',
      sector TEXT NOT NULL,
      title TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      context_json TEXT NOT NULL DEFAULT '{}',
      email_status TEXT NOT NULL DEFAULT 'pending',
      whatsapp_status TEXT NOT NULL DEFAULT 'pending',
      resolved INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      reported_by TEXT NOT NULL DEFAULT '',
      reported_by_email TEXT NOT NULL DEFAULT '',
      reported_by_user_id TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS uploaded_media (
      id TEXT PRIMARY KEY,
      mime_type TEXT NOT NULL,
      data_base64 TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mpesa_transactions (
      checkout_request_id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'PENDING',
      result_code TEXT NOT NULL DEFAULT '',
      result_desc TEXT NOT NULL DEFAULT '',
      receipt TEXT NOT NULL DEFAULT '',
      amount DOUBLE PRECISION NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS receipts (
      receipt_no TEXT PRIMARY KEY,
      order_id TEXT NOT NULL UNIQUE,
      customer_name TEXT NOT NULL DEFAULT '',
      customer_email TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      total DOUBLE PRECISION NOT NULL DEFAULT 0,
      method TEXT NOT NULL DEFAULT '',
      payment_status TEXT NOT NULL DEFAULT '',
      mpesa_receipt TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      data_json TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_pg_orders_created_at ON orders (created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_pg_orders_status ON orders (status);
    CREATE INDEX IF NOT EXISTS idx_pg_users_email ON users (email);
    CREATE INDEX IF NOT EXISTS idx_pg_alerts_created_at ON system_alerts (created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_pg_audits_created_at ON admin_audit_logs (created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_pg_receipts_order_id ON receipts (order_id);
  `);

  await pool.query("DELETE FROM receipts WHERE payment_status != 'paid'").catch(() => {});

  const usersRows = (await pool.query('SELECT data_json FROM users ORDER BY created_at DESC')).rows;
  const prodRows = (await pool.query('SELECT data_json FROM products')).rows;
  const ordRows = (await pool.query('SELECT data_json FROM orders ORDER BY created_at DESC')).rows;
  const carRows = (await pool.query('SELECT data_json FROM carousel ORDER BY sort_order ASC')).rows;
  const setRows = (await pool.query('SELECT key, value_json FROM settings')).rows;
  const kvRows = (await pool.query('SELECT key, value_json FROM kv_store')).rows;

  const settings = { ...defaultSettings };
  for (const r of setRows) settings[r.key] = safeJsonParse(r.value_json, settings[r.key]);
  const kv = {};
  for (const r of kvRows) kv[r.key] = safeJsonParse(r.value_json, null);

  const store = {
    products: prodRows.map((r) => safeJsonParse(r.data_json, null)).filter(Boolean),
    orders: ordRows.map((r) => safeJsonParse(r.data_json, null)).filter(Boolean),
    users: usersRows.map((r) => safeJsonParse(r.data_json, null)).filter(Boolean),
    carousel: carRows.map((r) => safeJsonParse(r.data_json, null)).filter(Boolean),
    ratings: Array.isArray(kv.ratings) ? kv.ratings : [],
    resetTokens: Array.isArray(kv.resetTokens) ? kv.resetTokens : [],
    userNotifications: Array.isArray(kv.userNotifications) ? kv.userNotifications : [],
    productSales: kv.productSales && typeof kv.productSales === 'object' ? kv.productSales : {},
    settings,
    adminAuth: kv.adminAuth || null,
    carouselSeeded: Boolean(kv.carouselSeeded),
  };

  if (!store.products.length) {
    store.products = [...sampleProducts];
    await writeStoreToPostgres(pool, store);
  }
  if (!store.carousel.length && defaultCarousel.length) {
    store.carousel = [...defaultCarousel];
  }

  let writeQueue = Promise.resolve();
  function persistStore(currentStore) {
    const snapshot = JSON.parse(JSON.stringify(currentStore));
    writeQueue = writeQueue
      .then(() => writeStoreToPostgres(pool, snapshot))
      .catch((err) => console.error('Postgres persistStore error:', err.message));
    return writeQueue;
  }

  let alertsList = await listAlertsPg(pool, 150).catch(() => []);
  let auditsList = await listAuditLogsPg(pool, 150).catch(() => []);

  const statsCache = {
    engine: 'postgres',
    persistent: true,
    users: store.users.length,
    googleUsers: store.users.filter((u) => u.provider === 'google' || u.googleSub).length,
    products: store.products.length,
    orders: store.orders.length,
    auditLogs: auditsList.length,
    unresolvedAlerts: alertsList.filter((a) => !a.resolved).length,
  };

  function refreshStats() {
    statsCache.users = store.users.length;
    statsCache.googleUsers = store.users.filter((u) => u.provider === 'google' || u.googleSub).length;
    statsCache.products = store.products.length;
    statsCache.orders = store.orders.length;
    statsCache.auditLogs = auditsList.length;
    statsCache.unresolvedAlerts = alertsList.filter((a) => !a.resolved).length;
  }

  return {
    engine: 'postgres',
    persistent: true,
    dbPath: 'PostgreSQL (DATABASE_URL)',
    store,
    persistStore,
    flush: () => writeQueue,
    addAuditLog({ id, actor = 'Admin', action, target = '', details = '', createdAt = new Date().toISOString() }) {
      const row = { id, actor: String(actor), action: String(action), target: String(target), details: String(details), createdAt };
      auditsList.unshift(row);
      if (auditsList.length > 150) auditsList.length = 150;
      pool
        .query('INSERT INTO admin_audit_logs (id, actor, action, target, details, created_at) VALUES ($1,$2,$3,$4,$5,$6)', [
          row.id, row.actor, row.action, row.target, row.details, row.createdAt,
        ])
        .catch((e) => console.error('PG audit error:', e.message));
    },
    listAuditLogs(limit = 150) {
      return auditsList.slice(0, limit);
    },
    deleteAuditLog(id) {
      const before = auditsList.length;
      auditsList = auditsList.filter((x) => x.id !== id);
      pool.query('DELETE FROM admin_audit_logs WHERE id = $1', [id]).catch(() => {});
      return auditsList.length < before;
    },
    deleteAuditLogs(ids = []) {
      const set = new Set((ids || []).map(String));
      const before = auditsList.length;
      auditsList = auditsList.filter((x) => !set.has(String(x.id)));
      if (set.size) pool.query('DELETE FROM admin_audit_logs WHERE id = ANY($1)', [[...set]]).catch(() => {});
      return before - auditsList.length;
    },
    deleteAllAuditLogs() {
      const count = auditsList.length;
      auditsList = [];
      pool.query('DELETE FROM admin_audit_logs').catch(() => {});
      return count;
    },
    insertAlert(alert) {
      const row = {
        ...alert,
        resolved: Boolean(alert.resolved),
        reportedBy: String(alert.reportedBy || 'Guest / System'),
        reportedByEmail: String(alert.reportedByEmail || ''),
        reportedByUserId: String(alert.reportedByUserId || ''),
      };
      alertsList.unshift(row);
      if (alertsList.length > 150) alertsList.length = 150;
      pool
        .query(
          `INSERT INTO system_alerts (id, severity, sector, title, detail, context_json, email_status, whatsapp_status, resolved, created_at, reported_by, reported_by_email, reported_by_user_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [
            row.id, row.severity, row.sector, row.title, row.detail, JSON.stringify(row.context || {}),
            row.emailStatus || 'pending', row.whatsappStatus || 'pending', row.resolved ? 1 : 0,
            row.createdAt, row.reportedBy, row.reportedByEmail, row.reportedByUserId,
          ]
        )
        .catch((e) => console.error('PG alert insert error:', e.message));
    },
    updateAlertDispatchStatus(id, { emailStatus, whatsappStatus }) {
      const a = alertsList.find((x) => x.id === id);
      if (a) { a.emailStatus = emailStatus; a.whatsappStatus = whatsappStatus; }
      pool.query('UPDATE system_alerts SET email_status = $1, whatsapp_status = $2 WHERE id = $3', [emailStatus, whatsappStatus, id]).catch(() => {});
    },
    getAlertById(id) {
      return alertsList.find((x) => x.id === id) || null;
    },
    resolveAlert(id) {
      const a = alertsList.find((x) => x.id === id);
      if (!a) return false;
      a.resolved = true;
      pool.query('UPDATE system_alerts SET resolved = 1 WHERE id = $1', [id]).catch(() => {});
      return true;
    },
    deleteAlert(id) {
      const before = alertsList.length;
      alertsList = alertsList.filter((x) => x.id !== id);
      pool.query('DELETE FROM system_alerts WHERE id = $1', [id]).catch(() => {});
      return alertsList.length < before;
    },
    deleteAlerts(ids = []) {
      const set = new Set((ids || []).map(String));
      const before = alertsList.length;
      alertsList = alertsList.filter((x) => !set.has(String(x.id)));
      if (set.size) pool.query('DELETE FROM system_alerts WHERE id = ANY($1)', [[...set]]).catch(() => {});
      return before - alertsList.length;
    },
    deleteResolvedAlerts() {
      const before = alertsList.length;
      alertsList = alertsList.filter((x) => !x.resolved);
      pool.query('DELETE FROM system_alerts WHERE resolved = 1').catch(() => {});
      return before - alertsList.length;
    },
    listAlerts(limit = 150) {
      return alertsList.slice(0, limit);
    },
    async saveMedia({ id, mimeType, buffer }) {
      const b64 = buffer.toString('base64');
      await pool.query(
        'INSERT INTO uploaded_media (id, mime_type, data_base64, created_at) VALUES ($1,$2,$3,$4) ON CONFLICT(id) DO UPDATE SET mime_type = excluded.mime_type, data_base64 = excluded.data_base64',
        [id, mimeType, b64, new Date().toISOString()]
      );
      return id;
    },
    async getMedia(id) {
      const r = await pool.query('SELECT mime_type, data_base64 FROM uploaded_media WHERE id = $1', [id]);
      if (!r.rows[0]) return null;
      return { mimeType: r.rows[0].mime_type, buffer: Buffer.from(r.rows[0].data_base64, 'base64') };
    },
    upsertOrder(o) {
      if (!o?.id) return;
      const now = new Date().toISOString();
      pool.query(
        `INSERT INTO orders (id, user_id, customer, customer_email, phone, address, total, method, status, payment_status, created_at, data_json)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT(id) DO UPDATE SET
           status = excluded.status, payment_status = excluded.payment_status,
           total = excluded.total, address = excluded.address, data_json = excluded.data_json`,
        [
          String(o.id), o.userId ? String(o.userId) : null, String(o.customer || o.customerName || ''),
          String(o.customerEmail || ''), String(o.phone || ''), String(o.address || ''),
          Number(o.total || 0), String(o.method || 'whatsapp'), String(o.status || 'Pending Payment'),
          String(o.paymentStatus || 'pending'), String(o.createdAt || now), JSON.stringify(o),
        ]
      ).catch((e) => console.error('PG upsertOrder error:', e.message));
    },
    deleteOrdersByIds(ids = []) {
      const clean = (ids || []).map(String).filter(Boolean);
      if (clean.length) pool.query('DELETE FROM orders WHERE id = ANY($1)', [clean]).catch(() => {});
    },
    upsertMpesaTx(tx) {
      pool
        .query(
          `INSERT INTO mpesa_transactions (checkout_request_id, order_id, status, result_code, result_desc, receipt, amount, payload_json, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           ON CONFLICT(checkout_request_id) DO UPDATE SET
             order_id = excluded.order_id, status = excluded.status, result_code = excluded.result_code,
             result_desc = excluded.result_desc, receipt = excluded.receipt, amount = excluded.amount,
             payload_json = excluded.payload_json, updated_at = excluded.updated_at`,
          [
            String(tx.checkoutRequestId), String(tx.orderId || ''), String(tx.status || 'PENDING'),
            String(tx.ResultCode ?? ''), String(tx.ResultDesc || ''), String(tx.receipt || ''),
            Number(tx.amount || 0), JSON.stringify(tx), new Date().toISOString(),
          ]
        )
        .catch((e) => console.error('PG mpesa_tx error:', e.message));
    },
    async getMpesaTx(checkoutRequestId) {
      const r = await pool.query('SELECT payload_json FROM mpesa_transactions WHERE checkout_request_id = $1', [checkoutRequestId]);
      return r.rows[0] ? safeJsonParse(r.rows[0].payload_json, null) : null;
    },
    upsertReceipt(receipt) {
      pool
        .query(
          `INSERT INTO receipts (receipt_no, order_id, customer_name, customer_email, phone, address, total, method, payment_status, mpesa_receipt, created_at, data_json)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
           ON CONFLICT(order_id) DO UPDATE SET
             payment_status = excluded.payment_status, mpesa_receipt = excluded.mpesa_receipt,
             address = excluded.address, total = excluded.total, data_json = excluded.data_json`,
          [
            String(receipt.receiptNo), String(receipt.orderId), String(receipt.customerName || ''),
            String(receipt.customerEmail || ''), String(receipt.phone || ''), String(receipt.address || ''),
            Number(receipt.total || 0), String(receipt.method || ''), String(receipt.paymentStatus || ''),
            String(receipt.mpesaReceipt || ''), String(receipt.createdAt || new Date().toISOString()), JSON.stringify(receipt),
          ]
        )
        .catch((e) => console.error('PG receipt error:', e.message));
    },
    async getReceiptByOrderOrNo(key) {
      const k = String(key || '').trim();
      const r = await pool.query('SELECT data_json FROM receipts WHERE order_id = $1 OR receipt_no = $1 LIMIT 1', [k]);
      return r.rows[0] ? safeJsonParse(r.rows[0].data_json, null) : null;
    },
    async searchReceipts(query = '', limit = 100) {
      const q = String(query || '').trim();
      if (!q) {
        const r = await pool.query('SELECT data_json FROM receipts ORDER BY created_at DESC LIMIT $1', [limit]);
        return r.rows.map((x) => safeJsonParse(x.data_json, null)).filter(Boolean);
      }
      const like = `%${q}%`;
      const r = await pool.query(
        'SELECT data_json FROM receipts WHERE receipt_no ILIKE $1 OR order_id ILIKE $1 OR customer_name ILIKE $1 OR phone ILIKE $1 ORDER BY created_at DESC LIMIT $2',
        [like, limit]
      );
      return r.rows.map((x) => safeJsonParse(x.data_json, null)).filter(Boolean);
    },
    getStats() {
      refreshStats();
      return { ...statsCache };
    },
  };
}

async function listAlertsPg(pool, limit) {
  const r = await pool.query(
    `SELECT id, severity, sector, title, detail, context_json, email_status AS "emailStatus",
            whatsapp_status AS "whatsappStatus", resolved, created_at AS "createdAt",
            reported_by AS "reportedBy", reported_by_email AS "reportedByEmail", reported_by_user_id AS "reportedByUserId"
     FROM system_alerts ORDER BY created_at DESC LIMIT $1`,
    [limit]
  );
  return r.rows.map((row) => ({ ...row, resolved: Boolean(row.resolved), context: safeJsonParse(row.context_json, {}) }));
}

async function listAuditLogsPg(pool, limit) {
  const r = await pool.query(
    'SELECT id, actor, action, target, details, created_at AS "createdAt" FROM admin_audit_logs ORDER BY created_at DESC LIMIT $1',
    [limit]
  );
  return r.rows;
}

async function writeStoreToPostgres(pool, store) {
  const client = await pool.connect();
  const now = new Date().toISOString();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM users');
    for (const u of store.users || []) {
      await client.query(
        `INSERT INTO users (id, name, email, phone, address, role, provider, google_sub, created_at, last_login_at, data_json)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          String(u.id), String(u.name || ''), String(u.email || '').toLowerCase(),
          String(u.phone || ''), String(u.address || ''), String(u.role || 'Customer'),
          String(u.provider || (u.googleSub ? 'google' : 'local')), String(u.googleSub || ''),
          String(u.createdAt || now), String(u.lastLoginAt || u.createdAt || now), JSON.stringify(u),
        ]
      );
    }

    await client.query('DELETE FROM products');
    for (const p of store.products || []) {
      await client.query(
        `INSERT INTO products (id, name, category, price, cost, wholesale_price, stock, size, image, description, updated_at, data_json)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          String(p.id), String(p.name || ''), String(p.category || 'Unisex'),
          Number(p.price || 0), Number(p.cost || 0), Number(p.wholesalePrice || 0),
          Number(p.stock || 0), String(p.size || ''), String(p.image || ''),
          String(p.description || ''), now, JSON.stringify(p),
        ]
      );
    }

    await client.query('DELETE FROM orders');
    for (const o of store.orders || []) {
      await client.query(
        `INSERT INTO orders (id, user_id, customer, customer_email, phone, address, total, method, status, payment_status, created_at, data_json)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          String(o.id), o.userId ? String(o.userId) : null, String(o.customer || o.customerName || ''),
          String(o.customerEmail || ''), String(o.phone || ''), String(o.address || ''),
          Number(o.total || 0), String(o.method || 'whatsapp'), String(o.status || 'Pending Payment'),
          String(o.paymentStatus || 'pending'), String(o.createdAt || now), JSON.stringify(o),
        ]
      );
    }

    await client.query('DELETE FROM carousel');
    for (let idx = 0; idx < (store.carousel || []).length; idx++) {
      const c = store.carousel[idx];
      await client.query(
        'INSERT INTO carousel (id, title, subtitle, type, url, sort_order, data_json) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [String(c.id || `c_${idx + 1}`), String(c.title || ''), String(c.subtitle || ''), String(c.type || 'image'), String(c.url || ''), idx, JSON.stringify(c)]
      );
    }

    await client.query('DELETE FROM settings');
    for (const [k, v] of Object.entries(store.settings || {})) {
      await client.query('INSERT INTO settings (key, value_json, updated_at) VALUES ($1,$2,$3)', [k, JSON.stringify(v), now]);
    }

    const kvPairs = [
      ['ratings', store.ratings || []],
      ['resetTokens', store.resetTokens || []],
      ['userNotifications', store.userNotifications || []],
      ['productSales', store.productSales || {}],
      ['adminAuth', store.adminAuth || null],
      ['carouselSeeded', Boolean(store.carouselSeeded)],
    ];
    for (const [k, v] of kvPairs) {
      await client.query(
        'INSERT INTO kv_store (key, value_json, updated_at) VALUES ($1,$2,$3) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at',
        [k, JSON.stringify(v), now]
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// ==================== LOCAL SQLITE (FALLBACK WHEN NO DATABASE_URL) ====================
function initSqliteDatabase({ dataDir, jsonFile, sampleProducts, defaultSettings, defaultCarousel }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'maison-presi.db');
  const db = new DatabaseSync(dbPath);

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL UNIQUE,
      phone TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'Customer',
      provider TEXT NOT NULL DEFAULT 'local',
      google_sub TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      last_login_at TEXT NOT NULL DEFAULT '',
      data_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      price REAL NOT NULL DEFAULT 0,
      cost REAL NOT NULL DEFAULT 0,
      wholesale_price REAL NOT NULL DEFAULT 0,
      stock INTEGER NOT NULL DEFAULT 0,
      size TEXT NOT NULL DEFAULT '',
      image TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      data_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      customer TEXT NOT NULL DEFAULT '',
      customer_email TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      total REAL NOT NULL DEFAULT 0,
      method TEXT NOT NULL DEFAULT 'whatsapp',
      status TEXT NOT NULL DEFAULT 'Pending Payment',
      payment_status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      data_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS carousel (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      subtitle TEXT NOT NULL DEFAULT '',
      type TEXT NOT NULL DEFAULT 'image',
      url TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS kv_store (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admin_audit_logs (
      id TEXT PRIMARY KEY,
      actor TEXT NOT NULL DEFAULT 'Admin',
      action TEXT NOT NULL,
      target TEXT NOT NULL DEFAULT '',
      details TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS system_alerts (
      id TEXT PRIMARY KEY,
      severity TEXT NOT NULL DEFAULT 'high',
      sector TEXT NOT NULL,
      title TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      context_json TEXT NOT NULL DEFAULT '{}',
      email_status TEXT NOT NULL DEFAULT 'pending',
      whatsapp_status TEXT NOT NULL DEFAULT 'pending',
      resolved INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS uploaded_media (
      id TEXT PRIMARY KEY,
      mime_type TEXT NOT NULL,
      data_base64 TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mpesa_transactions (
      checkout_request_id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'PENDING',
      result_code TEXT NOT NULL DEFAULT '',
      result_desc TEXT NOT NULL DEFAULT '',
      receipt TEXT NOT NULL DEFAULT '',
      amount REAL NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS receipts (
      receipt_no TEXT PRIMARY KEY,
      order_id TEXT NOT NULL UNIQUE,
      customer_name TEXT NOT NULL DEFAULT '',
      customer_email TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      total REAL NOT NULL DEFAULT 0,
      method TEXT NOT NULL DEFAULT '',
      payment_status TEXT NOT NULL DEFAULT '',
      mpesa_receipt TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      data_json TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders (created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_orders_status ON orders (status);
    CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);
    CREATE INDEX IF NOT EXISTS idx_alerts_created_at ON system_alerts (created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audits_created_at ON admin_audit_logs (created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_receipts_order_id ON receipts (order_id);
  `);

  try {
    db.prepare("DELETE FROM receipts WHERE payment_status != 'paid'").run();
  } catch {}

  const alertCols = db.prepare('PRAGMA table_info(system_alerts)').all().map((c) => c.name);
  if (!alertCols.includes('reported_by')) db.exec("ALTER TABLE system_alerts ADD COLUMN reported_by TEXT NOT NULL DEFAULT ''");
  if (!alertCols.includes('reported_by_email')) db.exec("ALTER TABLE system_alerts ADD COLUMN reported_by_email TEXT NOT NULL DEFAULT ''");
  if (!alertCols.includes('reported_by_user_id')) db.exec("ALTER TABLE system_alerts ADD COLUMN reported_by_user_id TEXT NOT NULL DEFAULT ''");

  const countProducts = db.prepare('SELECT COUNT(*) AS c FROM products').get().c;
  const countUsers = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  const countOrders = db.prepare('SELECT COUNT(*) AS c FROM orders').get().c;

  if (countProducts === 0 && countUsers === 0 && countOrders === 0 && fs.existsSync(jsonFile)) {
    try {
      const legacy = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
      saveStoreToSqlite(db, {
        products: Array.isArray(legacy.products) && legacy.products.length ? legacy.products : sampleProducts,
        orders: Array.isArray(legacy.orders) ? legacy.orders : [],
        users: Array.isArray(legacy.users) ? legacy.users : [],
        carousel: Array.isArray(legacy.carousel) && legacy.carousel.length ? legacy.carousel : defaultCarousel,
        ratings: Array.isArray(legacy.ratings) ? legacy.ratings : [],
        resetTokens: Array.isArray(legacy.resetTokens) ? legacy.resetTokens : [],
        userNotifications: Array.isArray(legacy.userNotifications) ? legacy.userNotifications : [],
        productSales: legacy.productSales && typeof legacy.productSales === 'object' ? legacy.productSales : {},
        settings: { ...defaultSettings, ...(legacy.settings || {}) },
        adminAuth: legacy.adminAuth || null,
      });
    } catch (e) {
      console.error('Legacy store.json migration warning:', e.message);
    }
  }

  const store = loadStoreFromSqlite(db, { sampleProducts, defaultSettings, defaultCarousel });
  if (!store.products.length) {
    store.products = [...sampleProducts];
    saveStoreToSqlite(db, store);
  }

  return {
    engine: 'sqlite',
    persistent: false,
    dbPath,
    store,
    flush: () => Promise.resolve(),
    persistStore(currentStore) {
      saveStoreToSqlite(db, currentStore);
      const tmp = jsonFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(currentStore, null, 2));
      fs.renameSync(tmp, jsonFile);
    },
    addAuditLog({ id, actor = 'Admin', action, target = '', details = '', createdAt = new Date().toISOString() }) {
      db.prepare('INSERT INTO admin_audit_logs (id, actor, action, target, details, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
        id, String(actor), String(action), String(target), String(details), createdAt
      );
    },
    listAuditLogs(limit = 150) {
      return db.prepare('SELECT id, actor, action, target, details, created_at AS createdAt FROM admin_audit_logs ORDER BY created_at DESC LIMIT ?').all(limit);
    },
    deleteAuditLog(id) { return db.prepare('DELETE FROM admin_audit_logs WHERE id = ?').run(id).changes > 0; },
    deleteAuditLogs(ids = []) {
      if (!Array.isArray(ids) || !ids.length) return 0;
      const stmt = db.prepare('DELETE FROM admin_audit_logs WHERE id = ?');
      let count = 0;
      for (const id of ids) count += stmt.run(String(id)).changes;
      return count;
    },
    deleteAllAuditLogs() { return db.prepare('DELETE FROM admin_audit_logs').run().changes; },
    insertAlert(alert) {
      db.prepare(
        `INSERT INTO system_alerts (id, severity, sector, title, detail, context_json, email_status, whatsapp_status, resolved, created_at, reported_by, reported_by_email, reported_by_user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        alert.id, alert.severity, alert.sector, alert.title, alert.detail, JSON.stringify(alert.context || {}),
        alert.emailStatus || 'pending', alert.whatsappStatus || 'pending', alert.resolved ? 1 : 0, alert.createdAt,
        String(alert.reportedBy || 'Guest / System'), String(alert.reportedByEmail || ''), String(alert.reportedByUserId || '')
      );
    },
    updateAlertDispatchStatus(id, { emailStatus, whatsappStatus }) {
      db.prepare('UPDATE system_alerts SET email_status = ?, whatsapp_status = ? WHERE id = ?').run(emailStatus, whatsappStatus, id);
    },
    getAlertById(id) {
      const row = db.prepare(
        `SELECT id, severity, sector, title, detail, context_json, email_status AS emailStatus,
                whatsapp_status AS whatsappStatus, resolved, created_at AS createdAt,
                reported_by AS reportedBy, reported_by_email AS reportedByEmail, reported_by_user_id AS reportedByUserId
         FROM system_alerts WHERE id = ?`
      ).get(id);
      return row ? { ...row, resolved: Boolean(row.resolved), context: safeJsonParse(row.context_json, {}) } : null;
    },
    resolveAlert(id) { return db.prepare('UPDATE system_alerts SET resolved = 1 WHERE id = ?').run(id).changes > 0; },
    deleteAlert(id) { return db.prepare('DELETE FROM system_alerts WHERE id = ?').run(id).changes > 0; },
    deleteAlerts(ids = []) {
      if (!Array.isArray(ids) || !ids.length) return 0;
      const stmt = db.prepare('DELETE FROM system_alerts WHERE id = ?');
      let count = 0;
      for (const id of ids) count += stmt.run(String(id)).changes;
      return count;
    },
    deleteResolvedAlerts() { return db.prepare('DELETE FROM system_alerts WHERE resolved = 1').run().changes; },
    listAlerts(limit = 150) {
      return db.prepare(
        `SELECT id, severity, sector, title, detail, context_json, email_status AS emailStatus,
                whatsapp_status AS whatsappStatus, resolved, created_at AS createdAt,
                reported_by AS reportedBy, reported_by_email AS reportedByEmail, reported_by_user_id AS reportedByUserId
         FROM system_alerts ORDER BY created_at DESC LIMIT ?`
      ).all(limit).map((row) => ({ ...row, resolved: Boolean(row.resolved), context: safeJsonParse(row.context_json, {}) }));
    },
    saveMedia({ id, mimeType, buffer }) {
      db.prepare('INSERT OR REPLACE INTO uploaded_media (id, mime_type, data_base64, created_at) VALUES (?, ?, ?, ?)').run(
        id, mimeType, buffer.toString('base64'), new Date().toISOString()
      );
      return id;
    },
    getMedia(id) {
      const row = db.prepare('SELECT mime_type, data_base64 FROM uploaded_media WHERE id = ?').get(id);
      return row ? { mimeType: row.mime_type, buffer: Buffer.from(row.data_base64, 'base64') } : null;
    },
    upsertOrder(o) {
      if (!o?.id) return;
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO orders (id, user_id, customer, customer_email, phone, address, total, method, status, payment_status, created_at, data_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           status = excluded.status, payment_status = excluded.payment_status,
           total = excluded.total, address = excluded.address, data_json = excluded.data_json`
      ).run(
        String(o.id), o.userId ? String(o.userId) : null, String(o.customer || o.customerName || ''),
        String(o.customerEmail || ''), String(o.phone || ''), String(o.address || ''),
        Number(o.total || 0), String(o.method || 'whatsapp'), String(o.status || 'Pending Payment'),
        String(o.paymentStatus || 'pending'), String(o.createdAt || now), JSON.stringify(o)
      );
    },
    deleteOrdersByIds(ids = []) {
      const stmt = db.prepare('DELETE FROM orders WHERE id = ?');
      for (const id of (ids || [])) stmt.run(String(id));
    },
    upsertMpesaTx(tx) {
      db.prepare(
        `INSERT INTO mpesa_transactions (checkout_request_id, order_id, status, result_code, result_desc, receipt, amount, payload_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(checkout_request_id) DO UPDATE SET
           order_id = excluded.order_id, status = excluded.status, result_code = excluded.result_code,
           result_desc = excluded.result_desc, receipt = excluded.receipt, amount = excluded.amount,
           payload_json = excluded.payload_json, updated_at = excluded.updated_at`
      ).run(
        String(tx.checkoutRequestId), String(tx.orderId || ''), String(tx.status || 'PENDING'),
        String(tx.ResultCode ?? ''), String(tx.ResultDesc || ''), String(tx.receipt || ''),
        Number(tx.amount || 0), JSON.stringify(tx), new Date().toISOString()
      );
    },
    getMpesaTx(checkoutRequestId) {
      const row = db.prepare('SELECT payload_json FROM mpesa_transactions WHERE checkout_request_id = ?').get(checkoutRequestId);
      return row ? safeJsonParse(row.payload_json, null) : null;
    },
    upsertReceipt(receipt) {
      db.prepare(
        `INSERT INTO receipts (receipt_no, order_id, customer_name, customer_email, phone, address, total, method, payment_status, mpesa_receipt, created_at, data_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(order_id) DO UPDATE SET
           payment_status = excluded.payment_status, mpesa_receipt = excluded.mpesa_receipt,
           address = excluded.address, total = excluded.total, data_json = excluded.data_json`
      ).run(
        String(receipt.receiptNo), String(receipt.orderId), String(receipt.customerName || ''),
        String(receipt.customerEmail || ''), String(receipt.phone || ''), String(receipt.address || ''),
        Number(receipt.total || 0), String(receipt.method || ''), String(receipt.paymentStatus || ''),
        String(receipt.mpesaReceipt || ''), String(receipt.createdAt || new Date().toISOString()), JSON.stringify(receipt)
      );
    },
    getReceiptByOrderOrNo(key) {
      const k = String(key || '').trim();
      const row = db.prepare('SELECT data_json FROM receipts WHERE order_id = ? OR receipt_no = ? LIMIT 1').get(k, k);
      return row ? safeJsonParse(row.data_json, null) : null;
    },
    searchReceipts(query = '', limit = 100) {
      const q = String(query || '').trim();
      if (!q) {
        return db.prepare('SELECT data_json FROM receipts ORDER BY created_at DESC LIMIT ?').all(limit)
          .map((r) => safeJsonParse(r.data_json, null)).filter(Boolean);
      }
      const like = `%${q}%`;
      return db.prepare(
        `SELECT data_json FROM receipts
         WHERE receipt_no LIKE ? COLLATE NOCASE
            OR order_id LIKE ? COLLATE NOCASE
            OR customer_name LIKE ? COLLATE NOCASE
            OR phone LIKE ? COLLATE NOCASE
         ORDER BY created_at DESC LIMIT ?`
      ).all(like, like, like, like, limit).map((r) => safeJsonParse(r.data_json, null)).filter(Boolean);
    },
    getStats() {
      return {
        engine: 'sqlite',
        persistent: false,
        dbPath,
        users: db.prepare('SELECT COUNT(*) AS c FROM users').get().c,
        googleUsers: db.prepare("SELECT COUNT(*) AS c FROM users WHERE provider = 'google'").get().c,
        products: db.prepare('SELECT COUNT(*) AS c FROM products').get().c,
        orders: db.prepare('SELECT COUNT(*) AS c FROM orders').get().c,
        auditLogs: db.prepare('SELECT COUNT(*) AS c FROM admin_audit_logs').get().c,
        unresolvedAlerts: db.prepare('SELECT COUNT(*) AS c FROM system_alerts WHERE resolved = 0').get().c,
      };
    },
  };
}

function loadStoreFromSqlite(db, { sampleProducts, defaultSettings, defaultCarousel }) {
  const users = db.prepare('SELECT data_json FROM users ORDER BY created_at DESC').all().map((r) => safeJsonParse(r.data_json, null)).filter(Boolean);
  const products = db.prepare('SELECT data_json FROM products').all().map((r) => safeJsonParse(r.data_json, null)).filter(Boolean);
  const orders = db.prepare('SELECT data_json FROM orders ORDER BY created_at DESC').all().map((r) => safeJsonParse(r.data_json, null)).filter(Boolean);
  const carousel = db.prepare('SELECT data_json FROM carousel ORDER BY sort_order ASC').all().map((r) => safeJsonParse(r.data_json, null)).filter(Boolean);

  const settingsRows = db.prepare('SELECT key, value_json FROM settings').all();
  const settings = { ...defaultSettings };
  for (const row of settingsRows) settings[row.key] = safeJsonParse(row.value_json, settings[row.key]);

  const kvRows = db.prepare('SELECT key, value_json FROM kv_store').all();
  const kv = {};
  for (const row of kvRows) kv[row.key] = safeJsonParse(row.value_json, null);

  return {
    products: products.length ? products : [...sampleProducts],
    orders,
    users,
    carousel: carousel.length ? carousel : [...defaultCarousel],
    ratings: Array.isArray(kv.ratings) ? kv.ratings : [],
    resetTokens: Array.isArray(kv.resetTokens) ? kv.resetTokens : [],
    userNotifications: Array.isArray(kv.userNotifications) ? kv.userNotifications : [],
    productSales: kv.productSales && typeof kv.productSales === 'object' ? kv.productSales : {},
    settings,
    adminAuth: kv.adminAuth || null,
    carouselSeeded: Boolean(kv.carouselSeeded),
  };
}

function saveStoreToSqlite(db, store) {
  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM users');
    const insUser = db.prepare(
      `INSERT INTO users (id, name, email, phone, address, role, provider, google_sub, created_at, last_login_at, data_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const u of store.users || []) {
      insUser.run(
        String(u.id), String(u.name || ''), String(u.email || '').toLowerCase(),
        String(u.phone || ''), String(u.address || ''), String(u.role || 'Customer'),
        String(u.provider || (u.googleSub ? 'google' : 'local')), String(u.googleSub || ''),
        String(u.createdAt || now), String(u.lastLoginAt || u.createdAt || now), JSON.stringify(u)
      );
    }

    db.exec('DELETE FROM products');
    const insProd = db.prepare(
      `INSERT INTO products (id, name, category, price, cost, wholesale_price, stock, size, image, description, updated_at, data_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const p of store.products || []) {
      insProd.run(
        String(p.id), String(p.name || ''), String(p.category || 'Unisex'),
        Number(p.price || 0), Number(p.cost || 0), Number(p.wholesalePrice || 0),
        Number(p.stock || 0), String(p.size || ''), String(p.image || ''),
        String(p.description || ''), now, JSON.stringify(p)
      );
    }

    db.exec('DELETE FROM orders');
    const insOrder = db.prepare(
      `INSERT INTO orders (id, user_id, customer, customer_email, phone, address, total, method, status, payment_status, created_at, data_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const o of store.orders || []) {
      insOrder.run(
        String(o.id), o.userId ? String(o.userId) : null, String(o.customer || o.customerName || ''),
        String(o.customerEmail || ''), String(o.phone || ''), String(o.address || ''),
        Number(o.total || 0), String(o.method || 'whatsapp'), String(o.status || 'Pending Payment'),
        String(o.paymentStatus || 'pending'), String(o.createdAt || now), JSON.stringify(o)
      );
    }

    db.exec('DELETE FROM carousel');
    const insCar = db.prepare('INSERT INTO carousel (id, title, subtitle, type, url, sort_order, data_json) VALUES (?, ?, ?, ?, ?, ?, ?)');
    (store.carousel || []).forEach((c, idx) => {
      insCar.run(String(c.id || `c_${idx + 1}`), String(c.title || ''), String(c.subtitle || ''), String(c.type || 'image'), String(c.url || ''), idx, JSON.stringify(c));
    });

    db.exec('DELETE FROM settings');
    const insSet = db.prepare('INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)');
    for (const [k, v] of Object.entries(store.settings || {})) insSet.run(k, JSON.stringify(v), now);

    const insKv = db.prepare(
      'INSERT INTO kv_store (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at'
    );
    insKv.run('ratings', JSON.stringify(store.ratings || []), now);
    insKv.run('resetTokens', JSON.stringify(store.resetTokens || []), now);
    insKv.run('userNotifications', JSON.stringify(store.userNotifications || []), now);
    insKv.run('productSales', JSON.stringify(store.productSales || {}), now);
    insKv.run('adminAuth', JSON.stringify(store.adminAuth || null), now);
    insKv.run('carouselSeeded', JSON.stringify(Boolean(store.carouselSeeded)), now);

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
