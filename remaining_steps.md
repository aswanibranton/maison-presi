# Maison Presi — Production Launch Steps

## Final Production Commands

### 1. Update `.env` for Production

Replace the sandbox section in `.env` with your live production credentials:

```env
PORT=3000
SITE_URL=https://your-production-domain.com
SESSION_SECRET=<generate-a-long-random-secret>
ADMIN_EMAIL=maisonpresi@gmail.com
ADMIN_PASSWORD=<strong-admin-password>
ALERT_EMAIL=maisonpresi@gmail.com
WHATSAPP_NUMBER=254716051865
MPESA_TILL=4552800
INSTAGRAM_URL=https://www.instagram.com/misspresidentke_?evlk=MW52eDZ6bmhsbmM3cA==
TIKTOK_URL=https://www.tiktok.com/@maisonpresi_ke?is_from_webapp=1&sender_device=pc
FACEBOOK_URL=https://www.facebook.com/maisonpresi
STORE_EMAIL=maisonpresi@gmail.com
DELIVERY_FEE=250
COOKIE_SECURE=true

# Email (SMTP) for low-stock alerts
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=<your-smtp-user>
SMTP_PASS=<your-smtp-pass>

# M-Pesa Daraja LIVE production configuration
MPESA_ENV=production
MPESA_CONSUMER_KEY=<your-live-consumer-key>
MPESA_CONSUMER_SECRET=<your-live-consumer-secret>
MPESA_SHORTCODE=5144060
MPESA_PASSKEY=<your-live-passkey>
MPESA_TRANSACTION_TYPE=CustomerBuyGoodsOnline
MPESA_CALLBACK_TOKEN=<your-live-callback-token>
```

> **Important:** Rotate your live Consumer Key, Consumer Secret, and Passkey in the Daraja portal immediately after first use. Never commit `.env` to version control.

### 2. Verify Requirements

- Node.js installed (`node --version`)
- All dependencies installed (`npm install`)
- `.env` file present with live production credentials
- `SITE_URL` set to your production HTTPS domain (required for Safaricom callbacks)

### 3. Launch the Live Server

```powershell
# Stop any running node processes
Stop-Process -Name "node" -ErrorAction SilentlyContinue

# Start the production server
node server.js
```

Expected output:
```
Maison Presi running at http://localhost:3000
M-Pesa Daraja configured: production shortcode 5144060 till 4552800
```

### 4. Verify the Health Endpoint

Open in browser or curl:
```powershell
# Returns JSON: {"ok":true,"env":"production","tillNumber":"4552800","configured":true}
curl http://localhost:3000/health
```

### 5. Test Live STK Push

1. Open `https://your-production-domain.com` (or `http://localhost:3000` for local testing)
2. Add items to cart → Checkout → **M-Pesa Prompt**
3. Enter name, Kenyan phone (`07XXXXXXXX`), delivery location → **Confirm Order**
4. Your phone receives the SIM Toolkit PIN prompt → enter your PIN
5. Click **"Confirm Payment"** → polls backend → confirms payment

### 6. Admin Portal (PIN: `2580`)

- Go to `https://your-production-domain.com/admin`
- Enter PIN `2580`
- Verify orders appear under **Awaiting Payment** → confirm → **Paid** → **Dispatched** → **Delivered**
- Check low-stock alerts (< 4 remaining) → **Email Restock Alert** to `maisonpresi@gmail.com`

### 7. Production Checklist

- [ ] `.env` has live production credentials (not sandbox `174379`)
- [ ] `MPESA_ENV=production`
- [ ] `MPESA_SHORTCODE=5144060`
- [ ] `MPESA_TILL=4552800`
- [ ] `SITE_URL` is your public HTTPS domain (not localhost)
- [ ] `COOKIE_SECURE=true`
- [ ] Safaricom callback URL is reachable (production domain)
- [ ] Consumer Key/Secret/Passkey rotated after first test
- [ ] Admin PIN `2580` works
- [ ] Low-stock email alert configured (SMTP credentials set)

## Emergency Commands

```powershell
# Stop server
Stop-Process -Name "node"

# Restart server
Stop-Process -Name "node" -ErrorAction SilentlyContinue; node server.js

# View server logs
# (logs are in the terminal where `node server.js` is running)
```
