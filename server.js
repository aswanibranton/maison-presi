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
import { initDatabase } from './db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const dataFile = path.join(__dirname, 'data', 'store.json');
const uploads = path.join(__dirname, 'public', 'uploads');
fs.mkdirSync(uploads, { recursive: true });
fs.mkdirSync(path.dirname(dataFile), { recursive: true });

// Environment validation
const env = process.env;
const missing = [];
if (!env.SESSION_SECRET || env.SESSION_SECRET === 'REPLACE_WITH_LONG_RANDOM_SESSION_SECRET') missing.push('SESSION_SECRET');
if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD === 'REPLACE_WITH_STRONG_PASSWORD') missing.push('ADMIN_PASSWORD');
if (!env.SITE_URL) missing.push('SITE_URL');
if (missing.length) {
  console.warn(`⚠️  Missing required env vars: ${missing.join(', ')}`);
}

const isRealDarajaVal = (v) => {
  const s = String(v || '').trim();
  return Boolean(s && !/^your_/i.test(s) && !/^REPLACE_/i.test(s));
};

// Daraja M-Pesa config
const DARAJA_CONSUMER_KEY = env.DARAJA_CONSUMER_KEY || env.MPESA_CONSUMER_KEY;
const DARAJA_CONSUMER_SECRET = env.DARAJA_CONSUMER_SECRET || env.MPESA_CONSUMER_SECRET;
const DARAJA_SHORTCODE = env.DARAJA_SHORTCODE || env.MPESA_SHORTCODE || '5144060';
const DARAJA_TILL_NUMBER = env.DARAJA_TILL_NUMBER || env.MPESA_TILL || '4552800';
const DARAJA_PASSKEY = env.DARAJA_PASSKEY || env.MPESA_PASSKEY;
const DARAJA_CALLBACK_TOKEN = env.DARAJA_CALLBACK_TOKEN || env.MPESA_CALLBACK_TOKEN;
const DARAJA_CALLBACK_URL = env.DARAJA_CALLBACK_URL || null;
const DARAJA_ENV = env.DARAJA_ENV || env.MPESA_ENV || 'production';
const DARAJA_BASE_URL = DARAJA_ENV === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke';
const DARAJA_TX_TYPE = env.MPESA_TRANSACTION_TYPE || (DARAJA_ENV === 'sandbox' ? 'CustomerPayBillOnline' : 'CustomerBuyGoodsOnline');

const darajaMissing = [];
if (!isRealDarajaVal(DARAJA_CONSUMER_KEY)) darajaMissing.push('DARAJA_CONSUMER_KEY');
if (!isRealDarajaVal(DARAJA_CONSUMER_SECRET)) darajaMissing.push('DARAJA_CONSUMER_SECRET');
if (!isRealDarajaVal(DARAJA_SHORTCODE)) darajaMissing.push('DARAJA_SHORTCODE');
if (!isRealDarajaVal(DARAJA_PASSKEY)) darajaMissing.push('DARAJA_PASSKEY');
if (!isRealDarajaVal(DARAJA_CALLBACK_TOKEN)) darajaMissing.push('DARAJA_CALLBACK_TOKEN');
if (darajaMissing.length) {
  console.warn(`⚠️  Missing or placeholder Daraja env vars: ${darajaMissing.join(', ')}`);
} else {
  console.log(`✅  M-Pesa Daraja configured: ${DARAJA_ENV} shortcode ${DARAJA_SHORTCODE} till ${DARAJA_TILL_NUMBER}`);
}

const GOOGLE_CLIENT_ID = env.GOOGLE_CLIENT_ID || '';
const RUNTIME_SECRET =
  env.SESSION_SECRET && env.SESSION_SECRET !== 'REPLACE_WITH_LONG_RANDOM_SESSION_SECRET'
    ? env.SESSION_SECRET
    : crypto.randomBytes(32).toString('hex');

const emailConfigured = () =>
  Boolean(
    env.RESEND_API_KEY ||
      env.BREVO_API_KEY ||
      env.EMAIL_WEBHOOK_URL ||
      (env.SMTP_USER &&
        env.SMTP_PASS &&
        !String(env.SMTP_USER).startsWith('REPLACE_') &&
        !String(env.SMTP_PASS).startsWith('REPLACE_'))
  );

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
  connectionTimeout: 6000,
  greetingTimeout: 6000,
  auth: env.SMTP_USER && env.SMTP_PASS ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
});

async function sendLowStockAlert(product) {
  const msg = `MAISON PRESI LOW STOCK ALERT\nProduct: ${product.name} (${product.category || 'Catalogue'})\nRemaining Stock: ${product.stock}\nPlease restock soon.`;
  if (emailConfigured()) {
    try {
      await sendSystemEmail({
        to: env.ALERT_EMAIL || ALERT_TARGET_EMAIL,
        subject: `Low Stock Alert: ${product.name}`,
        text: msg,
        fromName: 'Maison Presi',
      });
    } catch (e) {
      console.error('Low stock email failed:', e.message);
    }
  }
  try {
    await sendAutomaticWhatsAppAlert(msg);
  } catch (e) {
    console.error('Low stock WhatsApp failed:', e.message);
  }
}

function checkLowStock() {
  const low = store.products.filter((p) => p.stock < 4 && p.stock >= 0);
  low.forEach((p) => {
    if (!p.lowStockAlerted) {
      p.lowStockAlerted = true;
      sendLowStockAlert(p);
    }
  });
  return low;
}

const persist = () => {
  try {
    dbHandle.persistStore(store);
  } catch (err) {
    console.error('Failed to persist store to database:', err.message);
    reportSystemAlert({
      severity: 'critical',
      sector: 'database',
      title: 'Database Persistence Failure',
      detail: err.message,
      context: { dbPath: dbHandle?.dbPath },
    }).catch(() => {});
    throw new Error('Could not save data safely.');
  }
};

const sampleProducts = [
  { id: 'p1', name: 'Presi Royal Oud EDP', category: 'Men', price: 6500, cost: 3400, stock: 12, size: '50 ml', image: 'https://images.unsplash.com/photo-1594035910387-fea47794261f?auto=format&fit=crop&w=800&q=80', description: 'A commanding evening fragrance blending smoky agarwood, warm saffron, and amber.' },
  { id: 'p2', name: 'Velvet Rose Elixir', category: 'Ladies', price: 5800, cost: 2900, stock: 3, size: '50 ml', image: 'https://images.unsplash.com/photo-1588405748880-12d1d2a59f75?auto=format&fit=crop&w=800&q=80', description: 'Romantic petals of Damascus rose wrapped in creamy Madagascar vanilla and white musk.' },
  { id: 'p3', name: 'Amber Sovereign Unisex', category: 'Unisex', price: 7200, cost: 3800, stock: 8, size: '50 ml', image: 'https://images.unsplash.com/photo-1592945403244-b3fbafd7f539?auto=format&fit=crop&w=800&q=80', description: 'Balanced opulence crafted for anyone who loves golden amber, spice, and crisp citrus.' },
  { id: 'p4', name: 'Silk Glow Body Lotion', category: 'Lotions', price: 2800, cost: 1300, stock: 2, size: '200 ml', image: 'https://images.unsplash.com/photo-1608248543803-ba4f8c70ae0b?auto=format&fit=crop&w=800&q=80', description: 'Whipped shea butter, vitamin E, and sweet almond oil for 24-hour luminous hydration.' },
  { id: 'p5', name: 'Noir Intense Pour Homme', category: 'Men', price: 5500, cost: 2800, stock: 10, size: '50 ml', image: 'https://images.unsplash.com/photo-1523293182086-7651a899d37f?auto=format&fit=crop&w=800&q=80', description: 'Fresh black pepper and bergamot melting into deep leather and vetiver.' },
];

const dbHandle = await initDatabase({
  databaseUrl: env.DATABASE_URL,
  dataDir: path.dirname(dataFile),
  jsonFile: dataFile,
  sampleProducts,
  defaultSettings,
  defaultCarousel: [],
});
console.log(`✅  Database initialized: ${dbHandle.engine.toUpperCase()} (persistent=${dbHandle.persistent})`);
let store = dbHandle.store;

