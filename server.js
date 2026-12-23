import 'dotenv/config';
import express from 'express';
import session from 'express-session';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import nodemailer from 'nodemailer';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const dataFile = path.join(__dirname, 'data', 'store.json');
const uploads = path.join(__dirname, 'public', 'uploads');
fs.mkdirSync(uploads, { recursive: true });
fs.mkdirSync(path.dirname(dataFile), { recursive: true });

const env = process.env;
const missing = [];
if (!env.SESSION_SECRET || env.SESSION_SECRET === 'REPLACE_WITH_LONG_RANDOM_SESSION_SECRET') missing.push('SESSION_SECRET');
if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD === 'REPLACE_WITH_STRONG_PASSWORD') missing.push('ADMIN_PASSWORD');
if (!env.SITE_URL) missing.push('SITE_URL');
if (missing.length) {
  console.warn(`⚠️  Missing required env vars: ${missing.join(', ')}`);
}

const DARAJA_CONSUMER_KEY = env.DARAJA_CONSUMER_KEY || env.MPESA_CONSUMER_KEY;
const DARAJA_CONSUMER_SECRET = env.DARAJA_CONSUMER_SECRET || env.MPESA_CONSUMER_SECRET;
const DARAJA_SHORTCODE = env.DARAJA_SHORTCODE || env.MPESA_SHORTCODE || '5144060';
const DARAJA_TILL_NUMBER = env.DARAJA_TILL_NUMBER || env.MPESA_TILL || '4552800';
const DARAJA_PASSKEY = env.DARAJA_PASSKEY || env.MPESA_PASSKEY;
const DARAJA_CALLBACK_TOKEN = env.DARAJA_CALLBACK_TOKEN || env.MPESA_CALLBACK_TOKEN;
const DARAJA_CALLBACK_URL = env.DARAJA_CALLBACK_URL || null;
const DARAJA_ENV = env.DARAJA_ENV || env.MPESA_ENV || 'production';
const DARAJA_BASE_URL = DARAJA_ENV === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke';

const darajaMissing = [];
if (!DARAJA_CONSUMER_KEY) darajaMissing.push('DARAJA_CONSUMER_KEY');
if (!DARAJA_CONSUMER_SECRET) darajaMissing.push('DARAJA_CONSUMER_SECRET');
if (!DARAJA_SHORTCODE) darajaMissing.push('DARAJA_SHORTCODE');
if (!DARAJA_PASSKEY) darajaMissing.push('DARAJA_PASSKEY');
if (!DARAJA_CALLBACK_TOKEN) darajaMissing.push('DARAJA_CALLBACK_TOKEN');
if (darajaMissing.length) {
  console.warn(`⚠️  Missing Daraja env vars: ${darajaMissing.join(', ')}`);
} else {
  console.log(`✅  Maison Presi Admin: Daraja configured - ${DARAJA_ENV} shortcode ${DARAJA_SHORTCODE} till ${DARAJA_TILL_NUMBER}`);
}

const adminEmail = env.ADMIN_EMAIL || 'maisonpresi@gmail.com';
const adminHash = bcrypt.hashSync(env.ADMIN_PASSWORD || 'change-me-now', 12);

const defaultSettings = {
  whatsapp: '254716051865',
  mpesaTill: '4552800',
  instagram: 'https://www.instagram.com/misspresidentke_?evlk=MW52eDZ6bmhsbmM3cA==',
  tiktok: 'https://www.tiktok.com/@maisonpresi_ke?is_from_webapp=1&sender_device=pc',
  facebook: 'https://www.facebook.com/maisonpresi',
  email: 'maisonpresi@gmail.com',
  announcement: 'Luxury perfumes & beauty essentials delivered across Kenya. Order via WhatsApp or M-Pesa.',
  deliveryFee: 300,
  nairobiDeliveryFee: 150,
  outsideNairobiFee: 500,
};

const transporter = nodemailer.createTransport({
  host: env.SMTP_HOST || 'smtp.gmail.com',
  port: Number(env.SMTP_PORT || 587),
  secure: env.SMTP_SECURE === 'true',
  auth: env.SMTP_USER && env.SMTP_PASS ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
});

