# Maison Presi — ecommerce starter

A mobile-friendly fragrance/beauty online shop with the client's provided branding, an original generated campaign visual, catalogue, search/filter, product details, cart, checkout request flow, and private admin product & order management.

## Requirements
- Node.js 20+ and npm.

## Run locally (Windows PowerShell)
1. Unzip the folder.
2. Open PowerShell in the `maison-presi` folder.
3. Run `npm install`.
4. Copy `.env.example` to `.env` (`Copy-Item .env.example .env`).
5. Update `SESSION_SECRET` and `ADMIN_EMAIL`, `ADMIN_PASSWORD` and `WHATSAPP_NUMBER` in `.env`. Enter WhatsApp as international digits, for example `2547XXXXXXXX` (use **your own real business number**).
6. Run `npm run dev`.
7. Visit `http://localhost:3000`.
8. Admin page: `http://localhost:3000/#admin` (sign in with the email/password from `.env`).

## Configure the store
- Edit products and upload **real product photos** from the admin dashboard. The 4 seeded products and prices are **fictional placeholders**, not the client's inventory. They intentionally display illustrative bottle placeholders until photos are added.
- The logo is a supplied client image. The campaign image was generated with Microsoft Copilot. Do not assume its depicted perfume/cosmetics are real purchasable products.
- Add real descriptions, sizes, prices, ingredients, and verified product claims.
- Connect verified Instagram, Facebook and TikTok URLs in `.env` and restart.
- Set `DELIVERY_FEE` to an accurate business policy. Customers currently see a flat estimate.

## Payments
- **WhatsApp:** Set `WHATSAPP_NUMBER`. Orders are recorded server-side as unpaid, then a WhatsApp chat opens with details drafted. The customer must press Send, and the store owner must confirm and fulfill the order. A pop-up blocker may prevent opening WhatsApp; allow pop-ups if necessary.
- **M-Pesa:** Integration scaffold uses Safaricom Daraja STK Push. Register your app at https://developer.safaricom.co.ke/ and configure `MPESA_CONSUMER_KEY`, `MPESA_CONSUMER_SECRET`, `MPESA_SHORTCODE`, `MPESA_PASSKEY`, `MPESA_TRANSACTION_TYPE`, and a strong `MPESA_CALLBACK_TOKEN`. `SITE_URL` must be a publicly reachable URL for live callbacks. Test in **sandbox** first (sandbox M-Pesa payments are simulated), then apply for production credentials. Never put secrets in public JavaScript.
- An accepted STK request is **not proof of payment**. The callback updates the local order's payment status. Before live use, validate callbacks with IP restrictions/verification, add a transaction status reconciliation workflow, idempotency review and audit logs.

## Important launch hardening
This is a functional **development starter**, not a production-ready commerce platform:
- Replace JSON file storage with PostgreSQL or another transaction-safe backed-up database and use transactional stock reservations to avoid overselling.
- Replace the default in-memory session store with Redis or a production session store, set up HTTPS, strong secrets, secure cookies, CSRF protections and an image scanning strategy.
- Add refund/cancellation logic, delivery options with accurate fees, shipping notifications, privacy/terms/returns pages, inventory adjustments for WhatsApp orders, customer confirmation, accessible error handling, and tests.
- For M-Pesa: authoritative confirmation and reconciliation, callback allowlisting, robust retries and monitoring, settlement verification, and production go-live approval. Merchant settings belong only on the server.
- Back up `data/store.json` and uploaded files during development. Do not commit `.env` or customer data to Git.
- Use a production hosting plan capable of running the Node.js server with persistent database and image storage. Static-only hosting won't run the backend.

## Layout
- `public/index.html` - responsive storefront and private admin modal
- `public/styles.css` - branding and layout
- `public/app.js` - catalogue, cart, checkout, order & admin UI
- `server.js` - API, sessions, file products/orders, M-Pesa scaffold
- `public/assets/logo.png` - uploaded customer brand image
- `public/assets/campaign.png` - AI-generated editorial campaign image
