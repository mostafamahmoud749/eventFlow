import http from 'k6/http';
import { sleep } from 'k6';
import { SharedArray } from 'k6/data';
import { Counter } from 'k6/metrics';

export const BASE_URL = (__ENV.BASE_URL || 'http://api:3001').replace(/\/+$/, '');
export const FIXTURES_PATH = __ENV.FIXTURES_PATH || '/scripts/.fixtures.json';

export const SUMMARY_TREND_STATS = [
  'avg',
  'min',
  'med',
  'p(90)',
  'p(95)',
  'p(99)',
  'max',
];

export const http5xxErrors = new Counter('http_5xx_errors');
export const httpTransportErrors = new Counter('http_transport_errors');
export const httpRateLimited429 = new Counter('http_rate_limited_429');

export const HOLD_EXPECTED_STATUSES = http.expectedStatuses(201, 409);
export const REFRESH_REPLAY_EXPECTED_STATUSES = http.expectedStatuses(401);

export function parsePositiveInt(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return fallback;
  }
  const parsed = Number.parseInt(String(raw).trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function parseNonNegativeFloat(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return fallback;
  }
  const parsed = Number.parseFloat(String(raw).trim());
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export function parseDurationSeconds(raw, fallbackSeconds) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return fallbackSeconds;
  }
  const value = String(raw).trim().toLowerCase();

  if (/^\d+(\.\d+)?$/.test(value)) {
    const secs = Math.round(Number.parseFloat(value));
    return secs > 0 ? secs : fallbackSeconds;
  }

  const pattern = /(\d+(?:\.\d+)?)(ms|s|m|h)/g;
  let totalSeconds = 0;
  let matched = false;
  let match = pattern.exec(value);

  while (match !== null) {
    matched = true;
    const amount = Number.parseFloat(match[1]);
    const unit = match[2];
    if (unit === 'ms') totalSeconds += amount / 1000;
    else if (unit === 's') totalSeconds += amount;
    else if (unit === 'm') totalSeconds += amount * 60;
    else if (unit === 'h') totalSeconds += amount * 3600;
    match = pattern.exec(value);
  }

  const rounded = Math.round(totalSeconds);
  return matched && rounded > 0 ? rounded : fallbackSeconds;
}

export const THINK_TIME_SCALE = parseNonNegativeFloat(
  __ENV.THINK_TIME_SCALE,
  1,
);

function randomHex(length) {
  const chars = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < length; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

export const RUN_ID = `${Date.now().toString(36)}-${randomHex(6)}`;

export function makeStages(targetVus, durationSeconds) {
  const total = Math.max(1, Math.round(durationSeconds));
  if (total <= 2) {
    return [{ duration: `${total}s`, target: targetVus }];
  }

  const rampUp = Math.max(1, Math.round(total * 0.2));
  const rampDown = Math.max(1, Math.round(total * 0.15));
  const steady = Math.max(1, total - rampUp - rampDown);

  return [
    { duration: `${rampUp}s`, target: targetVus },
    { duration: `${steady}s`, target: targetVus },
    { duration: `${rampDown}s`, target: 0 },
  ];
}

export function loadFixtures(path = FIXTURES_PATH) {
  const shared = new SharedArray(`eventflow_fixtures_${path}`, () => {
    const raw = open(path);
    return [JSON.parse(raw)];
  });
  return shared[0];
}

/**
 * Generates a collision-free synthetic RFC1918 IPv4 address per (vu, iter) session.
 * With NestJS `trust proxy = 1`, Express reads `X-Forwarded-For` so each virtual
 * user session receives its own Redis Lua rate-limit bucket like a distinct client.
 */
export function makeClientIp(vu, iter, scenarioOffset = 0) {
  const safeOffset = ((scenarioOffset % 4) + 4) % 4;
  const safeVu = Math.max(1, Math.floor(vu));
  const safeIter = Math.max(0, Math.floor(iter));
  const slot = (safeVu - 1) * 1024 + (safeIter % 1024);

  const c = (slot % 254) + 1;
  const b = (Math.floor(slot / 254) % 254) + 1;
  const a = 1 + safeOffset * 63 + (Math.floor(slot / (254 * 254)) % 63);

  return `10.${a}.${b}.${c}`;
}

/**
 * Produces a unique Idempotency-Key matching backend `idempotencyKeySchema`
 * (`/^[A-Za-z0-9._:-]+$/`, 1..255 chars).
 */
export function makeIdempotencyKey(prefix, vu, iter, seq = 0) {
  return `${prefix}-${RUN_ID}-v${vu}-i${iter}-s${seq}-${randomHex(6)}`;
}

export function buildHeaders({
  clientIp,
  accessToken,
  idempotencyKey,
  json = false,
} = {}) {
  const headers = {
    Accept: 'application/json',
  };
  if (clientIp) {
    headers['X-Forwarded-For'] = clientIp;
  }
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }
  if (idempotencyKey) {
    headers['Idempotency-Key'] = idempotencyKey;
  }
  if (json) {
    headers['Content-Type'] = 'application/json';
  }
  return headers;
}

export function recordResponse(res) {
  if (!res || res.status === 0) {
    httpTransportErrors.add(1);
  } else if (res.status >= 500) {
    http5xxErrors.add(1);
  } else if (res.status === 429) {
    httpRateLimited429.add(1);
  }
  return res;
}

export function safeJson(res) {
  if (!res || !res.body) {
    return null;
  }
  try {
    return res.json();
  } catch {
    return null;
  }
}

export function think(minSec, maxSec = minSec) {
  if (THINK_TIME_SCALE <= 0) {
    return;
  }
  const span = Math.max(0, maxSec - minSec);
  const seconds = (minSec + Math.random() * span) * THINK_TIME_SCALE;
  if (seconds > 0) {
    sleep(seconds);
  }
}

export function shuffleCopy(items) {
  const copy = items.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

export function pickRandom(items) {
  if (!items || items.length === 0) {
    return null;
  }
  return items[Math.floor(Math.random() * items.length)];
}

export function buildQueryString(params) {
  const pairs = [];
  for (const key of Object.keys(params)) {
    const value = params[key];
    if (value !== undefined && value !== null && String(value) !== '') {
      pairs.push(
        `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`,
      );
    }
  }
  return pairs.length > 0 ? `?${pairs.join('&')}` : '';
}

export function checkHealth(baseUrl = BASE_URL) {
  const res = http.get(`${baseUrl}/health`, {
    tags: { name: 'GET /health' },
    timeout: '5s',
  });
  if (res.status !== 200) {
    throw new Error(
      `Health check failed at ${baseUrl}/health (status=${res.status}, body=${res.body})`,
    );
  }
  return safeJson(res);
}
