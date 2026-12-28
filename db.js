import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function initDatabase({ dataDir, jsonFile, sampleProducts, defaultSettings, defaultCarousel = [] }) {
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
  `);

  // Migrate/ensure new columns exist on system_alerts
  const alertCols = db.prepare('PRAGMA table_info(system_alerts)').all().map((c) => c.name);
  if (!alertCols.includes('reported_by')) {
    db.exec("ALTER TABLE system_alerts ADD COLUMN reported_by TEXT NOT NULL DEFAULT ''");
  }
  if (!alertCols.includes('reported_by_email')) {
    db.exec("ALTER TABLE system_alerts ADD COLUMN reported_by_email TEXT NOT NULL DEFAULT ''");
  }
  if (!alertCols.includes('reported_by_user_id')) {
    db.exec("ALTER TABLE system_alerts ADD COLUMN reported_by_user_id TEXT NOT NULL DEFAULT ''");
  }

  const countProducts = db.prepare('SELECT COUNT(*) AS c FROM products').get().c;
  const countUsers = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  const countOrders = db.prepare('SELECT COUNT(*) AS c FROM orders').get().c;

  // Migrate existing data/store.json into SQLite on first boot if DB is empty
  if (countProducts === 0 && countUsers === 0 && countOrders === 0 && fs.existsSync(jsonFile)) {
    try {
      const legacy = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
      saveStoreToDb(db, {
        products: Array.isArray(legacy.products) && legacy.products.length ? legacy.products : sampleProducts,
        orders: Array.isArray(legacy.orders) ? legacy.orders : [],
        users: Array.isArray(legacy.users) ? legacy.users : [],
        carousel: Array.isArray(legacy.carousel) && legacy.carousel.length ? legacy.carousel : defaultCarousel,
        ratings: Array.isArray(legacy.ratings) ? legacy.ratings : [],
        resetTokens: Array.isArray(legacy.resetTokens) ? legacy.resetTokens : [],
        productSales: legacy.productSales && typeof legacy.productSales === 'object' ? legacy.productSales : {},
        settings: { ...defaultSettings, ...(legacy.settings || {}) },
        adminAuth: legacy.adminAuth || null,
      });
    } catch (e) {
      console.error('Legacy store.json migration warning:', e.message);
    }
  }

  const store = loadStoreFromDb(db, { sampleProducts, defaultSettings, defaultCarousel });
  if (!store.products.length) {
    store.products = [...sampleProducts];
    saveStoreToDb(db, store);
  }

  function persistStore(currentStore) {
    saveStoreToDb(db, currentStore);
    // Keep data/store.json mirrored for backwards compatibility
    const tmp = jsonFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(currentStore, null, 2));
    fs.renameSync(tmp, jsonFile);
  }

  function addAuditLog({ id, actor = 'Admin', action, target = '', details = '', createdAt = new Date().toISOString() }) {
    db.prepare(
      'INSERT INTO admin_audit_logs (id, actor, action, target, details, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(id, String(actor), String(action), String(target), String(details), createdAt);
  }

  function listAuditLogs(limit = 150) {
    return db
      .prepare('SELECT id, actor, action, target, details, created_at AS createdAt FROM admin_audit_logs ORDER BY created_at DESC LIMIT ?')
      .all(limit);
  }

  function insertAlert(alert) {
    db.prepare(
      `INSERT INTO system_alerts (id, severity, sector, title, detail, context_json, email_status, whatsapp_status, resolved, created_at, reported_by, reported_by_email, reported_by_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      alert.id,
      alert.severity,
      alert.sector,
      alert.title,
      alert.detail,
      JSON.stringify(alert.context || {}),
      alert.emailStatus || 'pending',
      alert.whatsappStatus || 'pending',
      alert.resolved ? 1 : 0,
      alert.createdAt,
      String(alert.reportedBy || 'Guest / System'),
      String(alert.reportedByEmail || ''),
      String(alert.reportedByUserId || '')
    );
  }

  function updateAlertDispatchStatus(id, { emailStatus, whatsappStatus }) {
    db.prepare('UPDATE system_alerts SET email_status = ?, whatsapp_status = ? WHERE id = ?').run(
      emailStatus,
      whatsappStatus,
      id
    );
  }

  function getAlertById(id) {
    const row = db
      .prepare(
        `SELECT id, severity, sector, title, detail, context_json, email_status AS emailStatus,
                whatsapp_status AS whatsappStatus, resolved, created_at AS createdAt,
                reported_by AS reportedBy, reported_by_email AS reportedByEmail, reported_by_user_id AS reportedByUserId
         FROM system_alerts WHERE id = ?`
      )
      .get(id);
    if (!row) return null;
    return { ...row, resolved: Boolean(row.resolved), context: safeJsonParse(row.context_json, {}) };
  }

  function resolveAlert(id) {
    const info = db.prepare('UPDATE system_alerts SET resolved = 1 WHERE id = ?').run(id);
    return info.changes > 0;
  }

  function deleteAlert(id) {
    const info = db.prepare('DELETE FROM system_alerts WHERE id = ?').run(id);
    return info.changes > 0;
  }

  function deleteAlerts(ids = []) {
    if (!Array.isArray(ids) || !ids.length) return 0;
    const stmt = db.prepare('DELETE FROM system_alerts WHERE id = ?');
    let count = 0;
    for (const id of ids) count += stmt.run(String(id)).changes;
    return count;
  }

  function deleteResolvedAlerts() {
    return db.prepare('DELETE FROM system_alerts WHERE resolved = 1').run().changes;
  }

  function deleteAuditLog(id) {
    return db.prepare('DELETE FROM admin_audit_logs WHERE id = ?').run(id).changes > 0;
  }

  function deleteAuditLogs(ids = []) {
    if (!Array.isArray(ids) || !ids.length) return 0;
    const stmt = db.prepare('DELETE FROM admin_audit_logs WHERE id = ?');
    let count = 0;
    for (const id of ids) count += stmt.run(String(id)).changes;
    return count;
  }

  function deleteAllAuditLogs() {
    return db.prepare('DELETE FROM admin_audit_logs').run().changes;
  }

  function listAlerts(limit = 150) {
    return db
      .prepare(
        `SELECT id, severity, sector, title, detail, context_json, email_status AS emailStatus,
                whatsapp_status AS whatsappStatus, resolved, created_at AS createdAt,
                reported_by AS reportedBy, reported_by_email AS reportedByEmail, reported_by_user_id AS reportedByUserId
         FROM system_alerts ORDER BY created_at DESC LIMIT ?`
      )
      .all(limit)
      .map((row) => ({
        ...row,
        resolved: Boolean(row.resolved),
        context: safeJsonParse(row.context_json, {}),
      }));
  }

  function getStats() {
    return {
      dbPath,
      users: db.prepare('SELECT COUNT(*) AS c FROM users').get().c,
      googleUsers: db.prepare("SELECT COUNT(*) AS c FROM users WHERE provider = 'google'").get().c,
      products: db.prepare('SELECT COUNT(*) AS c FROM products').get().c,
      orders: db.prepare('SELECT COUNT(*) AS c FROM orders').get().c,
      auditLogs: db.prepare('SELECT COUNT(*) AS c FROM admin_audit_logs').get().c,
      unresolvedAlerts: db.prepare('SELECT COUNT(*) AS c FROM system_alerts WHERE resolved = 0').get().c,
    };
  }

  return {
    db,
    dbPath,
    store,
    persistStore,
    addAuditLog,
    listAuditLogs,
    insertAlert,
    updateAlertDispatchStatus,
    getAlertById,
    resolveAlert,
    deleteAlert,
    deleteAlerts,
    deleteResolvedAlerts,
    deleteAuditLog,
    deleteAuditLogs,
    deleteAllAuditLogs,
    listAlerts,
    getStats,
  };
}