const decodeBasicEntities = (s) =>
  String(s ?? '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");

// Normalize any previously HTML-escaped product subcategories/images in DB
if (Array.isArray(store.products)) {
  let normalizedAny = false;
  store.products.forEach((p) => {
    if (p && typeof p.subcategory === 'string' && p.subcategory.includes('&amp;')) {
      p.subcategory = decodeBasicEntities(p.subcategory);
      normalizedAny = true;
    }
    if (p && typeof p.image === 'string' && p.image.includes('&amp;')) {
      p.image = decodeBasicEntities(p.image).replace(/&amp;/g, '&');
      normalizedAny = true;
    }
  });
  if (normalizedAny) persist();
}

const initialCarousel = [
  { id: 'c1', type: 'image', title: 'Maison Presi Signature Scents', subtitle: 'Curated fragrances & radiant skincare for men and ladies.', url: 'https://images.unsplash.com/photo-1541643600914-78b084683601?auto=format&fit=crop&w=1400&q=80' },
  { id: 'c2', type: 'image', title: 'Silky Skincare Rituals', subtitle: 'Nourishing lotions and serums for a luminous daily glow.', url: 'https://images.unsplash.com/photo-1608248597279-f99d160bfcbc?auto=format&fit=crop&w=1400&q=80' },
  { id: 'c3', type: 'image', title: 'Golden Hour Luxury', subtitle: 'Long-lasting Eau de Parfum crafted to leave an impression.', url: 'https://images.unsplash.com/photo-1592945403244-b3fbafd7f539?auto=format&fit=crop&w=1400&q=80' },
  { id: 'c4', type: 'image', title: 'Velvet Rose & Oud Collection', subtitle: 'Handpicked designer scents delivered across Nairobi & Kenya.', url: 'https://images.unsplash.com/photo-1588405748880-12d1d2a59f75?auto=format&fit=crop&w=1400&q=80' },
];
if (!store.carouselSeeded) {
  if (!Array.isArray(store.carousel) || store.carousel.length === 0) {
    store.carousel = [...initialCarousel];
  }
  store.carouselSeeded = true;
  persist();
}

function recordAdminAudit(action, target = '', details = '', actor = 'Admin') {
  try {
    dbHandle.addAuditLog({
      id: 'aud_' + crypto.randomUUID(),
      actor,
      action,
      target,
      details,
    });
  } catch (e) {
    console.error('Audit log write failed:', e.message);
  }
}

const ALERT_TARGET_EMAIL = (env.ALERT_EMAIL || env.ADMIN_EMAIL || 'maisonpresi@gmail.com').trim();
const ALERT_TARGET_WHATSAPP = String(env.WHATSAPP_NUMBER || '254716051865').replace(/\D/g, '');
const recentAlertSentAt = new Map();

function whatsappConfiguredMode() {
  if (env.WHATSAPP_CLOUD_TOKEN && env.WHATSAPP_PHONE_NUMBER_ID) return 'meta_cloud';
  if (env.WHATSAPP_CALLMEBOT_APIKEY) return 'callmebot';
  if (env.WHATSAPP_WEBHOOK_URL) return 'webhook';
  return 'none';
}

async function sendAutomaticWhatsAppAlert(text) {
  const mode = whatsappConfiguredMode();
  if (mode === 'none') return 'not_configured';
  try {
    if (mode === 'meta_cloud') {
      const r = await fetch(`https://graph.facebook.com/v20.0/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.WHATSAPP_CLOUD_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: ALERT_TARGET_WHATSAPP,
          type: 'text',
          text: { body: text.slice(0, 4000) },
        }),
      });
      return r.ok ? 'sent' : `failed:HTTP_${r.status}`;
    }
    if (mode === 'callmebot') {
      const apiKey = String(env.WHATSAPP_CALLMEBOT_APIKEY || '').trim();
      const url = `https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent(ALERT_TARGET_WHATSAPP)}&text=${encodeURIComponent(text.slice(0, 1200))}&apikey=${encodeURIComponent(apiKey)}`;
      const r = await fetch(url);
      const bodyTxt = await r.text().catch(() => '');
      if (r.ok && !/invalid|error|exceeded|paused|blocked/i.test(bodyTxt)) return 'sent';
      return `failed:${bodyTxt.replace(/<[^>]+>/g, ' ').trim().slice(0, 120) || 'HTTP_' + r.status}`;
    }
    if (mode === 'webhook') {
      const r = await fetch(env.WHATSAPP_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: ALERT_TARGET_WHATSAPP, message: text }),
      });
      return r.ok ? 'sent' : `failed:HTTP_${r.status}`;
    }
    return 'not_configured';
  } catch (e) {
    return `failed:${e.message}`;
  }
}

async function sendSystemEmail({ to, subject, text, html, fromName = 'Maison Presi Monitor' }) {
  if (!to) return 'not_configured';
  let lastError = '';
  if (env.BREVO_API_KEY) {
    try {
      const senderEmail = (env.BREVO_FROM_EMAIL || env.SMTP_USER || ALERT_TARGET_EMAIL).trim();
      const payload = {
        sender: { name: fromName, email: senderEmail },
        to: [{ email: to }],
        subject,
        textContent: text,
      };
      if (html) payload.htmlContent = html;
      const r = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'api-key': env.BREVO_API_KEY.trim(),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      if (r.ok) return 'sent';
      const errTxt = await r.text().catch(() => '');
      lastError = `failed:Brevo ${r.status}${errTxt ? ' ' + errTxt.slice(0, 200) : ''}`;
      console.error('Brevo email failed:', r.status, errTxt);
    } catch (e) {
      lastError = `failed:${e.message}`;
      console.error('Brevo email error:', e.message);
    }
  }
  if (env.EMAIL_WEBHOOK_URL) {
    try {
      const r = await fetch(env.EMAIL_WEBHOOK_URL.trim(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to, subject, text, html }),
        redirect: 'follow',
      });
      const rawTxt = await r.text().catch(() => '');
      let parsed = null;
      try {
        parsed = JSON.parse(rawTxt);
      } catch {}
      const looksLikeHtml = /^\s*<!doctype|^\s*<html/i.test(rawTxt);
      if (r.ok && !looksLikeHtml && (!parsed || parsed.success !== false)) return 'sent';
      const errMsg = looksLikeHtml
        ? 'Apps Script returned HTML (ensure Web App access is set to Anyone)'
        : parsed?.error || rawTxt.slice(0, 200) || `HTTP ${r.status}`;
      lastError = `failed:Webhook ${errMsg}`;
      console.error('Email webhook failed:', r.status, errMsg);
    } catch (e) {
      lastError = `failed:${e.message}`;
      console.error('Email webhook error:', e.message);
    }
  }
  if (env.RESEND_API_KEY) {
    try {
      const payload = {
        from: env.RESEND_FROM || 'Maison Presi <onboarding@resend.dev>',
        to: [to],
        subject,
        text,
      };
      if (html) payload.html = html;
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY.trim()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      if (r.ok) return 'sent';
      const errTxt = await r.text().catch(() => '');
      lastError = `failed:Resend ${r.status}${errTxt ? ' ' + errTxt.slice(0, 200) : ''}`;
      console.error('Resend email failed:', r.status, errTxt);
    } catch (e) {
      lastError = `failed:${e.message}`;
      console.error('Resend email error:', e.message);
    }
  }
  const smtpReady = Boolean(
    env.SMTP_USER &&
      env.SMTP_PASS &&
      !String(env.SMTP_USER).startsWith('REPLACE_') &&
      !String(env.SMTP_PASS).startsWith('REPLACE_')
  );
  if (!smtpReady) return lastError || 'not_configured';
  try {
    await transporter.sendMail({
      from: `"${fromName}" <${env.SMTP_USER}>`,
      to,
      subject,
      text,
      ...(html ? { html } : {}),
    });
    return 'sent';
  } catch (e) {
    console.error('Alert email failed:', e.message);
    return lastError ? `${lastError} | SMTP: ${e.message}` : `failed:${e.message}`;
  }
}

async function reportSystemAlert({
  severity = 'high',
  sector = 'system',
  title,
  detail = '',
  context = {},
  reportedBy = '',
  reportedByEmail = '',
  reportedByUserId = '',
  force = false,
}) {
  const alertId = 'alt_' + crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const cleanTitle = cleanText(title || 'System Alarm', 160);
  const cleanDetail = cleanText(detail || '', 800);
  const actorLabel = cleanText(reportedBy || reportedByEmail || context?.email || 'Guest / System', 120);
  const actorEmail = cleanText(reportedByEmail || context?.email || '', 200).toLowerCase();

  try {
    dbHandle.insertAlert({
      id: alertId,
      severity,
      sector,
      title: cleanTitle,
      detail: cleanDetail,
      context,
      emailStatus: 'pending',
      whatsappStatus: 'pending',
      resolved: false,
      createdAt,
      reportedBy: actorLabel,
      reportedByEmail: EMAIL_RE.test(actorEmail) ? actorEmail : '',
      reportedByUserId: cleanText(reportedByUserId || '', 80),
    });
  } catch (e) {
    console.error('Failed to store system alert:', e.message);
  }

  const dedupeKey = `${sector}:${cleanTitle}`;
  const lastAt = recentAlertSentAt.get(dedupeKey) || 0;
  if (!force && Date.now() - lastAt < 60 * 1000) {
    try {
      dbHandle.updateAlertDispatchStatus(alertId, { emailStatus: 'throttled', whatsappStatus: 'throttled' });
    } catch {}
    return { id: alertId, emailStatus: 'throttled', whatsappStatus: 'throttled' };
  }
  recentAlertSentAt.set(dedupeKey, Date.now());

  const customerName = cleanText(context?.customerName || context?.customer || '', 120);
  const mpesaPhone = cleanText(context?.mpesaPhone || context?.phone || '', 40);
  const accountEmail = cleanText(actorEmail || context?.accountEmail || '', 200).toLowerCase();

  const contextStr = Object.keys(context || {}).length ? JSON.stringify(context, null, 2) : 'None';
  const plainBody =
    `MAISON PRESI SYSTEM ALARM [${String(severity).toUpperCase()}]\n` +
    `Section: ${sector}\n` +
    `Reported Account: ${actorLabel}${accountEmail && !actorLabel.includes(accountEmail) ? ' (' + accountEmail + ')' : ''}\n` +
    (customerName ? `Customer Name: ${customerName}\n` : '') +
    (mpesaPhone ? `M-Pesa Number: ${mpesaPhone}\n` : '') +
    (accountEmail ? `Account Email: ${accountEmail}\n` : '') +
    `Issue: ${cleanTitle}\n` +
    `Details: ${cleanDetail}\n` +
    `Time: ${createdAt}\n` +
    `Context: ${contextStr}`;

  const emailStatus = await sendSystemEmail({
    to: ALERT_TARGET_EMAIL,
    subject: `[${String(severity).toUpperCase()}] ${sector}: ${cleanTitle}`,
    text: plainBody,
  });

  const isWhatsappAlert =
    ['mpesa', 'payment', 'checkout', 'inventory', 'stock'].includes(String(sector || '').toLowerCase()) ||
    /mpesa|payment|stk|low\s*stock/i.test(cleanTitle);
  const whatsappStatus = isWhatsappAlert
    ? await sendAutomaticWhatsAppAlert(plainBody)
    : 'email_only';
  try {
    dbHandle.updateAlertDispatchStatus(alertId, { emailStatus, whatsappStatus });
  } catch {}
  return { id: alertId, emailStatus, whatsappStatus };
}

const transactions = new Map();

// ==================== SECURITY, SESSION & STATELESS HMAC CSRF ====================
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
  })
);
app.use(express.json({ limit: '75kb' }));
app.use(
  session({
    name: 'mp.sid',
    secret: RUNTIME_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: 'auto',
      maxAge: 4 * 60 * 60 * 1000,
    },
  })
);
app.use('/api', rateLimit({ windowMs: 15 * 60 * 1000, limit: 350, standardHeaders: 'draft-7', legacyHeaders: false }));
app.get(['/', '/index.html'], (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});
app.get(['/admin', '/admin.html'], (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});
app.use(express.static(path.join(__dirname, 'public')));

const requireAdmin = (req, res, next) =>
  req.session.admin ? next() : res.status(401).json({ error: 'Please sign in as an administrator.' });
const requireCustomer = (req, res, next) =>
  req.session.customer ? next() : res.status(401).json({ error: 'Please sign in.' });

function createSignedCsrfToken() {
  const nonce = crypto.randomBytes(24).toString('hex');
  const sig = crypto.createHmac('sha256', RUNTIME_SECRET).update(nonce).digest('hex');
  return `${nonce}.${sig}`;
}

function verifySignedCsrfToken(token) {
  if (typeof token !== 'string' || !token.includes('.')) return false;
  const [nonce, sig] = token.split('.');
  if (!nonce || !sig || sig.length !== 64) return false;
  const expected = crypto.createHmac('sha256', RUNTIME_SECRET).update(nonce).digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expected, 'hex'));
  } catch {
    return false;
  }
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return out;
}

const mutating = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
app.use('/api', (req, res, next) => {
  const cookies = parseCookies(req.headers.cookie);
  let csrfToken = cookies['mp.csrf'];
  if (!verifySignedCsrfToken(csrfToken)) {
    csrfToken = req.session.csrfToken && verifySignedCsrfToken(req.session.csrfToken)
      ? req.session.csrfToken
      : createSignedCsrfToken();
    const isHttps = req.secure || req.get('x-forwarded-proto') === 'https';
    res.cookie('mp.csrf', csrfToken, {
      httpOnly: false,
      sameSite: 'lax',
      secure: isHttps,
      path: '/',
      maxAge: 4 * 60 * 60 * 1000,
    });
  }
  req.session.csrfToken = csrfToken;
  res.setHeader('X-CSRF-Token', csrfToken);

  if (mutating.has(req.method) && !req.path.startsWith('/mpesa/callback/')) {
    const origin = req.get('origin');
    const siteOrigin = new URL(env.SITE_URL || 'http://localhost:3000').origin;
    const hostOrigin = req.get('host') ? `${req.protocol}://${req.get('host')}` : '';
    if (origin && origin !== siteOrigin && origin !== hostOrigin) {
      return res.status(403).json({ error: 'Invalid request origin.' });
    }
    const headerToken = req.get('x-csrf-token') || req.body?._csrf;
    if (!verifySignedCsrfToken(headerToken)) {
      return res.status(403).json({ error: 'Invalid or missing CSRF token. Please refresh and try again.' });
    }
    if (cookies['mp.csrf'] && cookies['mp.csrf'] !== headerToken) {
      return res.status(403).json({ error: 'Invalid or missing CSRF token. Please refresh and try again.' });
    }
  }
  next();
});

const escapeHtml = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const cleanText = (s, n = 250) => escapeHtml(String(s ?? '').trim().slice(0, n));

const validatePasswordStrength = (password) => {
  const pwd = String(password ?? '');
  if (pwd.length < 8) return 'Password must be at least 8 characters.';
  if (pwd.length > 128) return 'Password is too long.';
  if (!/[A-Z]/.test(pwd)) return 'Password must contain at least one uppercase letter.';
  if (!/[0-9]/.test(pwd)) return 'Password must contain at least one number.';
  return null;
};

function validProduct(body = {}) {
  const name = cleanText(body.name, 120);
  const category = cleanText(decodeBasicEntities(body.category), 80);
  const subcategory = decodeBasicEntities(body.subcategory || '').replace(/[<>]/g, '').trim().slice(0, 80);
  const price = Number(body.price);
  const cost = Number(body.cost ?? 0);
  const stock = Number(body.stock);
  const size = cleanText(body.size, 40);
  const image = decodeBasicEntities(body.image || '').replace(/[<>"']/g, '').trim().slice(0, 500);
  const description = cleanText(body.description, 1000);
  const top = cleanText(body.top, 160);
  const heart = cleanText(body.heart, 160);
  const base = cleanText(body.base, 160);
  const wholesale = Boolean(body.wholesale) || String(category).toLowerCase() === 'wholesale';
  const wholesaleQty = Number(body.wholesaleQty || 1);
  const offerText = cleanText(body.offerText || '', 60);
  const offerDiscount = Math.min(95, Math.max(0, Number(body.offerDiscount || 0) || 0));
  const rawExp = String(body.offerExpiresAt || '').trim();
  const offerExpiresAt = rawExp && Number.isFinite(new Date(rawExp).getTime()) ? new Date(rawExp).toISOString() : '';
  const extraGroups = Array.isArray(body.extraGroups)
    ? body.extraGroups.map((g) => cleanText(g, 50)).filter(Boolean)
    : [];

  if (!name) throw new Error('Product name is required.');
  if (!category) throw new Error('Product category is required.');
  if (!Number.isFinite(price) || price <= 0) throw new Error('Price must be greater than 0.');
  if (!Number.isFinite(cost) || cost < 0) throw new Error('Cost must be 0 or greater.');
  if (!Number.isInteger(stock) || stock < 0) throw new Error('Stock must be a non-negative whole number.');

  return {
    name, category, subcategory, price, cost, stock, size, image, description,
    top, heart, base, wholesale, wholesaleQty,
    offerText, offerDiscount, offerExpiresAt, extraGroups,
  };
}

function getEffectiveProductPrice(p) {
  const basePrice = Number(p?.price || 0);
  const disc = Number(p?.offerDiscount || 0);
  if (disc > 0 && disc <= 95) {
    const exp = p?.offerExpiresAt ? new Date(p.offerExpiresAt).getTime() : null;
    if (!exp || exp > Date.now()) {
      return Math.max(1, Math.round(basePrice * (1 - disc / 100)));
    }
  }
  return basePrice;
}

function buildReceiptFromOrder(order) {
  const receiptNo = order.receiptNo || `RCP-${String(order.id || '').replace(/^MP-/, '')}`;
  order.receiptNo = receiptNo;
  return {
    receiptNo,
    orderId: order.id,
    customerName: order.customer || order.customerName || 'Guest',
    customerEmail: order.customerEmail || '',
    phone: order.phone || '',
    address: order.address || '',
    deliveryZone: order.deliveryZone || (order.isNairobiMetro ? 'Nairobi County & Metro' : 'Standard Delivery'),
    items: (order.items || []).map((it) => ({
      id: it.id,
      name: it.name,
      qty: Number(it.qty || 1),
      price: Number(it.price || 0),
      lineTotal: Number(it.qty || 1) * Number(it.price || 0),
    })),
    subtotal: Number(order.subtotal ?? (order.items || []).reduce((s, i) => s + Number(i.price || 0) * Number(i.qty || 1), 0)),
    discount: Number(order.discount || 0),
    deliveryFee: Number(order.deliveryFee || 0),
    total: Number(order.total || 0),
    method: order.method || 'whatsapp',
    status: order.status || 'Pending Payment',
    paymentStatus: order.paymentStatus || 'pending',
    mpesaReceipt: order.mpesaReceipt || '',
    tillNumber: DARAJA_TILL_NUMBER,
    createdAt: order.createdAt || new Date().toISOString(),
  };
}

function isOrderPaidRecord(order) {
  if (!order) return false;
  const st = String(order.status || '').toLowerCase();
  return Boolean(
    order.paymentStatus === 'paid' ||
      order.paymentConfirmed === true ||
      ['paid', 'dispatched', 'delivered', 'completed'].includes(st)
  );
}

function saveOrderReceipt(order) {
  if (!order?.id || !isOrderPaidRecord(order)) return null;
  const r = buildReceiptFromOrder(order);
  try {
    dbHandle.upsertReceipt(r);
  } catch (e) {
    console.error('Receipt save error:', e.message);
  }
  return r;
}

// Backfill receipts ONLY for paid orders on startup
try {
  for (const o of store.orders || []) {
    if (isOrderPaidRecord(o)) saveOrderReceipt(o);
  }
} catch {}

async function sendCustomerSms(phone, message) {
  const msisdn = normalizePhone(phone);
  if (!/^254[17]\d{8}$/.test(msisdn)) return 'invalid_phone';
  if (env.AFRICASTALKING_API_KEY && env.AFRICASTALKING_USERNAME) {
    try {
      const body = new URLSearchParams({
        username: env.AFRICASTALKING_USERNAME,
        to: `+${msisdn}`,
        message: message.slice(0, 480),
      });
      const r = await fetch('https://api.africastalking.com/version1/messaging', {
        method: 'POST',
        headers: {
          apiKey: env.AFRICASTALKING_API_KEY,
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body,
      });
      return r.ok ? 'sent' : `failed:HTTP_${r.status}`;
    } catch (e) {
      return `failed:${e.message}`;
    }
  }
  if (env.SMS_WEBHOOK_URL) {
    try {
      const r = await fetch(env.SMS_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: `+${msisdn}`, message }),
      });
      return r.ok ? 'sent' : `failed:HTTP_${r.status}`;
    } catch (e) {
      return `failed:${e.message}`;
    }
  }
  return 'not_configured';
}

async function sendCustomerPaymentHelpNotification(order, reason = '') {
  if (!order) return;
  const waDigits = String(store.settings.whatsapp || env.WHATSAPP_NUMBER || '254716051865').replace(/\D/g, '');
  const waLink = `https://wa.me/${waDigits}?text=${encodeURIComponent(
    `Hello Maison Presi, I need help completing payment for Order ${order.id} (KES ${Number(order.total || 0).toLocaleString()}).`
  )}`;
  const supportPhone = `+${waDigits}`;
  const msg =
    `Maison Presi: We noticed your payment for Order ${order.id} (KES ${Number(order.total || 0).toLocaleString()}) did not go through` +
    (reason ? ` (${reason})` : '') +
    `. Need help completing your purchase? Chat with us on WhatsApp: ${waLink} or call/WhatsApp ${supportPhone}. You can also pay via M-Pesa Buy Goods Till ${DARAJA_TILL_NUMBER}.`;

  let emailStatus = 'skipped';
  const targetEmail = (order.customerEmail || '').trim().toLowerCase();
  if (EMAIL_RE.test(targetEmail)) {
    emailStatus = await sendSystemEmail({
      to: targetEmail,
      subject: `Need help completing your Maison Presi Order ${order.id}?`,
      text: `Hello ${order.customer || 'Valued Customer'},\n\n${msg}\n\nThank you,\nMaison Presi`,
    });
  }
  const smsStatus = await sendCustomerSms(order.phone, msg);
  return { emailStatus, smsStatus, waLink, supportPhone };
}

function markOrderPaid(order, receipt = '', resultDesc = 'Success') {
  if (!order || order.paymentStatus === 'paid') return;
  order.paymentStatus = 'paid';
  order.status = 'Paid';
  order.paymentConfirmed = true;
  order.mpesaResult = cleanText(resultDesc, 200);
  if (receipt) order.mpesaReceipt = receipt;

  for (const it of order.items) {
    const product = store.products.find((p) => p.id === it.id);
    if (product) {
      product.stock = Math.max(0, product.stock - it.qty);
      product.lowStockAlerted = false;
    }
  }
  saveOrderReceipt(order);
  dbHandle.upsertOrder?.(order);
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
  deliveryFee: Number(store.settings.deliveryFee ?? env.DELIVERY_FEE ?? 300),
  nairobiDeliveryFee: Number(store.settings.nairobiDeliveryFee ?? 150),
  outsideNairobiFee: Number(store.settings.outsideNairobiFee ?? 500),
  customCategories: Array.isArray(store.settings.customCategories) ? store.settings.customCategories : [],
  mpesaReady: Boolean(
    isRealDarajaVal(DARAJA_CONSUMER_KEY) &&
      isRealDarajaVal(DARAJA_CONSUMER_SECRET) &&
      isRealDarajaVal(DARAJA_SHORTCODE) &&
      isRealDarajaVal(DARAJA_PASSKEY) &&
      isRealDarajaVal(DARAJA_CALLBACK_TOKEN)
  ),
  googleAuthReady: Boolean(GOOGLE_CLIENT_ID),
  googleClientId: GOOGLE_CLIENT_ID || null,
});

