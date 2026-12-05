import 'dotenv/config';

const nodeEnv = process.env.NODE_ENV || 'development';
const isProd = nodeEnv === 'production';
const bool = (v, d) => (v === undefined ? d : ['1', 'true', 'yes'].includes(String(v).toLowerCase()));

function required(name, devFallback) {
  const v = process.env[name];
  if (v) return v;
  if (isProd) throw new Error(`Missing required environment variable ${name}`);
  return devFallback;
}

export const env = {
  nodeEnv,
  isProd,
  isTest: nodeEnv === 'test',
  port: Number(process.env.PORT || 3000),
  mongoUri: required('MONGODB_URI', 'mongodb://127.0.0.1:27017/farmaslog'),
  jwtSecret: required('JWT_SECRET', 'dev-only-jwt-secret-change-me'),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '8h',
  lookupHmacSecret: required('LOOKUP_HMAC_SECRET', 'dev-only-lookup-secret'),
  // First-run helper for hosts with no shell (e.g. Render free plan). See src/bootstrap.js.
  bootstrapAdminEmail: (process.env.BOOTSTRAP_ADMIN_EMAIL || '').trim().toLowerCase(),
  bootstrapAdminPassword: process.env.BOOTSTRAP_ADMIN_PASSWORD || '',
  paystackSecret: process.env.PAYSTACK_SECRET_KEY || '',
  paystackServerVerify: bool(process.env.PAYSTACK_SERVER_VERIFY, nodeEnv !== 'test'),
  uploadDir: process.env.UPLOAD_DIR || './uploads',
  corsOrigins: (process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
  // Synthetic test records: on by default outside production. A STAGING deploy (NODE_ENV=production) can opt in
  // with ALLOW_SYNTHETIC=true so the smoke test can run. Never set this on the real production service.
  allowSynthetic: bool(process.env.ALLOW_SYNTHETIC, !isProd),
  verifyIncludeCoordinates: bool(process.env.VERIFY_INCLUDE_COORDINATES, false),
  // Consent text placeholders (see src/config/consent.js). Unset values show as [bracketed] gaps in the consent text.
  consent: {
    registeredAddress: process.env.CONSENT_REGISTERED_ADDRESS || '',
    // Defaults are FarmasLog's published contact details (frankiecode.org.ng/about). An administrator can edit them in the dashboard.
    email: process.env.CONSENT_CONTACT_EMAIL || 'info@frankiecode.org.ng',
    phone: process.env.CONSENT_CONTACT_PHONE || '0802 863 8349',
    whatsapp: process.env.CONSENT_CONTACT_WHATSAPP || '0706 758 4686',
    retention: process.env.CONSENT_RETENTION_PERIOD || '',
    hosting: process.env.CONSENT_HOSTING || '',
    // When true, records flagged needs_reconsent are hidden from partner verification. Withdrawn records are ALWAYS hidden.
    hideNeedsReconsent: bool(process.env.HIDE_NEEDS_RECONSENT, false),
  },
  // SMS (one-time codes). Provider 'termii' needs TERMII_API_KEY. In tests/dev with no key, codes go to an in-memory outbox instead.
  sms: {
    provider: (process.env.SMS_PROVIDER || (process.env.TERMII_API_KEY ? 'termii' : (isProd ? 'none' : 'memory'))).toLowerCase(),
    termiiApiKey: process.env.TERMII_API_KEY || '',
    termiiBaseUrl: (process.env.TERMII_BASE_URL || 'https://api.ng.termii.com').replace(/\/+$/, ''),
    senderId: process.env.TERMII_SENDER_ID || 'FarmasLog',
    channel: process.env.TERMII_CHANNEL || 'dnd', // 'dnd' reaches numbers on Do-Not-Disturb; 'generic' is cheaper but is blocked there
  },
  // Cloudflare Turnstile. Required in production unless CAPTCHA_REQUIRED=false. If required and no secret is set, requests fail closed.
  captcha: {
    required: bool(process.env.CAPTCHA_REQUIRED, isProd),
    turnstileSecret: process.env.TURNSTILE_SECRET || '',
    verifyUrl: process.env.TURNSTILE_VERIFY_URL || 'https://challenges.cloudflare.com/turnstile/v0/siteverify',
  },
  otp: {
    // 'live' sends a real text message. 'test' sends nothing and accepts one fixed code, so the flow can be tried without an SMS
    // provider. Records registered while in test mode are marked as test data. In production it also needs ALLOW_TEST_OTP=true.
    // 'screen' makes a different random code for each request and shows it on the page instead of texting it, for when no SMS provider
    // is ready yet. It proves nothing about who owns the phone, so those records are marked phoneCheck 'on_screen' for staff to confirm.
    mode: ['test', 'screen'].includes((process.env.OTP_MODE || 'live').toLowerCase()) ? (process.env.OTP_MODE).toLowerCase() : 'live',
    testCode: process.env.OTP_TEST_CODE || '123456',
    ttlMinutes: Number(process.env.OTP_TTL_MINUTES || 10),
    maxAttempts: Number(process.env.OTP_MAX_ATTEMPTS || 5),
    maxSendsPerHour: Number(process.env.OTP_MAX_SENDS_PER_HOUR || 3),
    resendSeconds: Number(process.env.OTP_RESEND_SECONDS || 30),
    proofMinutes: Number(process.env.OTP_PROOF_MINUTES || 15),
  },
  ndviThreshold: Number(process.env.NDVI_THRESHOLD || 0.3),
  areaTolerance: Number(process.env.AREA_DISCREPANCY_TOLERANCE || 0.3),
};

if (env.otp.mode === 'screen' && isProd && !bool(process.env.ALLOW_SCREEN_OTP, false)) {
  throw new Error('OTP_MODE=screen in production also needs ALLOW_SCREEN_OTP=true. It shows the code on the page instead of texting it, so it does not prove who owns a phone number.');
}
if (env.otp.mode === 'test') {
  if (!/^\d{6}$/.test(env.otp.testCode)) throw new Error('OTP_TEST_CODE must be exactly 6 digits');
  if (isProd && !bool(process.env.ALLOW_TEST_OTP, false)) throw new Error('OTP_MODE=test in production also needs ALLOW_TEST_OTP=true. Never use it on the real service: anyone could register with the fixed code.');
}
if (isProd && env.jwtSecret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters in production');