function safeJsonParse(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function loadStoreFromDb(db, { sampleProducts, defaultSettings, defaultCarousel }) {
  const users = db.prepare('SELECT data_json FROM users ORDER BY created_at DESC').all().map((r) => safeJsonParse(r.data_json, null)).filter(Boolean);
  const products = db.prepare('SELECT data_json FROM products').all().map((r) => safeJsonParse(r.data_json, null)).filter(Boolean);
  const orders = db.prepare('SELECT data_json FROM orders ORDER BY created_at DESC').all().map((r) => safeJsonParse(r.data_json, null)).filter(Boolean);
  const carousel = db.prepare('SELECT data_json FROM carousel ORDER BY sort_order ASC').all().map((r) => safeJsonParse(r.data_json, null)).filter(Boolean);

  const settingsRows = db.prepare('SELECT key, value_json FROM settings').all();
  const settings = { ...defaultSettings };
  for (const row of settingsRows) {
    settings[row.key] = safeJsonParse(row.value_json, settings[row.key]);
  }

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
  };
}

function saveStoreToDb(db, store) {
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
        String(u.id),
        String(u.name || ''),
        String(u.email || '').toLowerCase(),
        String(u.phone || ''),
        String(u.address || ''),
        String(u.role || 'Customer'),
        String(u.provider || (u.googleSub ? 'google' : 'local')),
        String(u.googleSub || ''),
        String(u.createdAt || now),
        String(u.lastLoginAt || u.createdAt || now),
        JSON.stringify(u)
      );
    }

    db.exec('DELETE FROM products');
    const insProd = db.prepare(
      `INSERT INTO products (id, name, category, price, cost, wholesale_price, stock, size, image, description, updated_at, data_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const p of store.products || []) {
      insProd.run(
        String(p.id),
        String(p.name || ''),
        String(p.category || 'Unisex'),
        Number(p.price || 0),
        Number(p.cost || 0),
        Number(p.wholesalePrice || 0),
        Number(p.stock || 0),
        String(p.size || ''),
        String(p.image || ''),
        String(p.description || ''),
        now,
        JSON.stringify(p)
      );
    }

    db.exec('DELETE FROM orders');
    const insOrder = db.prepare(
      `INSERT INTO orders (id, user_id, customer, customer_email, phone, address, total, method, status, payment_status, created_at, data_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const o of store.orders || []) {
      insOrder.run(
        String(o.id),
        o.userId ? String(o.userId) : null,
        String(o.customer || o.customerName || ''),
        String(o.customerEmail || ''),
        String(o.phone || ''),
        String(o.address || ''),
        Number(o.total || 0),
        String(o.method || 'whatsapp'),
        String(o.status || 'Pending Payment'),
        String(o.paymentStatus || 'pending'),
        String(o.createdAt || now),
        JSON.stringify(o)
      );
    }

    db.exec('DELETE FROM carousel');
    const insCar = db.prepare(
      `INSERT INTO carousel (id, title, subtitle, type, url, sort_order, data_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    (store.carousel || []).forEach((c, idx) => {
      insCar.run(
        String(c.id || `c_${idx + 1}`),
        String(c.title || ''),
        String(c.subtitle || ''),
        String(c.type || 'image'),
        String(c.url || ''),
        idx,
        JSON.stringify(c)
      );
    });

    db.exec('DELETE FROM settings');
    const insSet = db.prepare('INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)');
    for (const [k, v] of Object.entries(store.settings || {})) {
      insSet.run(k, JSON.stringify(v), now);
    }

    const insKv = db.prepare(
      'INSERT INTO kv_store (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at'
    );
    insKv.run('ratings', JSON.stringify(store.ratings || []), now);
    insKv.run('resetTokens', JSON.stringify(store.resetTokens || []), now);
    insKv.run('userNotifications', JSON.stringify(store.userNotifications || []), now);
    insKv.run('productSales', JSON.stringify(store.productSales || {}), now);
    insKv.run('adminAuth', JSON.stringify(store.adminAuth || null), now);

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