const DEFAULT_USER_PREFS = {
  darkMode: false,
  compactCards: false,
  reduceMotion: false,
  orderAlerts: true,
  promoAlerts: true,
  whatsappUpdates: true,
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const publicUser = (u) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  phone: u.phone || '',
  address: u.address || '',
  scentPreference: u.scentPreference || 'All',
  savedAddresses: Array.isArray(u.savedAddresses) ? u.savedAddresses : [],
  preferences: { ...DEFAULT_USER_PREFS, ...(u.preferences || {}) },
  hasPassword: Boolean(u.passwordHash),
  role: u.role || 'Customer',
  provider: u.provider || 'local',
  createdAt: u.createdAt,
  lastLoginAt: u.lastLoginAt || u.createdAt || '',
});

const hashResetToken = (rawToken) => crypto.createHash('sha256').update(String(rawToken)).digest('hex');

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts. Please try again in 15 minutes.' },
});

const resetLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many password reset requests. Please try again later.' },
});

async function sendPasswordResetEmail(toEmail, userName, resetUrl) {
  if (!emailConfigured()) {
    console.warn(`⚠️  Email not configured. Password reset link for ${toEmail}: ${resetUrl}`);
    return { sent: false, status: 'not_configured' };
  }
  const text = `Hello ${userName || 'there'},\n\nWe received a request to reset your Maison Presi password.\n\nReset your password using the link below (valid for 30 minutes):\n${resetUrl}\n\nIf you did not request this, you can safely ignore this email.`;
  const html = `
      <div style="font-family: Arial, sans-serif; max-width: 520px; margin: 0 auto; color: #3d124a; padding: 24px; border: 1px solid #efe2f3; border-radius: 16px;">
        <h2 style="margin: 0 0 8px; color: #5e2373;">Maison Presi</h2>
        <p style="font-size: 13px; color: #6b7280; margin: 0 0 20px;">Fragrance &bull; Beauty &bull; Lifestyle</p>
        <p style="font-size: 14px;">Hello ${cleanText(userName || 'there', 80)},</p>
        <p style="font-size: 14px; line-height: 1.6;">We received a request to reset the password for your Maison Presi account. Click the button below to choose a new password. This link expires in 30 minutes.</p>
        <p style="margin: 24px 0;">
          <a href="${resetUrl}" style="display: inline-block; padding: 12px 24px; border-radius: 8px; background: linear-gradient(90deg, #5e2373 0%, #d6458e 100%); color: #ffffff; text-decoration: none; font-weight: 600;">Reset Password</a>
        </p>
        <p style="font-size: 12px; color: #6b7280; word-break: break-all;">Or copy this link into your browser:<br />${resetUrl}</p>
        <p style="font-size: 12px; color: #9ca3af; margin-top: 24px;">If you did not request a password reset, you can safely ignore this email.</p>
      </div>
    `;
  const status = await sendSystemEmail({
    to: toEmail,
    subject: 'Reset your Maison Presi password',
    text,
    html,
    fromName: 'Maison Presi',
  });
  return { sent: status === 'sent', status };
}

function getMpesaCallbackUrl(req = null) {
  if (DARAJA_CALLBACK_URL && /^https?:\/\//i.test(DARAJA_CALLBACK_URL)) {
    return DARAJA_CALLBACK_URL.trim();
  }
  if (!DARAJA_CALLBACK_TOKEN) return '';

  const candidates = [
    env.RENDER_EXTERNAL_URL,
    env.SITE_URL,
    req?.get?.('host') ? `${req.get('x-forwarded-proto') || req.protocol}://${req.get('host')}` : '',
  ]
    .map((u) => String(u || '').trim().replace(/\/$/, ''))
    .filter(Boolean);

  // Prefer HTTPS URLs first (including auto-upgrading non-localhost http:// hosts like onrender.com)
  for (const raw of candidates) {
    if (raw.startsWith('https://')) {
      return `${raw}/api/mpesa/callback/${DARAJA_CALLBACK_TOKEN}`;
    }
    if (raw.startsWith('http://') && !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(raw)) {
      return `${raw.replace(/^http:\/\//i, 'https://')}/api/mpesa/callback/${DARAJA_CALLBACK_TOKEN}`;
    }
  }

  const first = candidates[0];
  return first ? `${first}/api/mpesa/callback/${DARAJA_CALLBACK_TOKEN}` : '';
}

// Health, CSRF & Public Settings
app.get(['/health', '/api/health'], (req, res) => {
  const callbackUrl = getMpesaCallbackUrl();
  res.json({
    ok: true,
    env: DARAJA_ENV,
    tillNumber: DARAJA_TILL_NUMBER,
    configured: missing.length === 0 && darajaMissing.length === 0,
    dbEngine: dbHandle.engine,
    persistentDb: dbHandle.persistent,
    imageStorage: env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_UPLOAD_PRESET ? 'cloudinary' : 'database',
    callbackHttpsReady: callbackUrl.startsWith('https://'),
  });
});
app.get('/api/csrf-token', (req, res) => {
  res.json({ csrfToken: req.session.csrfToken });
});
app.get('/api/settings', (req, res) => res.json(publicSettings()));

// ==================== CUSTOMER AUTHENTICATION & ACCOUNT ====================
app.get('/api/auth/me', (req, res) => {
  if (!req.session.customer?.id) return res.json({ user: null });
  const user = store.users.find((u) => u.id === req.session.customer.id);
  if (!user) {
    delete req.session.customer;
    return res.json({ user: null });
  }
  const safe = publicUser(user);
  req.session.customer = safe;
  res.json({ user: safe });
});

