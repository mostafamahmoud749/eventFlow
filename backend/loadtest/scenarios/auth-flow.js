import http from 'k6/http';
import { check, group } from 'k6';
import exec from 'k6/execution';
import { Counter, Trend } from 'k6/metrics';
import {
  BASE_URL,
  REFRESH_REPLAY_EXPECTED_STATUSES,
  RUN_ID,
  SUMMARY_TREND_STATS,
  THINK_TIME_SCALE,
  buildHeaders,
  checkHealth,
  makeClientIp,
  makeStages,
  parseDurationSeconds,
  parsePositiveInt,
  recordResponse,
  safeJson,
  think,
} from '../lib/common.js';

const VUS = parsePositiveInt(__ENV.VUS, 10);
const DURATION_SECONDS = parseDurationSeconds(__ENV.DURATION, 30);
const TEST_PASSWORD = 'LoadTest#2026!';

const authCyclesCompleted = new Counter('auth_cycles_completed');
const refreshRotations = new Counter('auth_refresh_rotations');
const refreshReplayRejected401 = new Counter('auth_refresh_replay_rejected_401');
const refreshReplayLeaked = new Counter('auth_refresh_replay_leaked');

const authBcryptDuration = new Trend('auth_bcrypt_duration', true);
const authMeDuration = new Trend('auth_me_duration', true);
const authRefreshDuration = new Trend('auth_refresh_duration', true);

export const options = {
  scenarios: {
    auth_lifecycle: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: makeStages(VUS, DURATION_SECONDS),
      gracefulRampDown: '15s',
      gracefulStop: '15s',
    },
  },
  summaryTrendStats: SUMMARY_TREND_STATS,
  thresholds: {
    http_5xx_errors: ['count==0'],
    http_transport_errors: ['count==0'],
    http_rate_limited_429: ['count==0'],
    auth_refresh_replay_leaked: ['count==0'],
    http_req_failed: ['rate<0.01'],
    checks: ['rate>0.99'],
    auth_me_duration: ['p(95)<1500'],
    auth_refresh_duration: ['p(95)<2000'],
    auth_bcrypt_duration: ['p(95)<10000'],
  },
};

export function setup() {
  checkHealth(BASE_URL);

  console.log(
    `[auth-flow] target=${BASE_URL} vus=${VUS} duration=${DURATION_SECONDS}s thinkScale=${THINK_TIME_SCALE}`,
  );
}

