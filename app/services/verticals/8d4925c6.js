const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { createSessionAndAlert } = require('../devin-session');

const SERVICE = 'aramco-identity-gateway';
const TOKEN_AUDIENCE = 'supplier-portal';
const CHALLENGE_TTL_MS = 5 * 60 * 1000;

// Synthetic supplier users. Passwords are demo values shown on the page.
const SHARED_USERS = {
  'vendor.10048213': {
    userId: 'vendor.10048213',
    password: 'Demo@1234',
    fullName: 'Khalid Al-Otaibi',
    company: 'Gulf Valve & Fitting Co.',
    vendorId: '10048213',
    signingCohort: 'international',
  },
};

/**
 * One tenant per demo owner. Each tenant owns the supplier user whose
 * sign-in token is issued with that tenant's rotated signing key, so trusting
 * one tenant's key leaves every other tenant's sign-in failing as before.
 *
 * There is no shared or default tenant: the vertical is reachable only at
 * /8d4925c6/<slug>. Add an owner by adding an entry here with an unused
 * signing cohort and key ID.
 */
const TENANTS = {
  nouf: {
    slug: 'nouf',
    label: 'Aramco Supplier Portal — Sign In (Nouf)',
    user: {
      userId: 'vendor.10071946',
      password: 'Demo@1234',
      fullName: 'Reem Al-Zahrani',
      company: 'Eastern Province Industrial Supplies',
      vendorId: '10071946',
      // In-Kingdom suppliers moved to the rotated signing key first.
      signingCohort: 'in_kingdom_nouf',
    },
  },
};

// Which signing key the token service uses for each supplier cohort.
const COHORT_SIGNING_KEY = {
  international: 'sp-sign-2025-11',
  in_kingdom_nouf: 'sp-sign-2026-12-nouf',
};

// Token service key ring. Key material is generated per process, never stored.
const ISSUER_KEY_RING = Object.fromEntries(
  Object.values(COHORT_SIGNING_KEY).map((kid) => [kid, crypto.randomBytes(32)]),
);

// Signing keys the identity gateway trusts when it verifies a sign-in token.
const TRUSTED_SIGNING_KEYS = {
  'sp-sign-2025-11': {
    algorithm: 'sha256',
    audience: TOKEN_AUDIENCE,
    activatedOn: '2025-11-02',
  },
};

const SLACK_MEMBER_ID = process.env.SLACK_MEMBER_ID_8D4925C6 || process.env.LOGIN_SLACK_MEMBER_ID || 'U0C1N7TQ7MM';

const SENTRY_ISSUE_QUERY = 'is:unresolved verifySignInToken';

const REMEDIATION_DIRECTIVE = `Repository: COG-GTM/event-driven-devin. Scope: only the supplier portal sign-in failure below. This repository hosts many independent demo verticals, each with its own intentional bug and its own Sentry issues; ignore every issue that is not from the route named in the alert's route tag and do not modify any other vertical. The failing surface is the Aramco-styled supplier portal sign-in page at app/public/verticals/8d4925c6.html, served per demo owner at GET /8d4925c6/<tenant>. "Continue" posts to POST /api/8d4925c6/<tenant>/signin, which checks the credentials and has the token service issue a signed sign-in token; "Verify and sign in" posts the token and the one-time code to POST /api/8d4925c6/<tenant>/verify (app/routes/verticals/8d4925c6.js). The pipeline lives in app/services/verticals/8d4925c6.js: verifySignIn -> verifySignInToken. The token service signs with the key in COHORT_SIGNING_KEY for the supplier's cohort; verifySignInToken looks the token's key ID up in TRUSTED_SIGNING_KEYS, so a token signed with a key ID the gateway does not trust cannot be verified. This is a security control: the fix must keep it failing closed. Use the key ID named in the alert's signing_key_id tag as the remediation target: register only that key ID in TRUSTED_SIGNING_KEYS (algorithm, audience, activation date), and make a token with an untrusted key ID fail as a handled configuration error with HTTP 500 and no session rather than a TypeError. Do not skip signature, audience or expiry checks, do not trust key IDs wholesale, and do not log token or key material. Add tests: the affected user signs in, an unknown key ID is rejected without a session, and a tampered signature is rejected. Verify by starting the server (node app/server.js) and signing in as the affected user, and confirm npm run lint and npm test pass.

The sign-in surface is served per demo owner: every tenant in TENANTS is reachable only at /8d4925c6/<slug>, and each tenant owns its own user, cohort and key ID. Register only the key ID named in the alert and leave every other tenant's key untouched.

Verification evidence is mandatory and must be visual, not curl-only: with the server running, open the sign-in page for the affected tenant in a real browser, sign in as the affected user, and record your screen for the whole attempt so the recording shows the form, the one-time code step, and the successful sign-in that replaces the previous "Access denied" panel. Attach a screenshot and an animated webp of the recording to the pull request under a "Fix Verification" heading.`;