app.post('/api/auth/register', authLimiter, async (req, res) => {
  try {
    const name = cleanText(req.body?.name, 100);
    const email = cleanText(req.body?.email, 200).toLowerCase();
    const password = String(req.body?.password ?? '');

    if (name.length < 2) return res.status(400).json({ error: 'Please enter your full name.' });
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Please enter a valid email address.' });
    const pwdErr = validatePasswordStrength(password);
    if (pwdErr) return res.status(400).json({ error: pwdErr });

    const existing = store.users.find((u) => u.email.toLowerCase() === email);
    if (existing) {
      return res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const user = {
      id: 'u_' + crypto.randomUUID(),
      name,
      email,
      phone: '',
      address: '',
      role: 'Customer',
      provider: 'local',
      passwordHash,
      createdAt: new Date().toISOString(),
      lastLoginAt: new Date().toISOString(),
    };
    store.users.push(user);
    persist();

    const safe = publicUser(user);
    req.session.customer = safe;
    res.status(201).json({ user: safe });
  } catch (e) {
    console.error('Register error:', e.message);
    res.status(500).json({ error: 'Could not create account. Please try again.' });
  }
});

app.post('/api/auth/login', authLimiter, async (req, res) => {
  try {
    const email = cleanText(req.body?.email, 200).toLowerCase();
    const password = String(req.body?.password ?? '');

    if (!EMAIL_RE.test(email) || !password) {
      return res.status(400).json({ error: 'Please enter your email and password.' });
    }

    const user = store.users.find((u) => u.email.toLowerCase() === email);
    if (!user) {
      reportSystemAlert({ severity: 'medium', sector: 'auth', title: 'Customer Login Failed (Unknown Email)', detail: `Failed sign-in attempt for ${email}`, context: { email, ip: req.ip } }).catch(() => {});
      return res.status(401).json({ error: 'Invalid email or password.' });
    }
    if (!user.passwordHash) {
      reportSystemAlert({ severity: 'low', sector: 'auth', title: 'Customer Login Mismatch (Google Account)', detail: `Password sign-in attempted on Google account ${email}`, context: { email, ip: req.ip } }).catch(() => {});
      return res.status(401).json({ error: 'This account uses Google Sign-In. Please continue with Google or reset your password.' });
    }

    const ok = await bcrypt.compare(password, user.passwordHash);
    if (!ok) {
      reportSystemAlert({ severity: 'medium', sector: 'auth', title: 'Customer Login Failed (Wrong Password)', detail: `Wrong password entered for ${email}`, context: { email, ip: req.ip } }).catch(() => {});
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    user.lastLoginAt = new Date().toISOString();
    persist();
    const safe = publicUser(user);
    req.session.customer = safe;
    res.json({ user: safe });
  } catch (e) {
    console.error('Login error:', e.message);
    reportSystemAlert({ severity: 'high', sector: 'auth', title: 'Customer Login Exception', detail: e.message, context: { ip: req.ip } }).catch(() => {});
    res.status(500).json({ error: 'Could not sign in. Please try again.' });
  }
});

app.post('/api/auth/google', authLimiter, async (req, res) => {
  try {
    if (!GOOGLE_CLIENT_ID) {
      return res.status(503).json({
        error: 'Google Sign-In is not configured on the server yet. Please sign in with email and password.',
      });
    }
    const credential = String(req.body?.credential ?? '').trim();
    if (!credential) {
      return res.status(400).json({ error: 'Missing Google sign-in token.' });
    }

    const verifyRes = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`
    );
    if (!verifyRes.ok) {
      return res.status(401).json({ error: 'Invalid Google sign-in token.' });
    }
    const payload = await verifyRes.json();
    const validIssuer = payload.iss === 'accounts.google.com' || payload.iss === 'https://accounts.google.com';
    const verifiedEmail = payload.email_verified === true || payload.email_verified === 'true';
    const notExpired = Number(payload.exp) * 1000 > Date.now();

    if (payload.aud !== GOOGLE_CLIENT_ID || !validIssuer || !verifiedEmail || !notExpired) {
      return res.status(401).json({ error: 'Google token verification failed.' });
    }

    const email = cleanText(payload.email, 200).toLowerCase();
    const name = cleanText(payload.name || email.split('@')[0], 100);
    let user = store.users.find((u) => u.email.toLowerCase() === email);
    const nowIso = new Date().toISOString();
    if (!user) {
      user = {
        id: 'u_' + crypto.randomUUID(),
        name,
        email,
        phone: '',
        address: '',
        role: 'Customer',
        provider: 'google',
        googleSub: cleanText(payload.sub, 120),
        createdAt: nowIso,
        lastLoginAt: nowIso,
      };
      store.users.push(user);
    } else {
      user.googleSub = cleanText(payload.sub, 120);
      user.lastLoginAt = nowIso;
      if (!user.provider) user.provider = 'google';
      if (!user.name && name) user.name = name;
    }
    persist();

    const safe = publicUser(user);
    req.session.customer = safe;
    res.json({ user: safe });
  } catch (e) {
    console.error('Google auth error:', e.message);
    reportSystemAlert({ severity: 'high', sector: 'auth', title: 'Google Sign-In Failure', detail: e.message, context: { ip: req.ip } }).catch(() => {});
    res.status(500).json({ error: 'Google Sign-In failed. Please try again.' });
  }
});

app.post('/api/auth/logout', (req, res) => {
  delete req.session.customer;
  if (!req.session.admin) {
    req.session.destroy(() => {
      res.clearCookie('mp.sid');
      res.json({ ok: true });
    });
    return;
  }
  res.json({ ok: true });
});

app.patch('/api/auth/profile', requireCustomer, async (req, res) => {
  const user = store.users.find((u) => u.id === req.session.customer.id);
  if (!user) return res.status(404).json({ error: 'Account not found.' });

  const name = cleanText(req.body?.name, 100);
  const phone = cleanText(req.body?.phone, 24);
  const address = cleanText(req.body?.address, 240);
  const scentPreference = cleanText(req.body?.scentPreference, 60);
  if (name) user.name = name;
  if (req.body?.phone !== undefined) user.phone = phone;
  if (req.body?.address !== undefined) {
    user.address = address;
    const zone = address ? await resolveAndAnalyzeLocation({ address, lat: req.body?.lat, lng: req.body?.lng }) : null;
    if (zone) {
      user.lat = zone.lat;
      user.lng = zone.lng;
      user.locationZone = zone.zone;
    }
  }
  if (scentPreference) user.scentPreference = scentPreference;
  persist();

  const safe = publicUser(user);
  req.session.customer = safe;
  res.json({ user: safe });
});

app.post('/api/auth/addresses', requireCustomer, async (req, res) => {
  const user = store.users.find((u) => u.id === req.session.customer.id);
  if (!user) return res.status(404).json({ error: 'Account not found.' });

  const label = cleanText(req.body?.label, 40) || 'Delivery Address';
  const address = cleanText(req.body?.address, 240);
  const makeDefault = Boolean(req.body?.isDefault);
  if (address.length < 3) return res.status(400).json({ error: 'Please enter a valid delivery address.' });

  user.savedAddresses = Array.isArray(user.savedAddresses) ? user.savedAddresses : [];
  if (user.savedAddresses.length >= 6) {
    return res.status(400).json({ error: 'You can save up to 6 addresses.' });
  }

  const zone = await resolveAndAnalyzeLocation({ address, lat: req.body?.lat, lng: req.body?.lng });
  const isDefault = makeDefault || user.savedAddresses.length === 0;
  if (isDefault) {
    user.savedAddresses.forEach((a) => { a.isDefault = false; });
    user.address = address;
    user.lat = zone.lat;
    user.lng = zone.lng;
    user.locationZone = zone.zone;
  }
  user.savedAddresses.push({
    id: 'addr_' + crypto.randomUUID().slice(0, 8),
    label,
    address,
    lat: zone.lat,
    lng: zone.lng,
    isNairobiMetro: zone.isNairobiMetro,
    zone: zone.zone,
    deliveryFee: zone.deliveryFee,
    isDefault,
  });
  persist();

  const safe = publicUser(user);
  req.session.customer = safe;
  res.status(201).json({ user: safe });
});

app.patch('/api/auth/addresses/:id/default', requireCustomer, (req, res) => {
  const user = store.users.find((u) => u.id === req.session.customer.id);
  if (!user) return res.status(404).json({ error: 'Account not found.' });
  user.savedAddresses = Array.isArray(user.savedAddresses) ? user.savedAddresses : [];
  const target = user.savedAddresses.find((a) => a.id === req.params.id);
  if (!target) return res.status(404).json({ error: 'Address not found.' });

  user.savedAddresses.forEach((a) => { a.isDefault = a.id === target.id; });
  user.address = target.address;
  persist();

  const safe = publicUser(user);
  req.session.customer = safe;
  res.json({ user: safe });
});

app.delete('/api/auth/addresses/:id', requireCustomer, (req, res) => {
  const user = store.users.find((u) => u.id === req.session.customer.id);
  if (!user) return res.status(404).json({ error: 'Account not found.' });
  user.savedAddresses = Array.isArray(user.savedAddresses) ? user.savedAddresses : [];
  const idx = user.savedAddresses.findIndex((a) => a.id === req.params.id);
  if (idx < 0) return res.status(404).json({ error: 'Address not found.' });

  const [removed] = user.savedAddresses.splice(idx, 1);
  if (removed.isDefault && user.savedAddresses.length > 0) {
    user.savedAddresses[0].isDefault = true;
    user.address = user.savedAddresses[0].address;
  } else if (removed.isDefault) {
    user.address = '';
  }
  persist();

  const safe = publicUser(user);
  req.session.customer = safe;
  res.json({ user: safe });
});

app.patch('/api/auth/preferences', requireCustomer, (req, res) => {
  const user = store.users.find((u) => u.id === req.session.customer.id);
  if (!user) return res.status(404).json({ error: 'Account not found.' });

  const current = { ...DEFAULT_USER_PREFS, ...(user.preferences || {}) };
  const next = { ...current };
  for (const key of Object.keys(DEFAULT_USER_PREFS)) {
    if (typeof req.body?.[key] === 'boolean') next[key] = req.body[key];
  }
  user.preferences = next;
  persist();

  const safe = publicUser(user);
  req.session.customer = safe;
  res.json({ user: safe });
});

app.post('/api/auth/change-password', requireCustomer, async (req, res) => {
  try {
    const user = store.users.find((u) => u.id === req.session.customer.id);
    if (!user) return res.status(404).json({ error: 'Account not found.' });

    const currentPassword = String(req.body?.currentPassword ?? '');
    const newPassword = String(req.body?.newPassword ?? '');

    const pwdErr = validatePasswordStrength(newPassword);
    if (pwdErr) return res.status(400).json({ error: pwdErr });

    if (user.passwordHash) {
      if (!currentPassword) {
        return res.status(400).json({ error: 'Please enter your current password.' });
      }
      const match = await bcrypt.compare(currentPassword, user.passwordHash);
      if (!match) {
        return res.status(401).json({ error: 'Current password is incorrect.' });
      }
    }

    user.passwordHash = await bcrypt.hash(newPassword, 12);
    persist();

    const safe = publicUser(user);
    req.session.customer = safe;
    res.json({ ok: true, user: safe, message: 'Password updated successfully.' });
  } catch (e) {
    console.error('Change password error:', e.message);
    res.status(500).json({ error: 'Could not update password.' });
  }
});

app.get('/api/auth/export', requireCustomer, (req, res) => {
  const user = store.users.find((u) => u.id === req.session.customer.id);
  if (!user) return res.status(404).json({ error: 'Account not found.' });

  const uid = user.id;
  const uemail = String(user.email || '').toLowerCase();
  const orders = store.orders.filter(
    (o) => o.userId === uid || (uemail && String(o.customerEmail || '').toLowerCase() === uemail)
  );
  const ratings = store.ratings.filter((r) => r.userId === uid);

  res.setHeader('Content-Disposition', 'attachment; filename="maison-presi-account-data.json"');
  res.json({
    exportedAt: new Date().toISOString(),
    account: publicUser(user),
    orders,
    ratings,
  });
});

app.delete('/api/auth/account', requireCustomer, async (req, res) => {
  try {
    const idx = store.users.findIndex((u) => u.id === req.session.customer.id);
    if (idx < 0) return res.status(404).json({ error: 'Account not found.' });
    const user = store.users[idx];

    if (user.passwordHash) {
      const password = String(req.body?.password ?? '');
      if (!password) return res.status(400).json({ error: 'Enter your password to confirm deletion.' });
      const ok = await bcrypt.compare(password, user.passwordHash);
      if (!ok) return res.status(401).json({ error: 'Incorrect password.' });
    } else if (String(req.body?.confirmText ?? '').trim().toUpperCase() !== 'DELETE') {
      return res.status(400).json({ error: 'Type DELETE to confirm account deletion.' });
    }

    store.users.splice(idx, 1);
    store.resetTokens = store.resetTokens.filter((t) => t.userId !== user.id);
    persist();

    delete req.session.customer;
    if (!req.session.admin) {
      req.session.destroy(() => {
        res.clearCookie('mp.sid');
        res.json({ ok: true });
      });
      return;
    }
    res.json({ ok: true });
  } catch (e) {
    console.error('Delete account error:', e.message);
    res.status(500).json({ error: 'Could not delete account.' });
  }
});

app.get('/api/auth/orders', requireCustomer, (req, res) => {
  const uid = req.session.customer.id;
  const uemail = String(req.session.customer.email || '').toLowerCase();
  const mine = store.orders.filter(
    (o) => o.userId === uid || (uemail && String(o.customerEmail || '').toLowerCase() === uemail)
  );
  res.json(mine);
});

app.post('/api/auth/forgot-password', resetLimiter, async (req, res) => {
  try {
    const email = cleanText(req.body?.email, 200).toLowerCase();
    if (!EMAIL_RE.test(email)) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }

    const genericMsg = 'If an account exists for that email, we have sent password reset instructions.';
    const user = store.users.find((u) => u.email.toLowerCase() === email);
    if (!user) {
      return res.json({ ok: true, message: genericMsg });
    }

    const now = Date.now();
    store.resetTokens = store.resetTokens.filter((t) => t.expiresAt > now && t.userId !== user.id);

    const rawToken = crypto.randomBytes(32).toString('hex');
    store.resetTokens.push({
      tokenHash: hashResetToken(rawToken),
      userId: user.id,
      createdAt: new Date(now).toISOString(),
      expiresAt: now + 30 * 60 * 1000,
    });
    persist();

    const rawBase =
      env.RENDER_EXTERNAL_URL ||
      env.SITE_URL ||
      `${req.get('x-forwarded-proto') || req.protocol}://${req.get('host')}`;
    const baseUrl = String(rawBase)
      .trim()
      .replace(/\/$/, '')
      .replace(/^http:\/\/([^/]+\.onrender\.com)/i, 'https://$1');
    const resetUrl = `${baseUrl}/?resetToken=${encodeURIComponent(rawToken)}`;

    const mailResult = await sendPasswordResetEmail(user.email, user.name, resetUrl);
    if (!mailResult.sent) {
      console.error('Password reset email failed:', mailResult.status);
      reportSystemAlert({
        severity: 'high',
        sector: 'auth',
        title: 'Password Reset Email Failed',
        detail: `Could not send password reset email to ${user.email}: ${mailResult.status}`,
        reportedBy: user.name || user.email,
        reportedByEmail: user.email,
        reportedByUserId: user.id,
      }).catch(() => {});
      return res.status(500).json({
        error: 'Could not send reset email right now. Please contact maisonpresi@gmail.com or try again later.',
      });
    }

    res.json({ ok: true, message: genericMsg });
  } catch (e) {
    console.error('Forgot password error:', e.message);
    res.status(500).json({ error: 'Could not process password reset request.' });
  }
});

app.post('/api/auth/reset-password', resetLimiter, async (req, res) => {
  try {
    const rawToken = String(req.body?.token ?? '').trim();
    const password = String(req.body?.password ?? '');

    if (!rawToken) return res.status(400).json({ error: 'Missing password reset token.' });
    const pwdErr = validatePasswordStrength(password);
    if (pwdErr) return res.status(400).json({ error: pwdErr });

    const now = Date.now();
    const tokenHash = hashResetToken(rawToken);
    const record = store.resetTokens.find((t) => t.tokenHash === tokenHash && t.expiresAt > now);
    if (!record) {
      return res.status(400).json({ error: 'This password reset link is invalid or has expired.' });
    }

    const user = store.users.find((u) => u.id === record.userId);
    if (!user) {
      store.resetTokens = store.resetTokens.filter((t) => t.tokenHash !== tokenHash);
      persist();
      return res.status(404).json({ error: 'Account not found.' });
    }

    user.passwordHash = await bcrypt.hash(password, 12);
    store.resetTokens = store.resetTokens.filter((t) => t.userId !== user.id);
    persist();

    const safe = publicUser(user);
    req.session.customer = safe;
    res.json({ ok: true, user: safe, message: 'Your password has been updated and you are now signed in.' });
  } catch (e) {
    console.error('Reset password error:', e.message);
    res.status(500).json({ error: 'Could not reset password. Please try again.' });
  }
});

// ==================== PRODUCTS & ADMIN ====================
app.get('/api/products', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  if (req.query.page !== undefined || req.query.limit !== undefined) {
    const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit || '20'), 10) || 20));
    const total = store.products.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const start = (page - 1) * limit;
    const items = store.products.slice(start, start + limit);
    return res.json({ items, page, limit, total, totalPages });
  }
  res.json(store.products);
});
app.get('/api/products/:id', (req, res) => {
  const product = store.products.find((p) => p.id === req.params.id);
  return product ? res.json(product) : res.status(404).json({ error: 'Not found' });
});

function getAllowedAdminEmails() {
  const raw = [env.ADMIN_EMAILS, env.ADMIN_EMAIL, env.SMTP_USER, env.ALERT_EMAIL]
    .filter(Boolean)
    .join(',');
  return [...new Set(raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))];
}

function getPrimaryAdminEmail() {
  return (env.ADMIN_EMAIL || env.SMTP_USER || env.ALERT_EMAIL || '').trim();
}

function maskEmail(email) {
  const s = String(email || '').trim();
  const at = s.indexOf('@');
  if (at <= 1) return s ? '***' + s.slice(at) : '';
  return s[0] + '***' + s[at - 1] + s.slice(at);
}

// RFC 6238 TOTP (30s step, 6 digits, SHA-1) using Node crypto
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  const clean = String(str || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateTotpSecret() {
  return base32Encode(crypto.randomBytes(20));
}

function computeTotp(secret, stepOffset = 0) {
  const key = base32Decode(secret);
  const counter = Math.floor(Date.now() / 1000 / 30) + stepOffset;
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(code % 1000000).padStart(6, '0');
}

function verifyTotpCode(secret, inputCode) {
  const clean = String(inputCode || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean) || !secret) return false;
  const providedBuf = Buffer.from(clean);
  for (const offset of [-1, 0, 1]) {
    const expectedBuf = Buffer.from(computeTotp(secret, offset));
    if (crypto.timingSafeEqual(providedBuf, expectedBuf)) return true;
  }
  return false;
}

function hashRecoveryToken(val) {
  return crypto.createHash('sha256').update(String(val || '')).digest('hex');
}

function generateBackupCodes(count = 8) {
  const plain = [];
  const hashed = [];
  for (let i = 0; i < count; i++) {
    const raw = crypto.randomBytes(4).toString('hex').toUpperCase();
    const formatted = `MP-${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
    plain.push(formatted);
    hashed.push(hashRecoveryToken(formatted.replace(/[^A-Z0-9]/g, '')));
  }
  return { plain, hashed };
}

function consumeBackupCode(inputCode) {
  const normalized = String(inputCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (normalized.length < 8 || !Array.isArray(store.adminAuth?.backupCodes)) return false;
  const targetHash = hashRecoveryToken(normalized);
  const idx = store.adminAuth.backupCodes.indexOf(targetHash);
  if (idx === -1) return false;
  store.adminAuth.backupCodes.splice(idx, 1);
  persist();
  return true;
}

let adminEmailOtpState = null; // { hash, expiresAt, attempts }

app.get('/api/auth/admin-me', (req, res) => {
  const isAdmin = Boolean(req.session.admin);
  res.json({
    admin: isAdmin,
    googleClientId: GOOGLE_CLIENT_ID || null,
    emailOtpReady: emailConfigured() && Boolean(getPrimaryAdminEmail()),
    adminEmailHint: maskEmail(getPrimaryAdminEmail()),
    adminEmail: isAdmin ? getPrimaryAdminEmail() : undefined,
    twoFactorEnabled: Boolean(store.adminAuth?.totpEnabled),
    backupCodesRemaining: isAdmin && Array.isArray(store.adminAuth?.backupCodes)
      ? store.adminAuth.backupCodes.length
      : 0,
  });
});

async function verifyAdminSecret(input) {
  const candidate = String(input ?? '').trim();
  if (!candidate) return false;
  if (store.adminAuth?.passwordHash) {
    return bcrypt.compare(candidate, store.adminAuth.passwordHash);
  }
  const envPwd = env.ADMIN_PASSWORD && env.ADMIN_PASSWORD !== 'REPLACE_WITH_STRONG_PASSWORD' ? env.ADMIN_PASSWORD : '';
  const envPin = env.ADMIN_PIN || '2580';
  return (envPwd && candidate === envPwd) || candidate === envPin;
}

app.post('/api/auth/v1/admin-access-portal', authLimiter, async (req, res) => {
  const { pin, password, totpCode } = req.body || {};
  const secret = password ?? pin;
  if (!secret) return res.status(400).json({ error: 'Admin password is required.' });
  if (!(await verifyAdminSecret(secret))) {
    reportSystemAlert({ severity: 'high', sector: 'admin-auth', title: 'Failed Admin Portal Login', detail: 'Incorrect admin password submitted.', context: { ip: req.ip } }).catch(() => {});
    return res.status(401).json({ error: 'Invalid Admin password.' });
  }
  if (store.adminAuth?.totpEnabled && store.adminAuth?.totpSecret) {
    const code = String(totpCode ?? '').trim();
    if (!code) {
      req.session.pendingAdmin2fa = Date.now() + 5 * 60 * 1000;
      return res.json({ ok: false, requires2fa: true });
    }
    const valid2fa = verifyTotpCode(store.adminAuth.totpSecret, code) || consumeBackupCode(code);
    if (!valid2fa) {
      reportSystemAlert({ severity: 'high', sector: 'admin-auth', title: 'Failed Admin 2FA Verification', detail: 'Invalid 2FA or backup code entered.', context: { ip: req.ip } }).catch(() => {});
      return res.status(401).json({ error: 'Invalid 2FA or backup recovery code.' });
    }
  }
  delete req.session.pendingAdmin2fa;
  req.session.admin = true;
  recordAdminAudit('admin_login', 'admin-portal', 'Unlocked via password');
  return res.json({ ok: true });
});

app.post('/api/auth/v1/admin-verify-2fa', authLimiter, (req, res) => {
  const exp = Number(req.session.pendingAdmin2fa || 0);
  if (!exp || Date.now() > exp) {
    return res.status(401).json({ error: '2FA session expired. Please enter your password again.' });
  }
  const code = String(req.body?.code ?? '').trim();
  if (!code) return res.status(400).json({ error: 'Enter your 6-digit authenticator code or a backup code.' });
  const valid = verifyTotpCode(store.adminAuth?.totpSecret, code) || consumeBackupCode(code);
  if (!valid) {
    return res.status(401).json({ error: 'Invalid 2FA or backup recovery code.' });
  }
  delete req.session.pendingAdmin2fa;
  req.session.admin = true;
  return res.json({ ok: true });
});

app.post('/api/auth/admin-google', authLimiter, async (req, res) => {
  try {
    if (!GOOGLE_CLIENT_ID) {
      return res.status(503).json({ error: 'Google Sign-In is not configured on this server.' });
    }
    const credential = String(req.body?.credential ?? '').trim();
    if (!credential) return res.status(400).json({ error: 'Missing Google sign-in token.' });

    const verifyRes = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`
    );
    if (!verifyRes.ok) return res.status(401).json({ error: 'Invalid Google sign-in token.' });
    const payload = await verifyRes.json();
    const validIssuer = payload.iss === 'accounts.google.com' || payload.iss === 'https://accounts.google.com';
    const verifiedEmail = payload.email_verified === true || payload.email_verified === 'true';
    const notExpired = Number(payload.exp) * 1000 > Date.now();
    if (payload.aud !== GOOGLE_CLIENT_ID || !validIssuer || !verifiedEmail || !notExpired) {
      return res.status(401).json({ error: 'Google token verification failed.' });
    }

    const email = cleanText(payload.email, 200).toLowerCase();
    const allowed = getAllowedAdminEmails();
    if (!allowed.includes(email)) {
      return res.status(403).json({ error: `Google account (${email}) is not authorized for Admin access.` });
    }

    delete req.session.pendingAdmin2fa;
    req.session.admin = true;
    return res.json({ ok: true, email });
  } catch (e) {
    console.error('Admin Google auth error:', e.message);
    return res.status(500).json({ error: 'Google Admin sign-in failed.' });
  }
});