export default function () {
  const vu = exec.vu.idInTest;
  const iter = exec.vu.iterationInScenario;
  // Unique synthetic IP per iteration so each new signup gets a realistic rate-limit bucket
  const clientIp = makeClientIp(vu, iter, 2);

  const email = `lt-auth-${RUN_ID}-v${vu}-i${iter}@example.com`;
  const name = `Auth LoadUser ${vu}-${iter}`;

  let userId = null;
  let accessToken = null;
  let initialRefreshToken = null;
  let rotatedRefreshToken = null;
  let loginRefreshToken = null;

  // 1. Register a brand-new user
  group('auth_register', () => {
    const res = recordResponse(
      http.post(
        `${BASE_URL}/auth/register`,
        JSON.stringify({
          email,
          name,
          password: TEST_PASSWORD,
          role: 'ATTENDEE',
        }),
        {
          headers: buildHeaders({ clientIp, json: true }),
          tags: { name: 'POST /auth/register' },
        },
      ),
    );
    authBcryptDuration.add(res.timings.duration);

    const body = safeJson(res);
    const ok = check(res, {
      'POST /auth/register status 201': (r) => r.status === 201,
      'POST /auth/register returns tokens and user': () =>
        body !== null &&
        typeof body.accessToken === 'string' &&
        typeof body.refreshToken === 'string' &&
        body.user !== null &&
        body.user !== undefined &&
        body.user.email === email,
    });

    if (ok && body) {
      userId = body.user.id;
      accessToken = body.accessToken;
      initialRefreshToken = body.refreshToken;
    }
  });

  if (!accessToken || !initialRefreshToken) {
    return;
  }

  think(0.2, 0.5);

  // 2. Verify authenticated profile via JWT
  group('auth_me', () => {
    const res = recordResponse(
      http.get(`${BASE_URL}/auth/me`, {
        headers: buildHeaders({ clientIp, accessToken }),
        tags: { name: 'GET /auth/me' },
      }),
    );
    authMeDuration.add(res.timings.duration);

    const body = safeJson(res);
    check(res, {
      'GET /auth/me status 200': (r) => r.status === 200,
      'GET /auth/me matches registered user': () =>
        body !== null && body.id === userId && body.email === email,
    });
  });

  think(0.2, 0.5);

  // 3. Atomic single-use refresh token rotation + replay rejection check
  group('auth_refresh_rotation', () => {
    const refreshRes = recordResponse(
      http.post(
        `${BASE_URL}/auth/refresh`,
        JSON.stringify({ refreshToken: initialRefreshToken }),
        {
          headers: buildHeaders({ clientIp, json: true }),
          tags: { name: 'POST /auth/refresh' },
        },
      ),
    );
    authRefreshDuration.add(refreshRes.timings.duration);

    const refreshBody = safeJson(refreshRes);
    const rotated = check(refreshRes, {
      'POST /auth/refresh status 200': (r) => r.status === 200,
      'POST /auth/refresh rotates refresh token': () =>
        refreshBody !== null &&
        typeof refreshBody.accessToken === 'string' &&
        typeof refreshBody.refreshToken === 'string' &&
        refreshBody.refreshToken !== initialRefreshToken,
    });

    if (rotated && refreshBody) {
      refreshRotations.add(1);
      rotatedRefreshToken = refreshBody.refreshToken;
      accessToken = refreshBody.accessToken;
    }

    // Replaying the consumed refresh token must fail with 401
    const replayRes = recordResponse(
      http.post(
        `${BASE_URL}/auth/refresh`,
        JSON.stringify({ refreshToken: initialRefreshToken }),
        {
          headers: buildHeaders({ clientIp, json: true }),
          responseCallback: REFRESH_REPLAY_EXPECTED_STATUSES,
          tags: { name: 'POST /auth/refresh (spent token replay)' },
        },
      ),
    );
    authRefreshDuration.add(replayRes.timings.duration);

    if (replayRes.status === 401) {
      refreshReplayRejected401.add(1);
    } else {
      refreshReplayLeaked.add(1);
    }

    check(replayRes, {
      'Spent refresh token replay rejected with 401': (r) => r.status === 401,
    });

    // Verify the rotated access token works
    if (rotated) {
      const meAfterRefresh = recordResponse(
        http.get(`${BASE_URL}/auth/me`, {
          headers: buildHeaders({ clientIp, accessToken }),
          tags: { name: 'GET /auth/me' },
        }),
      );
      authMeDuration.add(meAfterRefresh.timings.duration);
      check(meAfterRefresh, {
        'GET /auth/me with rotated token status 200': (r) => r.status === 200,
      });
    }
  });

  think(0.2, 0.5);

  // 4. Login with credentials
  group('auth_login', () => {
    const loginRes = recordResponse(
      http.post(
        `${BASE_URL}/auth/login`,
        JSON.stringify({ email, password: TEST_PASSWORD }),
        {
          headers: buildHeaders({ clientIp, json: true }),
          tags: { name: 'POST /auth/login' },
        },
      ),
    );
    authBcryptDuration.add(loginRes.timings.duration);

    const loginBody = safeJson(loginRes);
    const ok = check(loginRes, {
      'POST /auth/login status 200': (r) => r.status === 200,
      'POST /auth/login returns tokens and user': () =>
        loginBody !== null &&
        typeof loginBody.accessToken === 'string' &&
        typeof loginBody.refreshToken === 'string' &&
        loginBody.user !== null &&
        loginBody.user !== undefined &&
        loginBody.user.id === userId,
    });

    if (ok && loginBody) {
      loginRefreshToken = loginBody.refreshToken;
    }
  });

  think(0.2, 0.5);

  // 5. Logout (revoke active refresh tokens)
  group('auth_logout', () => {
    const tokensToRevoke = [loginRefreshToken, rotatedRefreshToken].filter(
      Boolean,
    );
    for (const token of tokensToRevoke) {
      const logoutRes = recordResponse(
        http.post(
          `${BASE_URL}/auth/logout`,
          JSON.stringify({ refreshToken: token }),
          {
            headers: buildHeaders({ clientIp, json: true }),
            tags: { name: 'POST /auth/logout' },
          },
        ),
      );
      check(logoutRes, {
        'POST /auth/logout returns 204': (r) => r.status === 204,
      });
    }
  });

  authCyclesCompleted.add(1);
  think(0.3, 0.8);
}