function getTenant(slug) {
  const key = String(slug || '').trim().toLowerCase();
  return Object.hasOwn(TENANTS, key) ? TENANTS[key] : undefined;
}

const DIRECTORIES = Object.fromEntries(
  Object.entries(TENANTS).map(([slug, tenant]) => [
    slug,
    { ...SHARED_USERS, [tenant.user.userId]: tenant.user },
  ]),
);

function routeTag(tenant) {
  return `/api/8d4925c6/${tenant.slug}/verify`;
}

// Demo users the page offers as quick-fill; passwords stay server-side.
function demoUsers(slug) {
  const tenant = getTenant(slug);
  if (!tenant) return undefined;
  return Object.values(DIRECTORIES[tenant.slug]).map((user) => ({
    userId: user.userId,
    fullName: user.fullName,
    company: user.company,
  }));
}

function failure(name, message, code, statusCode) {
  const error = new Error(message);
  error.name = name;
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

function encode(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function issueSignInToken(user, tenant) {
  const kid = COHORT_SIGNING_KEY[user.signingCohort];
  const header = encode({ alg: 'HS256', typ: 'JWT', kid });
  const payload = encode({
    sub: user.userId,
    tenant: tenant.slug,
    aud: TOKEN_AUDIENCE,
    exp: Date.now() + CHALLENGE_TTL_MS,
    jti: uuidv4(),
  });
  const signature = crypto.createHmac('sha256', ISSUER_KEY_RING[kid]).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}

function decodeSegment(segment) {
  try {
    return JSON.parse(Buffer.from(String(segment), 'base64url').toString('utf8'));
  } catch {
    throw failure('AuthenticationError', 'Sign-in token is malformed', 'INVALID_TOKEN', 401);
  }
}

function verifySignInToken(token) {
  const [headerSegment, payloadSegment, signature] = String(token || '').split('.');
  const header = decodeSegment(headerSegment);
  const claims = decodeSegment(payloadSegment);

  // A key ID the token service never issued is a forged token, not a rotation gap.
  if (!Object.hasOwn(ISSUER_KEY_RING, String(header.kid))) {
    throw failure('AuthenticationError', 'Sign-in token was not issued by this portal', 'INVALID_TOKEN', 401);
  }

  const trustedKey = TRUSTED_SIGNING_KEYS[header.kid];
  const expected = crypto
    .createHmac(trustedKey.algorithm, ISSUER_KEY_RING[header.kid])
    .update(`${headerSegment}.${payloadSegment}`)
    .digest();
  const presented = Buffer.from(String(signature || ''), 'base64url');

  if (presented.length !== expected.length || !crypto.timingSafeEqual(presented, expected)) {
    throw failure('AuthenticationError', 'Sign-in token signature is not valid', 'INVALID_TOKEN', 401);
  }
  if (claims.aud !== trustedKey.audience) {
    throw failure('AuthenticationError', 'Sign-in token was issued for another audience', 'INVALID_TOKEN', 401);
  }
  if (!(claims.exp > Date.now())) {
    throw failure('AuthenticationError', 'Sign-in token has expired', 'TOKEN_EXPIRED', 401);
  }

  return { ...claims, kid: header.kid };
}

function requireTenant(slug) {
  const tenant = getTenant(slug);
  if (!tenant) throw failure('ValidationError', `Unknown sign-in tenant "${slug}"`, 'UNKNOWN_TENANT', 400);
  return tenant;
}

// Step 1: check the credentials and have the token service issue a sign-in token.
async function startSignIn(data) {
  const tenant = requireTenant(data.tenant);
  const userId = String(data.userId || '').trim().toLowerCase();
  const user = DIRECTORIES[tenant.slug][userId];

  if (!userId || !data.password) {
    throw failure('ValidationError', 'User ID and password are required', 'MISSING_CREDENTIALS', 400);
  }
  if (!user || user.password !== data.password) {
    throw failure('ValidationError', 'Incorrect user ID or password', 'INVALID_CREDENTIALS', 400);
  }

  return {
    success: true,
    challenge: {
      token: issueSignInToken(user, tenant),
      deliveredTo: `+966 5•• ••• •${user.vendorId.slice(-2)}`,
      expiresInSeconds: CHALLENGE_TTL_MS / 1000,
    },
  };
}

function peekKeyId(token) {
  try {
    return decodeSegment(String(token || '').split('.')[0]).kid || 'unknown';
  } catch {
    return 'unknown';
  }
}

// Step 2: verify the sign-in token and the one-time code, then open a session.
async function verifySignIn(data) {
  const startTime = Date.now();
  const tenant = requireTenant(data.tenant);

  if (!/^\d{6}$/.test(String(data.code || ''))) {
    throw failure('ValidationError', 'Enter the 6-digit verification code', 'INVALID_CODE', 400);
  }

  const signingKeyId = peekKeyId(data.token);

  logger.info('Verifying supplier sign-in', {
    signingKeyId,
    service: SERVICE,
    route: routeTag(tenant),
  });

  try {
    const claims = verifySignInToken(data.token);
    const user = DIRECTORIES[tenant.slug][claims.sub];
    if (!user || claims.tenant !== tenant.slug) {
      throw failure('AuthenticationError', 'Sign-in token does not match this portal', 'INVALID_TOKEN', 401);
    }

    incrementMetric('supplier_signin.success', { route: routeTag(tenant), signing_key_id: claims.kid });
    recordTiming('supplier_signin.latency', Date.now() - startTime, { route: routeTag(tenant) });

    return {
      success: true,
      session: {
        sessionId: `SP-${uuidv4().replace(/-/g, '').slice(0, 10).toUpperCase()}`,
        fullName: user.fullName,
        company: user.company,
        vendorId: user.vendorId,
        signingKeyId: claims.kid,
        expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      },
    };
  } catch (error) {
    // Rejected tokens (4xx) are the control working; only unexpected failures page.
    if (error.statusCode && error.statusCode < 500) throw error;

    const duration = Date.now() - startTime;

    incrementMetric('supplier_signin.failure', {
      route: routeTag(tenant),
      errorClass: error.name,
      signing_key_id: signingKeyId,
    });
    recordTiming('supplier_signin.latency', duration, { route: routeTag(tenant), error: 'true' });

    logger.error('Supplier sign-in token verification failed', {
      signingKeyId,
      error: error.message,
      errorClass: error.name,
      durationMs: duration,
      service: SERVICE,
    });

    Sentry.captureException(error, {
      tags: {
        route: routeTag(tenant),
        service: SERVICE,
        signing_key_id: signingKeyId,
        alert_path: 'instant',
      },
      extra: { signingKeyId, reference: data.reference },
    });

    createSessionAndAlert({
      issueTitle: `${error.name}: ${error.message}`,
      issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=${encodeURIComponent(SENTRY_ISSUE_QUERY)}`,
      culprit: 'app/services/verticals/8d4925c6.js — verifySignInToken',
      errorType: error.name || 'Error',
      errorValue: error.message,
      service: SERVICE,
      verticalLabel: tenant.label,
      customer: '8d4925c6',
      slackMemberId: data.devinEmail ? '' : SLACK_MEMBER_ID,
      slackMemberIdFallback: SLACK_MEMBER_ID,
      devinUserId: data.devinUserId,
      devinEmail: data.devinEmail,
      devinOrgId: data.devinOrgId,
      promptAppendix: REMEDIATION_DIRECTIVE,
      tags: [
        { key: 'route', value: routeTag(tenant) },
        { key: 'service', value: SERVICE },
        { key: 'signing_key_id', value: signingKeyId },
      ],
      extra: { signingKeyId, reference: data.reference },
      level: 'error',
      platform: 'node',
      firstSeen: '',
      lastSeen: new Date().toISOString(),
      count: '',
      shortId: '',
      project: 'event-driven-devin',
      release: process.env.SENTRY_RELEASE || `${SERVICE}@1.0.0`,
      environment: process.env.DD_ENV || 'prod',
      triggeredRule: '',
    }).catch((alertError) => {
      logger.error('Failed to create Devin session for supplier sign-in error', {
        error: alertError.message,
      });
    });

    throw error;
  }
}

module.exports = {
  startSignIn,
  verifySignIn,
  verifySignInToken,
  issueSignInToken,
  getTenant,
  demoUsers,
  TENANTS,
  COHORT_SIGNING_KEY,
  TRUSTED_SIGNING_KEYS,
  REMEDIATION_DIRECTIVE,
};