app.post('/api/auth/admin-email-otp/request', resetLimiter, async (req, res) => {
  try {
    const to = getPrimaryAdminEmail();
    if (!emailConfigured() || !to) {
      return res.status(503).json({ error: 'SMTP email is not configured on this server.' });
    }
    const code = String(crypto.randomInt(100000, 999999));
    adminEmailOtpState = {
      hash: hashRecoveryToken(code),
      expiresAt: Date.now() + 10 * 60 * 1000,
      attempts: 0,
    };
    const purpose = req.body?.purpose === 'recovery' ? 'Admin Password & 2FA Recovery' : 'Admin Portal Sign-In';
    await transporter.sendMail({
      from: `"Maison Presi Security" <${env.SMTP_USER}>`,
      to,
      subject: `Maison Presi ${purpose} Code: ${code}`,
      text: `Your Maison Presi ${purpose} verification code is: ${code}\n\nThis code expires in 10 minutes. If you did not request this, secure your admin account immediately.`,
    });
    return res.json({ ok: true, message: `6-digit verification code sent to ${maskEmail(to)}.` });
  } catch (e) {
    console.error('Admin OTP email error:', e.message);
    return res.status(500).json({ error: 'Failed to send verification email.' });
  }
});

function verifyAdminEmailOtp(codeInput) {
  const clean = String(codeInput || '').replace(/\s+/g, '');
  if (!adminEmailOtpState || Date.now() > adminEmailOtpState.expiresAt) {
    return { ok: false, error: 'Verification code expired or not requested. Request a new code.' };
  }
  if (adminEmailOtpState.attempts >= 5) {
    adminEmailOtpState = null;
    return { ok: false, error: 'Too many incorrect attempts. Request a new code.' };
  }
  adminEmailOtpState.attempts += 1;
  const a = Buffer.from(hashRecoveryToken(clean));
  const b = Buffer.from(adminEmailOtpState.hash);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, error: 'Invalid 6-digit email verification code.' };
  }
  adminEmailOtpState = null;
  return { ok: true };
}

app.post('/api/auth/admin-email-otp/verify', authLimiter, (req, res) => {
  const check = verifyAdminEmailOtp(req.body?.code);
  if (!check.ok) return res.status(401).json({ error: check.error });
  delete req.session.pendingAdmin2fa;
  req.session.admin = true;
  return res.json({ ok: true });
});

app.post('/api/auth/v1/admin-email-recovery', resetLimiter, async (req, res) => {
  try {
    const check = verifyAdminEmailOtp(req.body?.code);
    if (!check.ok) return res.status(401).json({ error: check.error });
    const newPassword = String(req.body?.newPassword ?? '').trim();
    if (newPassword.length < 6 || newPassword.length > 128) {
      return res.status(400).json({ error: 'New password must be between 6 and 128 characters.' });
    }
    const reset2fa = Boolean(req.body?.reset2fa);
    store.adminAuth = {
      ...(store.adminAuth || {}),
      passwordHash: await bcrypt.hash(newPassword, 12),
      totpEnabled: reset2fa ? false : Boolean(store.adminAuth?.totpEnabled),
      totpSecret: reset2fa ? undefined : store.adminAuth?.totpSecret,
      backupCodes: reset2fa ? [] : (store.adminAuth?.backupCodes || []),
      updatedAt: new Date().toISOString(),
    };
    persist();
    delete req.session.pendingAdmin2fa;
    req.session.admin = true;
    return res.json({ ok: true, message: 'Admin password reset via email and portal unlocked.' });
  } catch (e) {
    return res.status(500).json({ error: 'Could not complete email recovery.' });
  }
});

app.post('/api/admin/change-password', requireAdmin, async (req, res) => {
  try {
    const currentPassword = String(req.body?.currentPassword ?? '');
    const newPassword = String(req.body?.newPassword ?? '').trim();
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ error: 'Current and new passwords are required.' });
    }
    if (newPassword.length < 6 || newPassword.length > 128) {
      return res.status(400).json({ error: 'New password must be between 6 and 128 characters.' });
    }
    if (!(await verifyAdminSecret(currentPassword))) {
      return res.status(401).json({ error: 'Current admin password is incorrect.' });
    }
    store.adminAuth = {
      ...(store.adminAuth || {}),
      passwordHash: await bcrypt.hash(newPassword, 12),
      updatedAt: new Date().toISOString(),
    };
    persist();
    res.json({ ok: true, message: 'Admin password updated successfully.' });
  } catch (e) {
    res.status(500).json({ error: 'Could not update admin password.' });
  }
});