async function sendLowStockAlert(product) {
  if (!env.SMTP_USER || !env.SMTP_PASS) return;
  try {
    await transporter.sendMail({
      from: `"Maison Presi" <${env.SMTP_USER}>`,
      to: env.ALERT_EMAIL || env.SMTP_USER,
      subject: `Low Stock Alert: ${product.name}`,
      text: `Product "${product.name}" (${product.category}) is low on stock. Only ${product.stock} remaining. Please restock.`,
    });
  } catch (e) { console.error('Low stock email failed:', e.message); }
}

function checkLowStock() {
  const low = store.products.filter(p => p.stock < 4 && p.stock >= 0);
  low.forEach(p => { if (!p.lowStockAlerted) { p.lowStockAlerted = true; sendLowStockAlert(p); } });
  return low;
}

const persist = () => { const tmp = dataFile + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(store, null, 2)); fs.renameSync(tmp, dataFile); };

const sampleProducts = [
  { id: 'p1', name: 'Presi Royal Oud EDP', category: "Men's Perfumes", price: 6500, cost: 3800, stock: 12, size: '50 ml', image: 'https://images.unsplash.com/photo-1541643600914-78b084683601?auto=format&fit=crop&w=800&q=80', description: 'A commanding evening fragrance blending smoky agarwood, warm saffron, and amber.', top: 'Saffron, Bergamot', heart: 'Agarwood (Oud), Rose', base: 'Amber, Sandalwood', wholesale: false },
  { id: 'p2', name: 'Velvet Rose Elixir', category: "Ladies' Perfumes", price: 5800, cost: 3200, stock: 2, image: 'https://images.unsplash.com/photo-1592945403244-b3fbafd7f539?auto=format&fit=crop&w=800&q=80', description: 'Romantic petals of Damascus rose wrapped in creamy Madagascar vanilla and musk.', top: 'Lychee, Pear', heart: 'Damascus Rose, Peony', base: 'Vanilla, White Musk', wholesale: false },
  { id: 'p3', name: 'Amber Sovereign Unisex', category: 'Unisex', price: 7200, cost: 4300, stock: 8, image: 'https://images.unsplash.com/photo-1588405748880-12d1d2a59f75?auto=format&fit=crop&w=800&q=80', description: 'Balanced opulence crafted for anyone who loves golden amber, spice, and crisp citrus.', top: 'Mandarin, Cardamom', heart: 'Ambergris, Jasmine', base: 'Cedarwood, Tonka Bean', wholesale: false },
  { id: 'p4', name: 'Silk Glow Body Lotion', category: 'Lotions & Skincare', price: 2800, cost: 1400, stock: 2, image: 'https://images.unsplash.com/photo-1608248597279-f99d160bfcbc?auto=format&fit=crop&w=800&q=80', description: 'Whipped shea butter, vitamin E, and sweet almond oil for 24-hour luminous hydration.', top: 'White Tea, Almond', heart: 'Shea Butter, Neroli', base: 'Creamy Musk', wholesale: false },
  { id: 'p5', name: 'Noir Intense Pour Homme', category: "Men's Perfumes", price: 5500, cost: 3100, stock: 10, image: 'https://images.unsplash.com/photo-1523293182086-7651a899d37f?auto=format&fit=crop&w=800&q=80', description: 'Fresh black pepper and bergamot melting into deep leather and vetiver.', top: 'Black Pepper, Lemon', heart: 'Lavender, Geranium', base: 'Vetiver, Leather', wholesale: false },
  { id: 'p6', name: 'Blush Orchid Mist', category: "Ladies' Perfumes", price: 4200, cost: 2200, stock: 15, image: 'https://images.unsplash.com/photo-1563170351-be82bc888aa4?auto=format&fit=crop&w=800&q=80', description: 'Sparkling pink orchid and ripe berries layered over soft cashmere wood.', top: 'Raspberry, Pink Pepper', heart: 'Orchid, Jasmine', base: 'Cashmere Wood, Amber', wholesale: false },
  { id: 'p7', name: 'Botanical Radiance Serum', category: 'Lotions & Skincare', price: 3200, cost: 1700, stock: 3, image: 'https://images.unsplash.com/photo-1620916566398-39f1143ab7be?auto=format&fit=crop&w=800&q=80', description: 'Cold-pressed rosehip oil and hyaluronic acid for a velvety, youthful glow.', top: 'Rosehip, Citrus', heart: 'Niacinamide, Aloe', base: 'Botanical Extracts', wholesale: false },
  { id: 'p8', name: 'Celestial Oud & Vanilla', category: 'Unisex', price: 6900, cost: 4000, stock: 7, image: 'https://images.unsplash.com/photo-1615634260167-c8cdede054de?auto=format&fit=crop&w=800&q=80', description: 'A captivating blend where smoky resin meets sweet, addictive vanilla bean.', top: 'Cinnamon, Bergamot', heart: 'Incense, Oud', base: 'Bourbon Vanilla, Patchouli', wholesale: false },
  { id: 'p9', name: 'Emerald Diamond Necklace', category: 'Jewellery', price: 45000, cost: 25000, stock: 5, image: 'https://images.unsplash.com/photo-1596620185896-91e8f8a014c9?auto=format&fit=crop&w=800&q=80', description: 'Emerald-cut diamond solitaire necklace in 18k white gold. Timeless elegance for any occasion.', wholesale: false },
  { id: 'p10', name: 'Gold Hoop Earrings Pair', category: 'Jewellery', price: 12000, cost: 7000, stock: 8, image: 'https://images.unsplash.com/photo-1609527734189-1b3bda2fd445?auto=format&fit=crop&w=800&q=80', description: 'Classic gold hoop earrings set. Lightweight and perfect for everyday wear.', wholesale: false },
  { id: 'p11', name: 'Sapphire Engagement Ring', category: 'Jewellery', price: 85000, cost: 50000, stock: 3, image: 'https://images.unsplash.com/photo-1605086976662-8c73d5520e0b?auto=format&fit=crop&w=800&q=80', description: 'Natural sapphire engagement ring with diamond accents in platinum setting.', wholesale: false },
  { id: 'p12', name: 'Wholesale Perfume Bundle (12pcs)', category: 'Wholesale', price: 45000, cost: 24000, stock: 50, image: 'https://images.unsplash.com/photo-1594035910387-fea47794261f?auto=format&fit=crop&w=800&q=80', description: 'Bundle of 12 assorted perfume bottles at wholesale price. Minimum order quantity: 12 units.', wholesale: true, wholesaleQty: 12 },
  { id: 'p13', name: 'Wholesale Body Lotion Bundle (24pcs)', category: 'Wholesale', price: 48000, cost: 28000, stock: 30, image: 'https://images.unsplash.com/photo-1608248597279-f99d160bfcbc?auto=format&fit=crop&w=800&q=80', description: 'Bundle of 24 body lotion bottles at wholesale price. Minimum order quantity: 24 units.', wholesale: true, wholesaleQty: 24 },
  { id: 'p14', name: 'Wholesale Jewellery Set (10pcs)', category: 'Wholesale', price: 120000, cost: 70000, stock: 20, image: 'https://images.unsplash.com/photo-1596620185896-91e8f8a014c9?auto=format&fit=crop&w=800&q=80', description: 'Bundle of 10 jewellery pieces (earrings, necklaces, bracelets) at wholesale price. Minimum order quantity: 10 units.', wholesale: true, wholesaleQty: 10 },
];