app.post('/api/admin/2fa/setup', requireAdmin, (req, res) => {
  const secret = generateTotpSecret();
  const label = encodeURIComponent(`Maison Presi:${getPrimaryAdminEmail() || 'admin'}`);
  const issuer = encodeURIComponent('Maison Presi');
  const otpauthUrl = `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
  req.session.pendingTotpSetupSecret = secret;
  res.json({ ok: true, secret, otpauthUrl });
});

app.post('/api/admin/2fa/verify-enable', requireAdmin, (req, res) => {
  const secret = req.session.pendingTotpSetupSecret;
  if (!secret) return res.status(400).json({ error: 'Start 2FA setup first.' });
  const code = String(req.body?.code ?? '').trim();
  if (!verifyTotpCode(secret, code)) {
    return res.status(401).json({ error: 'Invalid 6-digit authenticator code. Check your phone time and try again.' });
  }
  const { plain, hashed } = generateBackupCodes(8);
  store.adminAuth = {
    ...(store.adminAuth || {}),
    totpEnabled: true,
    totpSecret: secret,
    backupCodes: hashed,
    updatedAt: new Date().toISOString(),
  };
  delete req.session.pendingTotpSetupSecret;
  persist();
  res.json({ ok: true, backupCodes: plain, message: 'Two-Factor Authentication enabled!' });
});

app.post('/api/admin/2fa/disable', requireAdmin, async (req, res) => {
  const currentPassword = String(req.body?.currentPassword ?? '');
  if (!currentPassword || !(await verifyAdminSecret(currentPassword))) {
    return res.status(401).json({ error: 'Enter your current admin password to disable 2FA.' });
  }
  store.adminAuth = {
    ...(store.adminAuth || {}),
    totpEnabled: false,
    totpSecret: undefined,
    backupCodes: [],
    updatedAt: new Date().toISOString(),
  };
  persist();
  res.json({ ok: true, message: 'Two-Factor Authentication disabled.' });
});

app.post('/api/auth/v1/admin-recovery', resetLimiter, async (req, res) => {
  try {
    const expectedKey = String(env.ADMIN_RECOVERY_KEY || '').trim();
    if (!expectedKey) {
      return res.status(503).json({ error: 'Admin recovery key is not configured on this server.' });
    }
    const providedKey = String(req.body?.recoveryKey ?? '').trim();
    const newPassword = String(req.body?.newPassword ?? '').trim();
    if (!providedKey || !newPassword) {
      return res.status(400).json({ error: 'Recovery key and new password are required.' });
    }
    if (newPassword.length < 6 || newPassword.length > 128) {
      return res.status(400).json({ error: 'New password must be between 6 and 128 characters.' });
    }
    const a = Buffer.from(providedKey);
    const b = Buffer.from(expectedKey);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(401).json({ error: 'Invalid recovery key.' });
    }
    const reset2fa = Boolean(req.body?.reset2fa);
    store.adminAuth = {
      ...(store.adminAuth || {}),
      passwordHash: await bcrypt.hash(newPassword, 12),
      totpEnabled: reset2fa ? false : Boolean(store.adminAuth?.totpEnabled),
      totpSecret: reset2fa ? undefined : store.adminAuth?.totpSecret,
      backupCodes: reset2fa ? [] : (store.adminAuth?.backupCodes || []),
      updatedAt: new Date().toISOString(),
    };
    persist();
    delete req.session.pendingAdmin2fa;
    req.session.admin = true;
    res.json({ ok: true, message: 'Admin password reset and portal unlocked.' });
  } catch (e) {
    res.status(500).json({ error: 'Could not reset admin password.' });
  }
});

app.post('/api/auth/admin-logout', (req, res) => {
  delete req.session.admin;
  delete req.session.pendingAdmin2fa;
  res.json({ ok: true });
});

app.get('/api/orders', requireAdmin, (req, res) => res.json(store.orders));
app.get('/api/orders/:id', (req, res) => {
  const o = store.orders.find((x) => x.id === req.params.id);
  if (!o) return res.status(404).json({ error: 'Order not found' });
  res.json(o);
});

app.get('/api/admin/orders', requireAdmin, (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(store.orders);
});
app.get('/api/admin/product-sales', requireAdmin, (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const sales = Object.values(store.productSales || {}).sort((a, b) => (b.totalQty || 0) - (a.totalQty || 0));
  res.json(sales);
});
app.get('/api/admin/users', requireAdmin, (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(store.users.map(publicUser));
});
app.get('/api/admin/users/:id/history', requireAdmin, async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const u = store.users.find((x) => x.id === req.params.id);
    if (!u) return res.status(404).json({ error: 'User not found' });
    const uEmail = String(u.email || '').toLowerCase();
    const uPhone = String(u.phone || '').replace(/\D/g, '');
    const uName = String(u.name || '').toLowerCase().trim();
    const orders = (store.orders || []).filter((o) => {
      if (o.userId && o.userId === u.id) return true;
      if (uEmail && o.customerEmail && String(o.customerEmail).toLowerCase() === uEmail) return true;
      if (uPhone && o.phone && String(o.phone).replace(/\D/g, '') === uPhone) return true;
      if (uName && o.customerName && String(o.customerName).toLowerCase().trim() === uName) return true;
      return false;
    });
    const rawReceipts = dbHandle.searchReceipts
      ? await dbHandle.searchReceipts(u.email || u.name || u.id, 100)
      : [];
    const receipts = Array.isArray(rawReceipts)
      ? rawReceipts.filter((r) => {
          if (orders.some((o) => o.id === r.orderId)) return true;
          if (uName && String(r.customerName || '').toLowerCase().trim() === uName) return true;
          if (uPhone && r.phone && String(r.phone).replace(/\D/g, '') === uPhone) return true;
          return false;
        })
      : [];
    res.json({ user: publicUser(u), orders, receipts });
  } catch (e) {
    console.error('User history error:', e.message);
    res.status(500).json({ error: 'Could not load user history.' });
  }
});
app.patch('/api/admin/users/:id', requireAdmin, (req, res) => {
  const u = store.users.find((x) => x.id === req.params.id);
  if (!u) return res.status(404).json({ error: 'User not found' });
  if (req.body.name !== undefined) u.name = cleanText(req.body.name, 100);
  if (req.body.email !== undefined) u.email = cleanText(req.body.email, 200).toLowerCase();
  if (req.body.role !== undefined) u.role = req.body.role;
  persist();
  recordAdminAudit('user_updated', u.email, `Role set to ${u.role}`);
  res.json(publicUser(u));
});
app.delete('/api/admin/users/:id', requireAdmin, (req, res) => {
  const i = store.users.findIndex((x) => x.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: 'Not found' });
  const removed = store.users[i];
  store.users.splice(i, 1);
  persist();
  recordAdminAudit('user_deleted', removed?.email || req.params.id, 'Removed user account');
  res.json({ ok: true });
});

app.post('/api/admin/products', requireAdmin, (req, res) => {
  try {
    const p = { id: crypto.randomUUID(), ...validProduct(req.body) };
    store.products.unshift(p);
    persist();
    recordAdminAudit('product_created', p.name, `Category: ${p.category}, Price: KES ${p.price}, Stock: ${p.stock}`);
    checkLowStock();
    res.status(201).json(p);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
app.put('/api/admin/products/:id', requireAdmin, (req, res) => {
  const i = store.products.findIndex((p) => p.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: 'Product not found' });
  try {
    store.products[i] = { ...store.products[i], ...validProduct(req.body), lowStockAlerted: false };
    persist();
    recordAdminAudit('product_updated', store.products[i].name, `Price: KES ${store.products[i].price}, Stock: ${store.products[i].stock}`);
    checkLowStock();
    res.json(store.products[i]);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
app.delete('/api/admin/products/:id', requireAdmin, (req, res) => {
  const i = store.products.findIndex((p) => p.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: 'Not found' });
  const removed = store.products[i];
  store.products.splice(i, 1);
  persist();
  recordAdminAudit('product_deleted', removed?.name || req.params.id, 'Deleted product');
  res.json({ ok: true });
});

app.get('/api/carousel', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(store.carousel || []);
});
app.post('/api/admin/carousel', requireAdmin, (req, res) => {
  const title = cleanText(req.body?.title, 120);
  const subtitle = cleanText(req.body?.subtitle, 220);
  const type = req.body?.type === 'video' ? 'video' : 'image';
  const url = String(req.body?.url || '').trim();
  if (!title || !url) return res.status(400).json({ error: 'Slide title and URL are required.' });
  const slide = { id: 'c_' + crypto.randomUUID(), title, subtitle, type, url, createdAt: new Date().toISOString() };
  store.carousel = Array.isArray(store.carousel) ? store.carousel : [];
  store.carousel.push(slide);
  persist();
  recordAdminAudit('carousel_added', slide.title, `Type: ${slide.type}`);
  res.status(201).json(slide);
});
app.delete('/api/admin/carousel/:id', requireAdmin, (req, res) => {
  const list = Array.isArray(store.carousel) ? store.carousel : [];
  const idx = list.findIndex((s) => s.id === req.params.id);
  if (idx < 0) return res.status(404).json({ error: 'Slide not found' });
  const [removed] = list.splice(idx, 1);
  store.carousel = list;
  persist();
  recordAdminAudit('carousel_deleted', removed?.title || req.params.id, 'Removed slide');
  res.json({ ok: true });
});
app.patch('/api/admin/carousel/:id/reorder', requireAdmin, (req, res) => {
  const list = Array.isArray(store.carousel) ? store.carousel : [];
  const idx = list.findIndex((s) => s.id === req.params.id);
  if (idx < 0) return res.status(404).json({ error: 'Slide not found' });
  const action = String(req.body?.action || 'first').toLowerCase();
  if (action === 'first' && idx > 0) {
    const [slide] = list.splice(idx, 1);
    list.unshift(slide);
  } else if (action === 'up' && idx > 0) {
    [list[idx - 1], list[idx]] = [list[idx], list[idx - 1]];
  } else if (action === 'down' && idx < list.length - 1) {
    [list[idx], list[idx + 1]] = [list[idx + 1], list[idx]];
  }
  store.carousel = list;
  persist();
  recordAdminAudit('carousel_reordered', list[0]?.title || req.params.id, `Action: ${action}`);
  res.json({ ok: true, carousel: store.carousel });
});

app.patch('/api/admin/orders/:id', requireAdmin, (req, res) => {
  const o = store.orders.find((o) => o.id === req.params.id);
  if (!o) return res.status(404).json({ error: 'Not found' });
  if (!['new', 'processing', 'dispatched', 'completed', 'cancelled', 'Pending Payment', 'Paid', 'Dispatched', 'Delivered', 'Cancelled'].includes(req.body.status)) {
    return res.status(400).json({ error: 'Invalid status' });
  }
  const prevStatus = o.status;
  o.status = req.body.status;
  if (req.body.paymentConfirmed !== undefined) o.paymentConfirmed = Boolean(req.body.paymentConfirmed);
  if (req.body.status === 'Paid') o.paymentStatus = 'paid';
  saveOrderReceipt(o);
  dbHandle.upsertOrder?.(o);
  persist();
  recordAdminAudit('order_updated', o.id, `${prevStatus} -> ${o.status}`);
  res.json(o);
});

app.get('/api/receipts/:id', async (req, res) => {
  const key = cleanText(req.params.id, 80);
  const o = store.orders.find((x) => x.id === key || x.receiptNo === key);
  if (o && !isOrderPaidRecord(o)) {
    return res.status(400).json({ error: 'Receipt is only generated after payment is completed and confirmed.' });
  }
  let r = await dbHandle.getReceiptByOrderOrNo(key);
  if (!r && o && isOrderPaidRecord(o)) {
    r = saveOrderReceipt(o);
  }
  if (!r || r.paymentStatus !== 'paid') {
    return res.status(404).json({ error: 'Receipt not found or payment not yet completed.' });
  }
  res.json(r);
});

app.get('/api/admin/receipts', requireAdmin, async (req, res) => {
  const q = cleanText(req.query.q || '', 100);
  const list = await dbHandle.searchReceipts(q, 150);
  res.json(list);
});

app.post('/api/admin/manual-order', requireAdmin, (req, res) => {
  try {
    const { customerName, customerEmail, customerPhone, phone: rawPhone, address, items, total, method = 'whatsapp', status = 'Paid' } = req.body || {};
    const phone = cleanText(customerPhone || rawPhone, 22);
    if (!customerName || !phone || !address || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'Missing required fields' });
    }
    const orderId = 'MP-' + Date.now().toString(36).toUpperCase() + '-' + crypto.randomBytes(2).toString('hex').toUpperCase();
    const order = {
      id: orderId,
      customerName: cleanText(customerName, 100),
      customer: cleanText(customerName, 100),
      customerEmail: cleanText(customerEmail || '', 200).toLowerCase(),
      phone,
      address: cleanText(address, 240),
      items,
      total: Number(total) || 0,
      method,
      status: status === 'Paid' ? 'Paid' : 'Pending Payment',
      paymentStatus: status === 'Paid' ? 'paid' : 'pending',
      date: new Date().toISOString().slice(0, 10),
      createdAt: new Date().toISOString(),
      userId: null,
      manualOrder: true,
    };
    store.orders.unshift(order);
    if (isOrderPaidRecord(order)) saveOrderReceipt(order);
    order.items.forEach((it) => {
      const p = store.products.find((pr) => pr.id === it.id);
      if (!p) return;
      const ps = store.productSales[p.id] || { name: p.name, category: p.category, totalQty: 0, totalRevenue: 0, orders: 0 };
      ps.totalQty = (ps.totalQty || 0) + Number(it.qty || 1);
      ps.totalRevenue = (ps.totalRevenue || 0) + Number(it.price || p.price) * Number(it.qty || 1);
      ps.orders = (ps.orders || 0) + 1;
      ps.lastSale = new Date().toISOString();
      store.productSales[p.id] = ps;
    });
    persist();
    res.status(201).json(order);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.get('/api/ratings', (req, res) => {
  const productId = req.query.productId;
  if (productId) return res.json(store.ratings.filter((r) => r.productId === productId));
  res.json(store.ratings);
});
app.get('/api/ratings/product/:id', (req, res) => res.json(store.ratings.filter((r) => r.productId === req.params.id)));
app.post('/api/ratings', requireCustomer, (req, res) => {
  const { productId, rating, comment } = req.body || {};
  if (!productId || !rating || rating < 1 || rating > 5) {
    return res.status(400).json({ error: 'Product and rating (1-5) are required.' });
  }
  const product = store.products.find((p) => p.id === productId);
  if (!product) return res.status(404).json({ error: 'Product not found.' });
  const hasDeliveredOrder = store.orders.some(
    (o) =>
      (o.userId === req.session.customer.id || o.customer === req.session.customer.name) &&
      (o.status === 'completed' || o.status === 'Delivered') &&
      o.items.some((i) => i.id === productId)
  );
  if (!hasDeliveredOrder) return res.status(403).json({ error: 'You can only rate products after they have been delivered.' });
  const existing = store.ratings.find((r) => r.productId === productId && r.userId === req.session.customer.id);
  if (existing) return res.status(409).json({ error: 'You have already rated this product.' });
  const ratingObj = {
    id: crypto.randomUUID(),
    productId,
    userId: req.session.customer.id,
    userName: req.session.customer.name,
    userEmail: req.session.customer.email,
    rating: Number(rating),
    comment: cleanText(comment, 500) || '',
    createdAt: new Date().toISOString(),
  };
  store.ratings.push(ratingObj);
  persist();
  res.status(201).json(ratingObj);
});
app.get('/api/admin/ratings', requireAdmin, (req, res) => res.json(store.ratings));
app.get('/api/admin/low-stock', requireAdmin, (req, res) => res.json(checkLowStock()));

app.post('/api/admin/settings', requireAdmin, (req, res) => {
  const allowed = ['whatsapp', 'mpesaTill', 'till', 'instagram', 'facebook', 'tiktok', 'email', 'announcement', 'deliveryFee', 'nairobiDeliveryFee', 'outsideNairobiFee', 'customCategories'];
  allowed.forEach((k) => {
    if (req.body[k] !== undefined) {
      if (k === 'till') store.settings.mpesaTill = req.body[k];
      else store.settings[k] = req.body[k];
    }
  });
  persist();
  recordAdminAudit('settings_updated', 'store-settings', 'Updated store settings & delivery fees');
  res.json(store.settings);
});

app.post('/api/admin/categories', requireAdmin, (req, res) => {
  const name = cleanText(req.body?.name || '', 50);
  if (!name || name.length < 2) return res.status(400).json({ error: 'Enter a group/category name (min 2 chars).' });
  const list = Array.isArray(store.settings.customCategories) ? store.settings.customCategories : [];
  if (!list.some((c) => c.toLowerCase() === name.toLowerCase())) {
    list.push(name);
    store.settings.customCategories = list;
    persist();
    recordAdminAudit('category_added', name, 'Added custom item group');
  }
  res.json({ ok: true, customCategories: store.settings.customCategories });
});

function removeCustomCategoryByName(rawName) {
  let raw = String(rawName || '');
  try {
    raw = decodeURIComponent(raw);
  } catch {
    // Already decoded (e.g. "50% Off" contains literal "%")
  }
  const target = cleanText(raw, 50).toLowerCase();
  const list = Array.isArray(store.settings.customCategories) ? store.settings.customCategories : [];
  store.settings.customCategories = list.filter((c) => String(c || '').toLowerCase() !== target);
  persist();
  recordAdminAudit('category_deleted', target, 'Removed custom item group');
  return store.settings.customCategories;
}

app.post('/api/admin/categories/delete', requireAdmin, (req, res) => {
  const customCategories = removeCustomCategoryByName(req.body?.name || '');
  res.json({ ok: true, customCategories });
});

app.delete('/api/admin/categories/:name', requireAdmin, (req, res) => {
  const customCategories = removeCustomCategoryByName(req.params.name || '');
  res.json({ ok: true, customCategories });
});

app.get('/api/admin/system-alerts', requireAdmin, (req, res) => {
  res.json({
    alerts: dbHandle.listAlerts(150),
    config: {
      alertEmail: ALERT_TARGET_EMAIL,
      emailReady: emailConfigured(),
      alertWhatsapp: ALERT_TARGET_WHATSAPP,
      whatsappMode: whatsappConfiguredMode(),
    },
  });
});

app.patch('/api/admin/system-alerts/:id/resolve', requireAdmin, async (req, res) => {
  const alert = dbHandle.getAlertById(req.params.id);
  if (!alert) return res.status(404).json({ error: 'Alert not found' });
  dbHandle.resolveAlert(req.params.id);
  recordAdminAudit('alert_resolved', req.params.id, `Resolved ${alert.sector}: ${alert.title}`);

  let notifyEmailStatus = 'skipped';
  let inAppNotified = false;
  const targetEmail = (alert.reportedByEmail || '').trim().toLowerCase();
  const notifMessage = `Your issue in "${alert.sector}" (${alert.title}) has been resolved by Maison Presi Support.`;

  if (alert.reportedByUserId || EMAIL_RE.test(targetEmail)) {
    store.userNotifications = Array.isArray(store.userNotifications) ? store.userNotifications : [];
    store.userNotifications.unshift({
      id: 'un_' + crypto.randomUUID(),
      userId: alert.reportedByUserId || '',
      email: targetEmail,
      title: 'Issue Resolved — Maison Presi',
      message: notifMessage,
      sector: alert.sector,
      read: false,
      createdAt: new Date().toISOString(),
    });
    if (store.userNotifications.length > 300) store.userNotifications.length = 300;
    persist();
    inAppNotified = true;
  }

  if (EMAIL_RE.test(targetEmail)) {
    notifyEmailStatus = await sendSystemEmail({
      to: targetEmail,
      subject: `Maison Presi: Your ${alert.sector} issue has been resolved`,
      text: `Hello ${alert.reportedBy || 'Customer'},\n\n${notifMessage}\n\nIssue details: ${alert.detail}\n\nThank you for shopping with Maison Presi.`,
    });
  }

  res.json({ ok: true, notifyEmailStatus, inAppNotified, targetEmail: targetEmail || null });
});

app.delete('/api/admin/system-alerts/:id', requireAdmin, (req, res) => {
  const ok = dbHandle.deleteAlert(req.params.id);
  if (!ok) return res.status(404).json({ error: 'Alert not found' });
  recordAdminAudit('alert_deleted', req.params.id, 'Deleted alert record');
  res.json({ ok: true });
});

app.post('/api/admin/system-alerts/bulk-delete', requireAdmin, (req, res) => {
  const { ids, mode } = req.body || {};
  let deleted = 0;
  if (mode === 'resolved') {
    deleted = dbHandle.deleteResolvedAlerts();
    recordAdminAudit('alerts_bulk_deleted', 'resolved', `Deleted ${deleted} resolved alert(s)`);
  } else if (Array.isArray(ids) && ids.length) {
    deleted = dbHandle.deleteAlerts(ids);
    recordAdminAudit('alerts_bulk_deleted', `${deleted} selected`, `Deleted ${deleted} alert(s)`);
  } else {
    return res.status(400).json({ error: 'Provide alert IDs or mode="resolved".' });
  }
  res.json({ ok: true, deleted });
});

app.post('/api/admin/system-alerts/test', requireAdmin, async (req, res) => {
  const result = await reportSystemAlert({
    severity: 'info',
    sector: 'system-test',
    title: 'Admin Test Alarm',
    detail: 'Manual test triggered from Maison Presi Admin Portal to verify automatic Email & WhatsApp alerting.',
    reportedBy: `Admin (${ALERT_TARGET_EMAIL})`,
    reportedByEmail: ALERT_TARGET_EMAIL,
    context: { targetEmail: ALERT_TARGET_EMAIL, targetWhatsapp: ALERT_TARGET_WHATSAPP },
    force: true,
  });
  res.json({ ok: true, ...result });
});

app.get('/api/admin/audit-logs', requireAdmin, (req, res) => {
  res.json(dbHandle.listAuditLogs(150));
});

app.delete('/api/admin/audit-logs/:id', requireAdmin, (req, res) => {
  const ok = dbHandle.deleteAuditLog(req.params.id);
  if (!ok) return res.status(404).json({ error: 'Audit log not found' });
  res.json({ ok: true });
});

app.post('/api/admin/audit-logs/bulk-delete', requireAdmin, (req, res) => {
  const { ids, mode } = req.body || {};
  const deleted = mode === 'all' ? dbHandle.deleteAllAuditLogs() : dbHandle.deleteAuditLogs(ids || []);
  res.json({ ok: true, deleted });
});

app.delete('/api/admin/orders/:id', requireAdmin, (req, res) => {
  const idx = store.orders.findIndex((o) => o.id === req.params.id);
  if (idx < 0) return res.status(404).json({ error: 'Order not found' });
  const [removed] = store.orders.splice(idx, 1);
  dbHandle.deleteOrdersByIds?.([req.params.id]);
  persist();
  recordAdminAudit('order_deleted', removed?.id || req.params.id, `Deleted order (${removed?.customer || 'Customer'})`);
  res.json({ ok: true });
});

app.post('/api/admin/orders/bulk-delete', requireAdmin, (req, res) => {
  const ids = new Set(Array.isArray(req.body?.ids) ? req.body.ids.map(String) : []);
  if (!ids.size) return res.status(400).json({ error: 'Select at least one order.' });
  const before = store.orders.length;
  store.orders = store.orders.filter((o) => !ids.has(String(o.id)));
  const deleted = before - store.orders.length;
  dbHandle.deleteOrdersByIds?.([...ids]);
  persist();
  recordAdminAudit('orders_bulk_deleted', `${deleted} order(s)`, 'Bulk deleted orders');
  res.json({ ok: true, deleted });
});

app.post('/api/admin/users/bulk-delete', requireAdmin, (req, res) => {
  const ids = new Set(Array.isArray(req.body?.ids) ? req.body.ids.map(String) : []);
  if (!ids.size) return res.status(400).json({ error: 'Select at least one user.' });
  const before = store.users.length;
  store.users = store.users.filter((u) => !ids.has(String(u.id)));
  const deleted = before - store.users.length;
  persist();
  recordAdminAudit('users_bulk_deleted', `${deleted} user(s)`, 'Bulk deleted users');
  res.json({ ok: true, deleted });
});

app.post('/api/admin/products/bulk-delete', requireAdmin, (req, res) => {
  const ids = new Set(Array.isArray(req.body?.ids) ? req.body.ids.map(String) : []);
  if (!ids.size) return res.status(400).json({ error: 'Select at least one product.' });
  const before = store.products.length;
  store.products = store.products.filter((p) => !ids.has(String(p.id)));
  const deleted = before - store.products.length;
  persist();
  recordAdminAudit('products_bulk_deleted', `${deleted} product(s)`, 'Bulk deleted products');
  res.json({ ok: true, deleted });
});

app.post('/api/admin/carousel/bulk-delete', requireAdmin, (req, res) => {
  const ids = new Set(Array.isArray(req.body?.ids) ? req.body.ids.map(String) : []);
  if (!ids.size) return res.status(400).json({ error: 'Select at least one slide.' });
  const list = Array.isArray(store.carousel) ? store.carousel : [];
  const before = list.length;
  store.carousel = list.filter((s) => !ids.has(String(s.id)));
  const deleted = before - store.carousel.length;
  persist();
  recordAdminAudit('carousel_bulk_deleted', `${deleted} slide(s)`, 'Bulk deleted carousel slides');
  res.json({ ok: true, deleted });
});

app.get('/api/notifications', requireCustomer, (req, res) => {
  const uid = req.session.customer.id;
  const email = (req.session.customer.email || '').toLowerCase();
  const list = (store.userNotifications || []).filter(
    (n) => (n.userId && n.userId === uid) || (n.email && n.email.toLowerCase() === email)
  );
  res.json(list);
});

app.post('/api/notifications/read', requireCustomer, (req, res) => {
  const uid = req.session.customer.id;
  const email = (req.session.customer.email || '').toLowerCase();
  (store.userNotifications || []).forEach((n) => {
    if ((n.userId && n.userId === uid) || (n.email && n.email.toLowerCase() === email)) n.read = true;
  });
  persist();
  res.json({ ok: true });
});

app.get('/api/admin/db-stats', requireAdmin, (req, res) => {
  const callbackUrl = getMpesaCallbackUrl();
  res.json({
    ...dbHandle.getStats(),
    imageStorage: env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_UPLOAD_PRESET ? 'cloudinary' : 'database',
    callbackUrl: callbackUrl ? callbackUrl.replace(DARAJA_CALLBACK_TOKEN || '', '***') : null,
    callbackHttpsReady: callbackUrl.startsWith('https://'),
  });
});

const telemetryLimiter = rateLimit({ windowMs: 5 * 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false });
app.post('/api/telemetry/client-error', telemetryLimiter, (req, res) => {
  const sector = cleanText(req.body?.sector || 'frontend', 40);
  const title = cleanText(req.body?.title || 'Frontend Error', 120);
  const detail = cleanText(req.body?.detail || '', 600);
  const url = cleanText(req.body?.url || '', 200);
  if (!title && !detail) return res.status(400).json({ error: 'Missing error details' });
  const c = req.session?.customer;
  reportSystemAlert({
    severity: 'high',
    sector,
    title,
    detail,
    reportedBy: c ? `${c.name} (${c.email})` : cleanText(req.body?.reportedBy || 'Storefront Visitor', 120),
    reportedByEmail: c?.email || '',
    reportedByUserId: c?.id || '',
    context: { url, ip: req.ip },
  }).catch(() => {});
  res.json({ ok: true });
});

const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const ALLOWED_VIDEO_MIMES = new Set(['video/mp4', 'video/webm', 'video/ogg', 'video/quicktime', 'video/x-m4v']);
const MEDIA_EXT_MAP = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/ogg': 'ogv',
  'video/quicktime': 'mov',
  'video/x-m4v': 'm4v',
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, ALLOWED_IMAGE_MIMES.has(file.mimetype) || ALLOWED_VIDEO_MIMES.has(file.mimetype)),
});

app.post('/api/admin/upload', requireAdmin, upload.single('image'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Upload an image (JPEG/PNG/WEBP/GIF) or video (MP4/WebM/OGG/MOV) under 25MB.' });
    const isVideo = ALLOWED_VIDEO_MIMES.has(req.file.mimetype);

    // 1. Upload to Cloudinary if configured (survives any Render restart/redeploy)
    if (env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_UPLOAD_PRESET) {
      const resourceType = isVideo ? 'video' : 'image';
      const form = new FormData();
      form.append('file', new Blob([req.file.buffer], { type: req.file.mimetype }), req.file.originalname || (isVideo ? 'upload.mp4' : 'upload.jpg'));
      form.append('upload_preset', env.CLOUDINARY_UPLOAD_PRESET);
      const cr = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(env.CLOUDINARY_CLOUD_NAME)}/${resourceType}/upload`, {
        method: 'POST',
        body: form,
      });
      const cdata = await cr.json().catch(() => ({}));
      if (cr.ok && cdata.secure_url) {
        recordAdminAudit('media_uploaded', cdata.secure_url, `Uploaded ${resourceType} to Cloudinary`);
        return res.json({ url: cdata.secure_url, storage: 'cloudinary', mediaType: resourceType });
      }
    }

    // 2. Persistent database fallback (PostgreSQL/SQLite uploaded_media table)
    const ext = MEDIA_EXT_MAP[req.file.mimetype] || (isVideo ? 'mp4' : 'jpg');
    const mediaId = `${crypto.randomUUID()}.${ext}`;
    await dbHandle.saveMedia({ id: mediaId, mimeType: req.file.mimetype, buffer: req.file.buffer });
    const url = `/api/media/${mediaId}`;
    recordAdminAudit('media_uploaded', url, `Saved ${isVideo ? 'video' : 'image'} in ${dbHandle.engine} database`);
    return res.json({ url, storage: dbHandle.engine, mediaType: isVideo ? 'video' : 'image' });
  } catch (e) {
    return res.status(500).json({ error: 'Media upload failed: ' + e.message });
  }
});

app.get('/api/media/:id', async (req, res) => {
  try {
    const item = await dbHandle.getMedia(req.params.id);
    if (!item) return res.status(404).send('Not found');
    const buf = item.buffer;
    const total = buf.length;
    res.setHeader('Content-Type', item.mimeType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');

    const range = req.headers.range;
    if (range && /^bytes=\d*-\d*$/i.test(range)) {
      const [startStr, endStr] = range.replace(/^bytes=/i, '').split('-');
      const start = startStr ? parseInt(startStr, 10) : 0;
      const end = endStr ? Math.min(parseInt(endStr, 10), total - 1) : total - 1;
      if (start >= total || start > end) {
        return res.status(416).set('Content-Range', `bytes */${total}`).end();
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', end - start + 1);
      return res.send(buf.subarray(start, end + 1));
    }

    res.setHeader('Content-Length', total);
    res.send(buf);
  } catch {
    res.status(500).send('Error loading media');
  }
});

// ==================== WORLD MAP GEOSPATIAL & DELIVERY ZONE ANALYZER ====================
const NAIROBI_CBD = { lat: -1.286389, lng: 36.817223 };
const NAIROBI_METRO_RADIUS_KM = 45; // Covers Nairobi County + Rongai, Thika, Kiambu, Athi River, Ruiru, Kitengela, Ngong, Juja, Kikuyu, Limuru, Syokimau
const NAIROBI_METRO_KEYWORDS = [
  'nairobi', 'westlands', 'kilimani', 'karen', 'langata', 'embakasi', 'kasarani', 'dandora',
  'ruaka', 'ruiru', 'rongai', 'ongata rongai', 'thika', 'kiambu', 'athi river', 'athiriver',
  'kitengela', 'syokimau', 'mlolongo', 'kikuyu', 'ngong', 'juja', 'limuru', 'kiserian',
  'karuri', 'githurai', 'kahawa', 'lavington', 'kileleshwa', 'south b', 'south c', 'eastleigh',
  'parklands', 'runda', 'gigiri', 'muthaiga', 'utawala', 'donholm', 'buruburu', 'umoja',
  'pangani', 'roysambu', 'zimmerman', 'upper hill', 'hurlingham', 'kawangware', 'dagoretti',
  'kibera', 'kayole', 'komarock', 'makadara', 'starehe', 'kamukunji', 'mathare', 'kasarani',
  'waiyaki way', 'thika road', 'mombasa road', 'ngong road', 'juja road', 'kiambu road',
];

function haversineKm(lat1, lng1, lat2, lng2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function isWholesaleProduct(p) {
  return Boolean(p && (p.wholesale || String(p.category || '').toLowerCase() === 'wholesale'));
}

function analyzeDeliveryLocation({ address = '', lat = null, lng = null } = {}) {
  const nairobiFee = Number(store.settings.nairobiDeliveryFee ?? 150);
  const outsideFee = Number(store.settings.outsideNairobiFee ?? store.settings.deliveryFee ?? env.DELIVERY_FEE ?? 500);
  const numLat = lat !== null && lat !== undefined && lat !== '' ? Number(lat) : NaN;
  const numLng = lng !== null && lng !== undefined && lng !== '' ? Number(lng) : NaN;
  const hasCoords = Number.isFinite(numLat) && Number.isFinite(numLng) && numLat >= -90 && numLat <= 90 && numLng >= -180 && numLng <= 180;

  let distanceKm = null;
  let isNairobiMetro = false;
  const loc = String(address || '').toLowerCase();
  const keywordMatch = NAIROBI_METRO_KEYWORDS.some((k) => loc.includes(k));

  if (hasCoords) {
    distanceKm = Math.round(haversineKm(NAIROBI_CBD.lat, NAIROBI_CBD.lng, numLat, numLng) * 10) / 10;
    isNairobiMetro = distanceKm <= NAIROBI_METRO_RADIUS_KM;
  } else {
    isNairobiMetro = keywordMatch;
  }

  return {
    isNairobiMetro,
    zone: isNairobiMetro ? 'Nairobi County & Metro' : 'Outside Nairobi (Wholesale Only)',
    deliveryFee: isNairobiMetro ? nairobiFee : outsideFee,
    distanceKm,
    lat: hasCoords ? numLat : null,
    lng: hasCoords ? numLng : null,
    wholesaleOnly: !isNairobiMetro,
  };
}

async function resolveAndAnalyzeLocation({ address = '', lat = null, lng = null } = {}) {
  const numLat = lat !== null && lat !== undefined && lat !== '' ? Number(lat) : NaN;
  const numLng = lng !== null && lng !== undefined && lng !== '' ? Number(lng) : NaN;
  if (Number.isFinite(numLat) && Number.isFinite(numLng)) {
    return analyzeDeliveryLocation({ address, lat: numLat, lng: numLng });
  }
  const initial = analyzeDeliveryLocation({ address });
  if (initial.isNairobiMetro || !String(address || '').trim()) {
    return initial;
  }
  // Try geocoding arbitrary world address via OpenStreetMap Nominatim (3s timeout)
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const r = await fetch(
      `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(String(address).trim())}`,
      { headers: { 'User-Agent': 'MaisonPresiStore/1.0' }, signal: controller.signal }
    );
    clearTimeout(timer);
    if (r.ok) {
      const arr = await r.json();
      if (Array.isArray(arr) && arr[0]?.lat && arr[0]?.lon) {
        return analyzeDeliveryLocation({ address, lat: Number(arr[0].lat), lng: Number(arr[0].lon) });
      }
    }
  } catch {}
  return initial;
}

app.post('/api/location/analyze', async (req, res) => {
  const result = await resolveAndAnalyzeLocation({
    address: cleanText(req.body?.address || '', 240),
    lat: req.body?.lat,
    lng: req.body?.lng,
  });
  res.json(result);
});

const MIN_THREE_SUBCATEGORIES = new Set(['body mists & splashes', 'mini & pocket perfumes']);
function isMinThreeBundleProduct(p) {
  if (!p) return false;
  const cat = decodeBasicEntities(p.category || '').trim().toLowerCase();
  const sub = decodeBasicEntities(p.subcategory || '').trim().toLowerCase();
  return (cat === 'men' || cat === 'ladies') && MIN_THREE_SUBCATEGORIES.has(sub);
}

// ==================== ORDERS & M-PESA ====================
async function orderFromBody(body, customer) {
  const customerName = cleanText(body.customer, 100) || (customer ? customer.name : 'Guest');
  const phone = cleanText(body.phone, 22);
  const address = cleanText(body.address, 240);
  const notes = cleanText(body.notes, 240);
  if (!customerName || !/^\+?\d[\d\s-]{8,17}$/.test(phone) || !address) {
    throw Error('Enter your name, valid phone and delivery address.');
  }
  if (!Array.isArray(body.items) || !body.items.length || body.items.length > 40) {
    throw Error('Cart is empty or too large.');
  }
  const resolvedProducts = [];
  const items = body.items.map((x) => {
    if (!x || typeof x.id !== 'string') throw Error('Invalid product item.');
    const p = store.products.find((p) => p.id === x.id);
    if (!p) throw Error(`Product ${cleanText(x.id, 40)} not found.`);
    const qty = Number(x.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > p.stock || qty > 30) {
      throw Error(`Invalid quantity for ${p.name} (available: ${p.stock}).`);
    }
    resolvedProducts.push(p);
    const unitPrice = getEffectiveProductPrice(p);
    return { id: p.id, name: p.name, qty, price: unitPrice, wholesale: isWholesaleProduct(p) };
  });

  const bundleQty = items.reduce((sum, it, idx) => {
    const p = resolvedProducts[idx];
    return isMinThreeBundleProduct(p) ? sum + it.qty : sum;
  }, 0);
  if (bundleQty > 0 && bundleQty < 3) {
    throw Error(
      `Minimum 3 items required for Men's & Ladies' Body Mists & Splashes and Mini & Pocket Perfumes (currently ${bundleQty}/3). Please add ${3 - bundleQty} more from either Men's or Ladies' section.`
    );
  }

  const zone = await resolveAndAnalyzeLocation({
    address,
    lat: body.lat ?? body.deliveryLat,
    lng: body.lng ?? body.deliveryLng,
  });

  const nonWholesale = resolvedProducts.filter((p) => !isWholesaleProduct(p));
  if (!zone.isNairobiMetro && nonWholesale.length > 0) {
    const names = nonWholesale.slice(0, 3).map((p) => p.name).join(', ');
    throw Error(
      `Delivery outside Nairobi County & Metro is only available for Wholesale products. Non-wholesale item(s) in bag: ${names}. Please remove them or choose a Nairobi Metro location.`
    );
  }

  const subtotal = items.reduce((s, p) => s + p.qty * p.price, 0);
  let deliveryFee = zone.deliveryFee;
  let discount = 0;
  const promoCode = cleanText(body.promoCode, 20).toUpperCase();
  if (promoCode === 'PRESI10') discount = Math.round(subtotal * 0.1);
  else if (promoCode === 'FREEDEL') deliveryFee = 0;

  const total = Math.max(0, subtotal - discount + deliveryFee);
  return {
    id: 'MP-' + Date.now().toString(36).toUpperCase() + '-' + crypto.randomBytes(2).toString('hex').toUpperCase(),
    customer: customerName,
    phone,
    address,
    lat: zone.lat,
    lng: zone.lng,
    deliveryZone: zone.zone,
    isNairobiMetro: zone.isNairobiMetro,
    notes,
    items,
    subtotal,
    discount,
    promoCode: promoCode || null,
    total,
    deliveryFee,
    method: body.method === 'mpesa' ? 'mpesa' : 'whatsapp',
    paymentStatus: 'unpaid',
    status: 'new',
    createdAt: new Date().toISOString(),
    userId: customer ? customer.id : null,
    customerEmail: customer ? customer.email : '',
  };
}

app.post('/api/orders/:id/cancel', requireCustomer, (req, res) => {
  const order = store.orders.find((o) => o.id === req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  const uid = req.session.customer.id;
  const uemail = String(req.session.customer.email || '').toLowerCase();
  const isOwner = order.userId === uid || (uemail && String(order.customerEmail || '').toLowerCase() === uemail);
  if (!isOwner) return res.status(403).json({ error: 'You can only cancel your own orders.' });

  if (order.paymentStatus === 'paid' || !['new', 'Pending Payment'].includes(order.status)) {
    return res.status(400).json({ error: 'This order can no longer be cancelled.' });
  }
  const ageMs = Date.now() - new Date(order.createdAt).getTime();
  if (Number.isFinite(ageMs) && ageMs > 2 * 60 * 60 * 1000) {
    return res.status(400).json({ error: 'Orders can only be cancelled within 2 hours of placement.' });
  }

  for (const it of order.items || []) {
    const prod = store.products.find((p) => p.id === it.id);
    if (prod) prod.stock += Number(it.qty || 0);
  }
  order.status = 'cancelled';
  order.cancelledAt = new Date().toISOString();
  persist();
  res.json({ ok: true, order });
});

app.post('/api/orders', rateLimit({ windowMs: 60 * 60 * 1000, limit: 25 }), async (req, res) => {
  try {
    let customer = null;
    if (req.session.customer) {
      customer = { id: req.session.customer.id, name: req.session.customer.name, email: req.session.customer.email };
    }
    const order = await orderFromBody(req.body, customer);
    if (order.method === 'whatsapp' && !publicSettings().whatsapp) {
      throw Error('WhatsApp ordering is not configured.');
    }
    if (order.method === 'mpesa' && !publicSettings().mpesaReady) {
      throw Error('M-Pesa STK Push credentials (MPESA_CONSUMER_KEY, MPESA_CONSUMER_SECRET, MPESA_PASSKEY) are not configured yet. Please pay via M-Pesa Till 4552800 or WhatsApp.');
    }
    if (order.method === 'mpesa') {
      const msisdn = normalizePhone(order.phone);
      if (!/^254[17]\d{8}$/.test(msisdn)) throw Error('Enter a Kenyan M-Pesa phone number.');
      order.phone = msisdn;
    }
    store.orders.unshift(order);
    order.items.forEach((it) => {
      const p = store.products.find((p) => p.id === it.id);
      if (!p) return;
      const ps = store.productSales[p.id] || { name: p.name, category: p.category, totalQty: 0, totalRevenue: 0, orders: 0 };
      ps.totalQty = (ps.totalQty || 0) + it.qty;
      ps.totalRevenue = (ps.totalRevenue || 0) + it.price * it.qty;
      ps.orders = (ps.orders || 0) + 1;
      ps.lastSale = new Date().toISOString();
      store.productSales[p.id] = ps;
    });
    persist();
    checkLowStock();
    if (order.method === 'mpesa') {
      try {
        const details = await mpesaStkPush(order, req);
        order.checkoutRequestId = details.CheckoutRequestID;
        order.paymentStatus = 'pending';
        const txRecord = { checkoutRequestId: details.CheckoutRequestID, status: 'PENDING', createdAt: Date.now(), orderId: order.id, amount: order.total };
        transactions.set(details.CheckoutRequestID, txRecord);
        dbHandle.upsertMpesaTx(txRecord);
        persist();
      } catch (e) {
        order.paymentStatus = 'error';
        persist();
        sendCustomerPaymentHelpNotification(order, e.message).catch(() => {});
        reportSystemAlert({
          severity: 'critical',
          sector: 'mpesa',
          title: 'M-Pesa STK Push Failed',
          detail: e.message,
          reportedBy: order.customer || order.phone,
          reportedByEmail: order.customerEmail || '',
          reportedByUserId: order.userId || '',
          context: {
            orderId: order.id,
            customerName: order.customer || '',
            mpesaPhone: order.phone || '',
            accountEmail: order.customerEmail || '',
            total: order.total,
          },
        }).catch(() => {});
        const waDigits = String(store.settings.whatsapp || env.WHATSAPP_NUMBER || '254716051865').replace(/\D/g, '');
        return res.status(502).json({
          error: 'M-Pesa STK push failed: ' + e.message,
          orderId: order.id,
          helpWhatsappUrl: `https://wa.me/${waDigits}?text=${encodeURIComponent(`Hello Maison Presi, I need help completing payment for Order ${order.id} (KES ${order.total}).`)}`,
          helpPhone: `+${waDigits}`,
        });
      }
    }
    res.status(201).json({
      id: order.id,
      total: order.total,
      method: order.method,
      items: order.items,
      customer: order.customer,
      address: order.address,
      deliveryZone: order.deliveryZone,
      deliveryFee: order.deliveryFee,
      subtotal: order.subtotal,
      discount: order.discount,
      whatsapp: publicSettings().whatsapp,
      paymentStatus: order.paymentStatus,
      checkoutRequestId: order.checkoutRequestId,
    });
  } catch (e) {
    const c = req.session?.customer;
    const reqName = cleanText(req.body?.customer || '', 120);
    const reqPhone = cleanText(req.body?.phone || '', 40);
    const acctEmail = cleanText(c?.email || '', 200).toLowerCase();
    reportSystemAlert({
      severity: 'high',
      sector: 'checkout',
      title: 'Purchase Request Failed',
      detail: e.message,
      reportedBy: c ? `${c.name} (${c.email})` : (reqName || reqPhone || 'Checkout Guest'),
      reportedByEmail: acctEmail,
      reportedByUserId: c?.id || '',
      context: {
        ip: req.ip,
        method: req.body?.method,
        customerName: reqName || c?.name || '',
        mpesaPhone: reqPhone,
        accountEmail: acctEmail,
      },
    }).catch(() => {});
    res.status(400).json({ error: e.message });
  }
});

async function mpesaStkPush(order, req = null) {
  if (!publicSettings().mpesaReady) {
    throw Error('M-Pesa Daraja credentials in .env / Render are missing or placeholders.');
  }
  const phone = normalizePhone(order.phone);
  if (!/^254[71]\d{8}$/.test(phone)) throw Error('Invalid Kenyan M-Pesa phone number.');
  order.phone = phone;
  const token = await getDarajaAccessToken();
  const timestamp = getDarajaTimestamp();
  const password = Buffer.from(`${DARAJA_SHORTCODE}${DARAJA_PASSKEY}${timestamp}`).toString('base64');
  const callback = getMpesaCallbackUrl(req);
  if (!callback || !/^https?:\/\//.test(callback)) throw Error('M-Pesa callback URL is not configured.');
  if (!callback.startsWith('https://') && DARAJA_ENV !== 'sandbox') {
    throw Error('Production requires HTTPS SITE_URL (e.g. https://maison-presi.onrender.com).');
  }
  const payload = {
    BusinessShortCode: DARAJA_SHORTCODE,
    Password: password,
    Timestamp: timestamp,
    TransactionType: DARAJA_TX_TYPE,
    Amount: Math.ceil(order.total),
    PartyA: order.phone,
    PartyB: DARAJA_TX_TYPE === 'CustomerPayBillOnline' ? DARAJA_SHORTCODE : DARAJA_TILL_NUMBER,
    PhoneNumber: order.phone,
    CallBackURL: callback,
    AccountReference: order.id.slice(0, 12),
    TransactionDesc: 'Maison Presi',
  };
  const r = await fetch(`${DARAJA_BASE_URL}/mpesa/stkpush/v1/processrequest`, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const json = await r.json();
  if (!r.ok || json.ResponseCode !== '0') {
    throw Error(json.errorMessage || json.ResponseDescription || 'STK request rejected');
  }
  return json;
}

async function getDarajaAccessToken() {
  const auth = Buffer.from(`${DARAJA_CONSUMER_KEY}:${DARAJA_CONSUMER_SECRET}`).toString('base64');
  const a = await fetch(`${DARAJA_BASE_URL}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: 'Basic ' + auth },
  });
  if (!a.ok) {
    const body = await a.text();
    throw Error('Could not authenticate Daraja: HTTP ' + a.status + ' ' + body);
  }
  const { access_token } = await a.json();
  return access_token;
}

function getDarajaTimestamp(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Nairobi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const m = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${m.year}${m.month}${m.day}${m.hour}${m.minute}${m.second}`;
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
  const order = store.orders.find((o) => o.checkoutRequestId === cb.CheckoutRequestID);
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
        reportSystemAlert({
          severity: 'critical',
          sector: 'mpesa',
          title: 'M-Pesa Amount Mismatch',
          detail: order.mpesaResult,
          reportedBy: order.customer || order.phone,
          reportedByEmail: order.customerEmail || '',
          reportedByUserId: order.userId || '',
          context: {
            orderId: order.id,
            customerName: order.customer || '',
            mpesaPhone: order.phone || '',
            accountEmail: order.customerEmail || '',
            receipt,
            paidAmount,
            expectedAmount: Math.ceil(order.total),
          },
        }).catch(() => {});
      } else {
        markOrderPaid(order, receipt, cb.ResultDesc);
        saveOrderReceipt(order);
      }
    } else {
      order.paymentStatus = 'failed';
      order.mpesaResult = cleanText(cb.ResultDesc, 200);
      persist();
      sendCustomerPaymentHelpNotification(order, order.mpesaResult).catch(() => {});
      reportSystemAlert({
        severity: 'high',
        sector: 'mpesa',
        title: 'M-Pesa Payment Failed / Cancelled',
        detail: order.mpesaResult || `ResultCode ${cb.ResultCode}`,
        reportedBy: order.customer || order.phone,
        reportedByEmail: order.customerEmail || '',
        reportedByUserId: order.userId || '',
        context: {
          orderId: order.id,
          customerName: order.customer || '',
          mpesaPhone: order.phone || '',
          accountEmail: order.customerEmail || '',
          total: order.total,
          resultCode: cb.ResultCode,
        },
      }).catch(() => {});
    }
  }

  if (tx) {
    tx.status =
      cb.ResultCode === 0
        ? order && order.paymentStatus === 'amount_mismatch'
          ? 'AMOUNT_MISMATCH'
          : 'PAID'
        : 'FAILED';
    tx.ResultCode = cb.ResultCode;
    tx.ResultDesc = cleanText(cb.ResultDesc, 200);
    if (receipt) tx.receipt = receipt;
    if (paidAmount) tx.amount = paidAmount;
    dbHandle.upsertMpesaTx({ checkoutRequestId: cb.CheckoutRequestID, ...tx });
  } else {
    dbHandle.upsertMpesaTx({
      checkoutRequestId: cb.CheckoutRequestID,
      orderId: order?.id || '',
      status: cb.ResultCode === 0 ? 'PAID' : 'FAILED',
      ResultCode: cb.ResultCode,
      ResultDesc: cleanText(cb.ResultDesc, 200),
      receipt,
      amount: paidAmount,
    });
  }

  res.json({ ResultCode: 0, ResultDesc: 'Accepted' });
});

app.get('/api/mpesa/status/:checkoutRequestId', async (req, res) => {
  const id = req.params.checkoutRequestId;
  const tx = transactions.get(id) || (await dbHandle.getMpesaTx(id));
  const order = store.orders.find((o) => o.checkoutRequestId === id);

  if (tx && (tx.status === 'PAID' || tx.status === 'FAILED' || tx.status === 'AMOUNT_MISMATCH')) {
    return res.json(tx);
  }
  if (order && order.paymentStatus === 'paid') {
    return res.json({ status: 'PAID', ResultCode: 0, ResultDesc: order.mpesaResult || 'Success', receipt: order.mpesaReceipt || '' });
  }
  if (order && order.paymentStatus === 'amount_mismatch') {
    return res.json({ status: 'AMOUNT_MISMATCH', ResultCode: 0, ResultDesc: order.mpesaResult || 'Amount mismatch', receipt: order.mpesaReceipt || '' });
  }
  if (order && order.paymentStatus === 'failed') {
    return res.json({ status: 'FAILED', ResultDesc: order.mpesaResult || 'Payment failed' });
  }

  try {
    const token = await getDarajaAccessToken();
    const timestamp = getDarajaTimestamp();
    const password = Buffer.from(`${DARAJA_SHORTCODE}${DARAJA_PASSKEY}${timestamp}`).toString('base64');
    const r = await fetch(`${DARAJA_BASE_URL}/mpesa/stkpushquery/v1/query`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        BusinessShortCode: DARAJA_SHORTCODE,
        Password: password,
        Timestamp: timestamp,
        CheckoutRequestID: id,
      }),
    });
    const data = await r.json();
    if (String(data.ResultCode) === '0') {
      if (order) markOrderPaid(order, order.mpesaReceipt || '', data.ResultDesc);
      const updated = { ...(tx || {}), checkoutRequestId: id, orderId: order?.id || '', status: 'PAID', ResultCode: 0, ResultDesc: data.ResultDesc };
      transactions.set(id, updated);
      dbHandle.upsertMpesaTx(updated);
      return res.json(updated);
    }
    if (data.ResultCode !== undefined && String(data.ResultCode) !== '0') {
      if (order && order.paymentStatus !== 'paid') {
        order.paymentStatus = 'failed';
        order.mpesaResult = cleanText(data.ResultDesc, 200);
        persist();
      }
      const updated = { ...(tx || {}), checkoutRequestId: id, orderId: order?.id || '', status: 'FAILED', ResultCode: data.ResultCode, ResultDesc: data.ResultDesc };
      transactions.set(id, updated);
      dbHandle.upsertMpesaTx(updated);
      return res.json(updated);
    }
  } catch {}

  res.json(tx || { status: 'PENDING' });
});