let store = { products: [], orders: [], users: [], ratings: [], settings: { ...defaultSettings } };
const transactions = new Map();

if (fs.existsSync(dataFile)) {
  try { store = JSON.parse(fs.readFileSync(dataFile, 'utf8')); } catch {}
  store.products = store.products.length ? store.products : sampleProducts;
  store.settings = { ...defaultSettings, ...store.settings };
} else {
  store.products = [...sampleProducts];
  persist();
}

app.disable('x-powered-by');
app.set('trust proxy', env.NODE_ENV === 'production' ? 1 : false);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '75kb' }));
app.use(session({ name: 'mp.sid', secret: env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'), resave: false, saveUninitialized: false, cookie: { httpOnly: true, sameSite: 'lax', secure: env.COOKIE_SECURE === 'true', maxAge: 4 * 60 * 60 * 1000 } }));
app.use('/api', rateLimit({ windowMs: 15 * 60 * 1000, limit: 350, standardHeaders: 'draft-7', legacyHeaders: false }));
app.use(express.static(path.join(__dirname, 'public')));

const requireAdmin = (req, res, next) => req.session.admin ? next() : res.status(401).json({ error: 'Please sign in as an administrator.' });
const requireCustomer = (req, res, next) => req.session.customer ? next() : res.status(401).json({ error: 'Please sign in.' });

const mutating = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
app.use('/api', (req, res, next) => {
  if (mutating.has(req.method)) {
    const origin = req.get('origin');
    const expected = new URL(env.SITE_URL || 'http://localhost:3000').origin;
    if (origin && origin !== expected) return res.status(403).json({ error: 'Invalid request origin.' });
  }
  next();
});

const cleanText = (s, n = 250) => String(s ?? '').trim().slice(0, n);

function validProduct(body = {}) {
  const name = cleanText(body.name, 120);
  const category = cleanText(body.category, 80);
  const price = Number(body.price);
  const cost = Number(body.cost ?? 0);
  const stock = Number(body.stock);
  const size = cleanText(body.size, 40);
  const image = cleanText(body.image, 500);
  const description = cleanText(body.description, 1000);
  const top = cleanText(body.top, 160);
  const heart = cleanText(body.heart, 160);
  const base = cleanText(body.base, 160);
  if (!name) throw new Error('Product name is required.');
  if (!category) throw new Error('Product category is required.');
  if (!Number.isFinite(price) || price <= 0) throw new Error('Price must be greater than 0.');
  if (!Number.isFinite(cost) || cost < 0) throw new Error('Cost must be 0 or greater.');
  if (!Number.isInteger(stock) || stock < 0) throw new Error('Stock must be a non-negative whole number.');
  return { name, category, price, cost, stock, size, image, description, top, heart, base };
}

function markOrderPaid(order, receipt = '', resultDesc = 'Success') {
  if (!order || order.paymentStatus === 'paid') return;
  order.paymentStatus = 'paid';
  order.mpesaResult = cleanText(resultDesc, 200);
  if (receipt) order.mpesaReceipt = receipt;
  for (const it of order.items) {
    const product = store.products.find(p => p.id === it.id);
    if (product) { product.stock = Math.max(0, product.stock - it.qty); product.lowStockAlerted = false; }
  }
  persist();
  checkLowStock();
}

const publicSettings = () => ({
  whatsapp: store.settings.whatsapp || env.WHATSAPP_NUMBER || '',
  mpesaTill: store.settings.mpesaTill || '',
  instagram: store.settings.instagram || env.INSTAGRAM_URL || '',
  facebook: store.settings.facebook || env.FACEBOOK_URL || '',
  tiktok: store.settings.tiktok || env.TIKTOK_URL || '',
  email: store.settings.email || env.ALERT_EMAIL || 'maisonpresi@gmail.com',
  announcement: store.settings.announcement || '',
  deliveryFee: Number(store.settings.deliveryFee ?? env.DELIVERY_FEE ?? 250),
  nairobiDeliveryFee: Number(store.settings.nairobiDeliveryFee ?? 150),
  outsideNairobiFee: Number(store.settings.outsideNairobiFee ?? 500),
  mpesaReady: Boolean(DARAJA_CONSUMER_KEY && DARAJA_CONSUMER_SECRET && DARAJA_SHORTCODE && DARAJA_PASSKEY && DARAJA_CALLBACK_TOKEN),
});

app.get('/health', (req, res) => res.json({ ok: true, env: DARAJA_ENV, tillNumber: DARAJA_TILL_NUMBER, configured: missing.length === 0 && darajaMissing.length === 0 }));

app.get('/api/settings', (req, res) => res.json(publicSettings()));
app.get('/api/products', (req, res) => res.json(store.products));
app.get('/api/products/:id', (req, res) => {
  const product = store.products.find(p => p.id === req.params.id);
  return product ? res.json(product) : res.status(404).json({ error: 'Not found' });
});

app.get('/api/admin/orders', requireAdmin, (req, res) => res.json(store.orders));
app.get('/api/admin/users', requireAdmin, (req, res) => res.json(store.users.map(u => ({ id: u.id, name: u.name, email: u.email, role: u.role, createdAt: u.createdAt }))));
app.patch('/api/admin/users/:id', requireAdmin, (req, res) => {
  const u = store.users.find(x => x.id === req.params.id);
  if (!u) return res.status(404).json({ error: 'User not found' });
  if (req.body.name !== undefined) u.name = cleanText(req.body.name, 100);
  if (req.body.email !== undefined) u.email = cleanText(req.body.email, 200).toLowerCase();
  if (req.body.role !== undefined) u.role = req.body.role;
  persist();
  res.json(u);
});
app.delete('/api/admin/users/:id', requireAdmin, (req, res) => {
  const i = store.users.findIndex(x => x.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: 'Not found' });
  store.users.splice(i, 1); persist(); res.json({ ok: true });
});

app.post('/api/admin/products', requireAdmin, (req, res) => {
  try {
    const p = { id: crypto.randomUUID(), ...validProduct(req.body) };
    store.products.unshift(p);
    persist();
    checkLowStock();
    res.status(201).json(p);
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.put('/api/admin/products/:id', requireAdmin, (req, res) => {
  const i = store.products.findIndex(p => p.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: 'Product not found' });
  try { store.products[i] = { ...store.products[i], ...validProduct(req.body), lowStockAlerted: false }; persist(); checkLowStock(); res.json(store.products[i]); } catch (e) { res.status(400).json({ error: e.message }); }
});
app.delete('/api/admin/products/:id', requireAdmin, (req, res) => {
  const i = store.products.findIndex(p => p.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: 'Not found' });
  store.products.splice(i, 1); persist(); res.json({ ok: true });
});

app.patch('/api/admin/orders/:id', requireAdmin, (req, res) => {
  const o = store.orders.find(o => o.id === req.params.id);
  if (!o) return res.status(404).json({ error: 'Not found' });
  if (!['new', 'processing', 'dispatched', 'completed', 'cancelled'].includes(req.body.status)) return res.status(400).json({ error: 'Invalid status' });
  o.status = req.body.status; persist(); res.json(o);
});

app.get('/api/ratings', (req, res) => {
  const productId = req.query.productId;
  if (productId) return res.json(store.ratings.filter(r => r.productId === productId));
  res.json(store.ratings);
});
app.get('/api/ratings/product/:id', (req, res) => res.json(store.ratings.filter(r => r.productId === req.params.id)));
app.post('/api/ratings', requireCustomer, (req, res) => {
  const { productId, rating, comment } = req.body || {};
  if (!productId || !rating || rating < 1 || rating > 5) return res.status(400).json({ error: 'Product and rating (1-5) are required.' });
  const product = store.products.find(p => p.id === productId);
  if (!product) return res.status(404).json({ error: 'Product not found.' });
  const hasDeliveredOrder = store.orders.some(o => (o.userId === req.session.customer.id || o.customer === req.session.customer.name) && o.status === 'completed' && o.items.some(i => i.id === productId));
  if (!hasDeliveredOrder) return res.status(403).json({ error: 'You can only rate products after they have been delivered.' });
  const existing = store.ratings.find(r => r.productId === productId && r.userId === req.session.customer.id);
  if (existing) return res.status(409).json({ error: 'You have already rated this product.' });
  const ratingObj = { id: crypto.randomUUID(), productId, userId: req.session.customer.id, userName: req.session.customer.name, userEmail: req.session.customer.email, rating: Number(rating), comment: cleanText(comment, 500) || '', createdAt: new Date().toISOString() };
  store.ratings.push(ratingObj); persist();
  res.status(201).json(ratingObj);
});
app.get('/api/admin/ratings', requireAdmin, (req, res) => res.json(store.ratings));

app.get('/api/admin/low-stock', requireAdmin, (req, res) => res.json(checkLowStock()));

app.post('/api/admin/settings', requireAdmin, (req, res) => {
  const allowed = ['whatsapp', 'mpesaTill', 'instagram', 'facebook', 'tiktok', 'email', 'announcement', 'deliveryFee', 'nairobiDeliveryFee', 'outsideNairobiFee'];
  allowed.forEach(k => { if (req.body[k] !== undefined) store.settings[k] = req.body[k]; });
  persist(); res.json(store.settings);
});

const upload = multer({ storage: multer.diskStorage({ destination: uploads, filename: (req, file, cb) => cb(null, crypto.randomUUID() + '.' + (file.mimetype === 'image/png' ? 'png' : file.mimetype === 'image/webp' ? 'webp' : 'jpg')) }), limits: { fileSize: 3 * 1024 * 1024 }, fileFilter: (req, file, cb) => cb(null, ['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) });
app.post('/api/admin/upload', requireAdmin, upload.single('image'), (req, res) => req.file ? res.json({ url: '/uploads/' + req.file.filename }) : res.status(400).json({ error: 'Upload JPEG, PNG or WEBP under 3MB.' }));

function orderFromBody(body, customer) {
  const customerName = cleanText(body.customer, 100) || (customer ? customer.name : 'Guest');
  const phone = cleanText(body.phone, 22);
  const address = cleanText(body.address, 240);
  const notes = cleanText(body.notes, 240);
  if (!customerName || !/^\+?\d[\d\s-]{8,17}$/.test(phone) || !address) throw Error('Enter your name, valid phone and delivery address.');
  if (!Array.isArray(body.items) || !body.items.length || body.items.length > 40) throw Error('Cart is empty or too large.');
  const items = body.items.map(x => { const p = store.products.find(p => p.id === x.id); const qty = Number(x.qty); if (!p || !Number.isInteger(qty) || qty < 1 || qty > p.stock || qty > 30) throw Error('A cart item is unavailable or exceeds stock.'); return { id: p.id, name: p.name, qty, price: p.price }; });
  const deliveryFee = Number(store.settings.deliveryFee ?? env.DELIVERY_FEE ?? 0);
  const total = items.reduce((s, p) => s + p.qty * p.price, 0) + deliveryFee;
  return { id: 'MP-' + Date.now().toString(36).toUpperCase() + '-' + crypto.randomBytes(2).toString('hex').toUpperCase(), customer: customerName, phone, address, notes, items, total, deliveryFee, method: body.method === 'mpesa' ? 'mpesa' : 'whatsapp', paymentStatus: 'unpaid', status: 'new', createdAt: new Date().toISOString(), userId: customer ? customer.id : null };
}

app.post('/api/orders', rateLimit({ windowMs: 60 * 60 * 1000, limit: 25 }), async (req, res) => {
  try {
    let customer = null;
    if (req.session.customer) customer = { id: req.session.customer.id, name: req.session.customer.name, email: req.session.customer.email };
    const order = orderFromBody(req.body, customer);
    if (order.method === 'whatsapp' && !publicSettings().whatsapp) throw Error('WhatsApp ordering is not configured.');
    if (order.method === 'mpesa' && !publicSettings().mpesaReady) throw Error('M-Pesa checkout is not configured yet.');
    if (order.method === 'mpesa') {
      const msisdn = normalizePhone(order.phone);
      if (!/^254[17]\d{8}$/.test(msisdn)) throw Error('Enter a Kenyan M-Pesa phone number.');
      order.phone = msisdn;
    }
    store.orders.unshift(order);
    persist();
    checkLowStock();
    if (order.method === 'mpesa') {
      try {
        const details = await mpesaStkPush(order);
        order.checkoutRequestId = details.CheckoutRequestID;
        order.paymentStatus = 'pending';
        transactions.set(details.CheckoutRequestID, { status: 'PENDING', createdAt: Date.now(), orderId: order.id });
        persist();
      } catch (e) {
        order.paymentStatus = 'error'; persist();
        return res.status(502).json({ error: 'M-Pesa STK push failed: ' + e.message, orderId: order.id });
      }
    }
    res.status(201).json({ id: order.id, total: order.total, method: order.method, items: order.items, customer: order.customer, address: order.address, deliveryFee: order.deliveryFee, whatsapp: publicSettings().whatsapp, paymentStatus: order.paymentStatus, checkoutRequestId: order.checkoutRequestId });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

async function mpesaStkPush(order) {
  const phone = normalizePhone(order.phone);
  if (!/^254[17]\d{8}$/.test(phone)) throw Error('Invalid Kenyan M-Pesa phone number.');
  order.phone = phone;
  const token = await getDarajaAccessToken();
  const timestamp = getDarajaTimestamp();
  const password = Buffer.from(`${DARAJA_SHORTCODE}${DARAJA_PASSKEY}${timestamp}`).toString('base64');
  const callback = DARAJA_CALLBACK_URL || (env.SITE_URL || '').replace(/\/$/, '') + '/api/mpesa/callback/' + DARAJA_CALLBACK_TOKEN;
  if (!callback.startsWith('https://') && DARAJA_ENV !== 'sandbox') throw Error('Production requires HTTPS SITE_URL');
  const payload = { BusinessShortCode: DARAJA_SHORTCODE, Password: password, Timestamp: timestamp, TransactionType: 'CustomerBuyGoodsOnline', Amount: Math.ceil(order.total), PartyA: order.phone, PartyB: DARAJA_TILL_NUMBER, PhoneNumber: order.phone, CallBackURL: callback, AccountReference: order.id.slice(0, 12), TransactionDesc: 'Maison Presi' };
  const r = await fetch(`${DARAJA_BASE_URL}/mpesa/stkpush/v1/processrequest`, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const json = await r.json();
  if (!r.ok || json.ResponseCode !== '0') throw Error(json.errorMessage || json.ResponseDescription || 'STK request rejected');
  return json;
}

async function getDarajaAccessToken() {
  const auth = Buffer.from(`${DARAJA_CONSUMER_KEY}:${DARAJA_CONSUMER_SECRET}`).toString('base64');
  const a = await fetch(`${DARAJA_BASE_URL}/oauth/v1/generate?grant_type=client_credentials`, { headers: { Authorization: 'Basic ' + auth } });
  if (!a.ok) { const body = await a.text(); throw Error('Could not authenticate Daraja: HTTP ' + a.status + ' ' + body); }
  const { access_token } = await a.json();
  return access_token;
}

function getDarajaTimestamp(date = new Date()) {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function normalizePhone(raw) {
  let digits = String(raw || '').replace(/\D/g, '');
  if (digits.startsWith('0')) digits = '254' + digits.slice(1);
  else if (digits.length === 9 && (digits.startsWith('7') || digits.startsWith('1'))) digits = '254' + digits;
  return digits;
}

app.post('/api/mpesa/callback/:token', (req, res) => {
  if (!DARAJA_CALLBACK_TOKEN || req.params.token !== DARAJA_CALLBACK_TOKEN) return res.sendStatus(404);
  const cb = req.body?.Body?.stkCallback;
  if (!cb?.CheckoutRequestID) return res.status(400).json({ error: 'Invalid callback' });
  const tx = transactions.get(cb.CheckoutRequestID);
  const order = store.orders.find(o => o.checkoutRequestId === cb.CheckoutRequestID);
  const items = cb.CallbackMetadata?.Item || [];
  const receipt = items.find((i) => i.Name === 'MpesaReceiptNumber')?.Value || '';
  const paidAmount = Number(items.find((i) => i.Name === 'Amount')?.Value ?? 0);
  if (order && order.paymentStatus !== 'paid') {
    if (cb.ResultCode === 0) {
      if (paidAmount < Math.ceil(order.total)) {
        order.paymentStatus = 'amount_mismatch';
        order.mpesaResult = `Expected ${Math.ceil(order.total)}, received ${paidAmount}`;
        if (receipt) order.mpesaReceipt = receipt;
        persist();
      } else {
        markOrderPaid(order, receipt, cb.ResultDesc);
      }
    } else {
      order.paymentStatus = 'failed';
      order.mpesaResult = cleanText(cb.ResultDesc, 200);
      persist();
    }
  }
  if (tx) {
    tx.status = cb.ResultCode === 0 ? (order && order.paymentStatus === 'amount_mismatch' ? 'AMOUNT_MISMATCH' : 'PAID') : 'FAILED';
    tx.ResultCode = cb.ResultCode;
    tx.ResultDesc = cleanText(cb.ResultDesc, 200);
    if (receipt) tx.receipt = receipt;
    if (paidAmount) tx.amount = paidAmount;
  }
  res.json({ ResultCode: 0, ResultDesc: 'Accepted' });
});

app.get('/api/mpesa/callback/:token', async (req, res) => {
  const id = req.params.checkoutRequestId;
  const tx = transactions.get(id);
  const order = store.orders.find(o => o.checkoutRequestId === id);
  if (tx && (tx.status === 'PAID' || tx.status === 'FAILED' || tx.status === 'AMOUNT_MISMATCH')) return res.json(tx);
  if (order && order.paymentStatus === 'paid') return res.json({ status: 'PAID', ResultCode: 0, ResultDesc: order.mpesaResult || 'Success', receipt: order.mpesaReceipt || '' });
  if (order && order.paymentStatus === 'amount_mismatch') return res.json({ status: 'AMOUNT_MISMATCH', ResultCode: 0, ResultDesc: order.mpesaResult || 'Amount mismatch', receipt: order.mpesaReceipt || '' });
  if (order && order.paymentStatus === 'failed') return res.json({ status: 'FAILED', ResultDesc: order.mpesaResult || 'Payment failed' });
  try {
    const token = await getDarajaAccessToken();
    const timestamp = getDarajaTimestamp();
    const password = Buffer.from(`${DARAJA_SHORTCODE}${DARAJA_PASSKEY}${timestamp}`).toString('base64');
    const r = await fetch(`${DARAJA_BASE_URL}/mpesa/stkpushquery/v1/query`, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ BusinessShortCode: DARAJA_SHORTCODE, Password: password, Timestamp: timestamp, CheckoutRequestID: id }) });
    const data = await r.json();
    if (String(data.ResultCode) === '0') {
      if (order) markOrderPaid(order, order.mpesaReceipt || '', data.ResultDesc);
      const updated = { ...(tx || {}), status: 'PAID', ResultCode: 0, ResultDesc: data.ResultDesc };
      transactions.set(id, updated);
      return res.json(updated);
    }
    if (data.ResultCode !== undefined && String(data.ResultCode) !== '0') {
      if (order && order.paymentStatus !== 'paid') { order.paymentStatus = 'failed'; order.mpesaResult = cleanText(data.ResultDesc, 200); persist(); }
      const updated = { ...(tx || {}), status: 'FAILED', ResultCode: data.ResultCode, ResultDesc: data.ResultDesc };
      transactions.set(id, updated);
      return res.json(updated);
    }
  } catch {}
  res.json(tx || { status: 'PENDING' });
});

app.use('/api', (err, req, res, next) => {
  if (err instanceof multer.MulterError) return res.status(400).json({ error: err.message });
  res.status(500).json({ error: 'Server error' });
});

app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));

app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(Number(env.PORT || 3000), () => {
  console.log('Maison Presi running at http://localhost:' + (env.PORT || 3000));
  console.log('MPESA DEBUG: consumerKey=', Boolean(DARAJA_CONSUMER_KEY), 'secret=', Boolean(DARAJA_CONSUMER_SECRET), 'shortcode=', DARAJA_SHORTCODE, 'till=', DARAJA_TILL_NUMBER, 'passkey=', Boolean(DARAJA_PASSKEY), 'env=', DARAJA_ENV);
});