app.use('/api', (err, req, res, next) => {
  if (err instanceof multer.MulterError) return res.status(400).json({ error: err.message });
  reportSystemAlert({
    severity: 'critical',
    sector: 'server',
    title: 'Unhandled API Error',
    detail: err?.message || 'Unknown Express error',
    context: { method: req.method, path: req.originalUrl },
  }).catch(() => {});
  res.status(500).json({ error: 'Server error' });
});

process.on('unhandledRejection', (reason) => {
  const msg = reason instanceof Error ? reason.message : String(reason);
  console.error('UnhandledRejection:', msg);
  reportSystemAlert({ severity: 'critical', sector: 'server', title: 'Unhandled Promise Rejection', detail: msg }).catch(() => {});
});

process.on('uncaughtException', (err) => {
  console.error('UncaughtException:', err.message);
  reportSystemAlert({ severity: 'critical', sector: 'server', title: 'Uncaught Server Exception', detail: err.message }).catch(() => {});
});
app.get('/robots.txt', (req, res) => {
  const baseUrl = (env.RENDER_EXTERNAL_URL || env.SITE_URL || `${req.get('x-forwarded-proto') || req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  res.type('text/plain').send(
    `User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\n\nSitemap: ${baseUrl}/sitemap.xml\n`
  );
});

app.get('/sitemap.xml', (req, res) => {
  const baseUrl = (env.RENDER_EXTERNAL_URL || env.SITE_URL || `${req.get('x-forwarded-proto') || req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  const today = new Date().toISOString().slice(0, 10);
  res.type('application/xml').send(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url>\n    <loc>${baseUrl}/</loc>\n    <lastmod>${today}</lastmod>\n    <changefreq>daily</changefreq>\n    <priority>1.0</priority>\n  </url>\n</urlset>\n`
  );
});

app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

const server = app.listen(Number(env.PORT || 3000), () => {
  console.log('Maison Presi running at http://localhost:' + (env.PORT || 3000));
  console.log(
    'MPESA DEBUG: consumerKey=',
    Boolean(DARAJA_CONSUMER_KEY),
    'secret=',
    Boolean(DARAJA_CONSUMER_SECRET),
    'shortcode=',
    DARAJA_SHORTCODE,
    'till=',
    DARAJA_TILL_NUMBER,
    'passkey=',
    Boolean(DARAJA_PASSKEY),
    'env=',
    DARAJA_ENV,
    'googleClientId=',
    Boolean(GOOGLE_CLIENT_ID)
  );
});

async function gracefulShutdown(signal) {
  console.log(`Received ${signal}, flushing database writes...`);
  try {
    await dbHandle.flush?.();
  } catch (e) {
    console.error('Flush error during shutdown:', e.message);
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
