import { createHash, randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test, type TestingModule } from '@nestjs/testing';
import { hash } from 'bcrypt';
import { Redis } from 'ioredis';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { RedisThrottlerStorage } from '../src/common/throttler/redis-throttler.storage.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

interface AuthUserBody {
  id: string;
  email: string;
  name: string;
  role: 'ATTENDEE' | 'ORGANIZER' | 'ADMIN';
  avatarUrl: string | null;
  city: string | null;
  notificationsEnabled: boolean;
  createdAt: string;
}

interface AuthResponseBody {
  accessToken: string;
  refreshToken: string;
  user: AuthUserBody;
}

interface RefreshResponseBody {
  accessToken: string;
  refreshToken: string;
}

interface ErrorResponseBody {
  statusCode: number;
  message: string;
  error?: string;
  errors?: { path: string; message: string }[];
}

interface CategoryBody {
  id: string;
  name: string;
  slug: string;
}

interface VenueBody {
  id: string;
  name: string;
  city: string;
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

describe('Auth & RBAC (e2e)', () => {
  const runId = randomUUID().slice(0, 8);
  const validPassword = 'EventFlow!2026';

  let app: NestExpressApplication;
  let server: App;
  let prisma: PrismaService;
  let redis: Redis;
  let throttlerSpy: { mockRestore(): void } | undefined;

  const touchedThrottleKeys = new Set<string>();
  const createdCategoryIds: string[] = [];
  const createdVenueIds: string[] = [];
  let ipCounter = 10;

  function nextClientIp(): string {
    ipCounter += 1;
    return `198.51.101.${ipCounter}`;
  }

  function testEmail(label: string): string {
    return `e2e-auth-${runId}-${label}@example.com`;
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>();
    app.set('trust proxy', 1);
    await app.init();

    server = app.getHttpServer() as App;
    prisma = app.get(PrismaService);

    redis = new Redis({
      host: process.env.REDIS_HOST ?? 'localhost',
      port: Number(process.env.REDIS_PORT ?? 6379),
    });

    const throttlerStorage = app.get(RedisThrottlerStorage);
    const originalIncrement = throttlerStorage.increment.bind(throttlerStorage);
    throttlerSpy = vi
      .spyOn(throttlerStorage, 'increment')
      .mockImplementation((key, ttl, limit, blockDuration, throttlerName) => {
        const hitKey = `eventflow:throttle:${throttlerName}:${key}`;
        touchedThrottleKeys.add(hitKey);
        touchedThrottleKeys.add(`${hitKey}:blocked`);
        return originalIncrement(key, ttl, limit, blockDuration, throttlerName);
      });
  }, 30_000);

  afterAll(async () => {
    throttlerSpy?.mockRestore();

    if (prisma) {
      if (createdVenueIds.length > 0) {
        await prisma.venue.deleteMany({
          where: { id: { in: createdVenueIds } },
        });
      }
      if (createdCategoryIds.length > 0) {
        await prisma.category.deleteMany({
          where: { id: { in: createdCategoryIds } },
        });
      }

      const testUsers = await prisma.user.findMany({
        where: { email: { startsWith: `e2e-auth-${runId}-` } },
        select: { id: true },
      });
      const userIds = testUsers.map((u) => u.id);

      if (userIds.length > 0) {
        await prisma.refreshToken.deleteMany({
          where: { userId: { in: userIds } },
        });
        await prisma.idempotencyRecord.deleteMany({
          where: { userId: { in: userIds } },
        });
        await prisma.user.deleteMany({
          where: { id: { in: userIds } },
        });
      }
    }

    if (redis) {
      if (touchedThrottleKeys.size > 0) {
        await redis.del(...touchedThrottleKeys);
      }
      await redis.quit();
    }

    if (app) {
      await app.close();
    }
  }, 30_000);

  describe('POST /auth/register', () => {
    it('registers ATTENDEE and ORGANIZER accounts without exposing passwordHash', async () => {
      const ip = nextClientIp();
      const attendeeEmail = testEmail('reg-attendee');
      const organizerEmail = testEmail('reg-organizer');

      const attendeeRes = await request(server)
        .post('/auth/register')
        .set('X-Forwarded-For', ip)
        .send({
          email: `  ${attendeeEmail.toUpperCase()}  `,
          name: '  Attendee One  ',
          password: validPassword,
          role: 'ATTENDEE',
        })
        .expect(201);

      const attendeeBody = attendeeRes.body as AuthResponseBody;
      expect(typeof attendeeBody.accessToken).toBe('string');
      expect(attendeeBody.accessToken.length).toBeGreaterThan(20);
      expect(typeof attendeeBody.refreshToken).toBe('string');
      expect(attendeeBody.refreshToken.length).toBeGreaterThan(20);
      expect(attendeeBody.user).toEqual({
        id: expect.any(String) as string,
        email: attendeeEmail,
        name: 'Attendee One',
        role: 'ATTENDEE',
        avatarUrl: null,
        city: null,
        notificationsEnabled: true,
        createdAt: expect.any(String) as string,
      });
      expect(attendeeBody.user).not.toHaveProperty('passwordHash');

      // Refresh token is stored hashed with SHA-256, never raw
      const storedToken = await prisma.refreshToken.findUnique({
        where: { tokenHash: sha256Hex(attendeeBody.refreshToken) },
      });
      expect(storedToken).not.toBeNull();
      expect(storedToken?.userId).toBe(attendeeBody.user.id);
      const rawTokenRow = await prisma.refreshToken.findUnique({
        where: { tokenHash: attendeeBody.refreshToken },
      });
      expect(rawTokenRow).toBeNull();

      const organizerRes = await request(server)
        .post('/auth/register')
        .set('X-Forwarded-For', ip)
        .send({
          email: organizerEmail,
          name: 'Organizer One',
          password: validPassword,
          role: 'ORGANIZER',
        })
        .expect(201);

      const organizerBody = organizerRes.body as AuthResponseBody;
      expect(organizerBody.user.email).toBe(organizerEmail);
      expect(organizerBody.user.role).toBe('ORGANIZER');
      expect(organizerBody.user).not.toHaveProperty('passwordHash');

      // Omitting role defaults to ATTENDEE
      const defaultRoleEmail = testEmail('reg-default-role');
      const defaultRoleRes = await request(server)
        .post('/auth/register')
        .set('X-Forwarded-For', ip)
        .send({
          email: defaultRoleEmail,
          name: 'Default Role User',
          password: validPassword,
        })
        .expect(201);
      expect((defaultRoleRes.body as AuthResponseBody).user.role).toBe(
        'ATTENDEE',
      );
    });

    it('rejects duplicate email with 409', async () => {
      const ip = nextClientIp();
      const email = testEmail('dup-email');

      await request(server)
        .post('/auth/register')
        .set('X-Forwarded-For', ip)
        .send({
          email,
          name: 'First User',
          password: validPassword,
        })
        .expect(201);

      const dupRes = await request(server)
        .post('/auth/register')
        .set('X-Forwarded-For', ip)
        .send({
          email: email.toUpperCase(),
          name: 'Duplicate User',
          password: validPassword,
        })
        .expect(409);

      expect((dupRes.body as ErrorResponseBody).message).toBe(
        'Email is already registered',
      );
    });

    it('rejects invalid request bodies with 400', async () => {
      const ip = nextClientIp();

      const weakPasswordRes = await request(server)
        .post('/auth/register')
        .set('X-Forwarded-For', ip)
        .send({
          email: testEmail('invalid-pw'),
          name: 'Valid Name',
          password: 'password123',
        })
        .expect(400);

      const weakBody = weakPasswordRes.body as ErrorResponseBody;
      expect(weakBody.message).toBe('Validation failed');
      expect(weakBody.errors?.some((e) => e.path === 'password')).toBe(true);

      const badEmailRes = await request(server)
        .post('/auth/register')
        .set('X-Forwarded-For', ip)
        .send({
          email: 'not-an-email',
          name: 'A',
          password: validPassword,
        })
        .expect(400);

      const badEmailBody = badEmailRes.body as ErrorResponseBody;
      expect(badEmailBody.message).toBe('Validation failed');
      expect(badEmailBody.errors?.some((e) => e.path === 'email')).toBe(true);
      expect(badEmailBody.errors?.some((e) => e.path === 'name')).toBe(true);
    });

    it('rejects disallowed ADMIN role registration with 400', async () => {
      const ip = nextClientIp();
      const adminAttemptEmail = testEmail('blocked-admin');

      const res = await request(server)
        .post('/auth/register')
        .set('X-Forwarded-For', ip)
        .send({
          email: adminAttemptEmail,
          name: 'Attempted Admin',
          password: validPassword,
          role: 'ADMIN',
        })
        .expect(400);

      const body = res.body as ErrorResponseBody;
      expect(body.message).toBe('Validation failed');
      expect(body.errors?.some((e) => e.path === 'role')).toBe(true);

      const created = await prisma.user.findUnique({
        where: { email: adminAttemptEmail },
      });
      expect(created).toBeNull();
    });
  });

  describe('POST /auth/login', () => {
    it('authenticates valid credentials with 200 and rejects wrong password or nonexistent email with 401', async () => {
      const ip = nextClientIp();
      const email = testEmail('login-user');

      await request(server)
        .post('/auth/register')
        .set('X-Forwarded-For', ip)
        .send({
          email,
          name: 'Login User',
          password: validPassword,
        })
        .expect(201);

      const loginRes = await request(server)
        .post('/auth/login')
        .set('X-Forwarded-For', ip)
        .send({
          email: email.toUpperCase(),
          password: validPassword,
        })
        .expect(200);

      const loginBody = loginRes.body as AuthResponseBody;
      expect(typeof loginBody.accessToken).toBe('string');
      expect(typeof loginBody.refreshToken).toBe('string');
      expect(loginBody.user.email).toBe(email);
      expect(loginBody.user.name).toBe('Login User');
      expect(loginBody.user).not.toHaveProperty('passwordHash');

      const wrongPwRes = await request(server)
        .post('/auth/login')
        .set('X-Forwarded-For', ip)
        .send({
          email,
          password: 'WrongPassword!1',
        })
        .expect(401);
      expect((wrongPwRes.body as ErrorResponseBody).message).toBe(
        'Invalid email or password',
      );

      const unknownRes = await request(server)
        .post('/auth/login')
        .set('X-Forwarded-For', ip)
        .send({
          email: testEmail('does-not-exist'),
          password: validPassword,
        })
        .expect(401);
      expect((unknownRes.body as ErrorResponseBody).message).toBe(
        'Invalid email or password',
      );
    });
  });

  describe('GET /auth/me', () => {
    it('returns authenticated user profile for valid JWT and rejects missing or tampered tokens with 401', async () => {
      const ip = nextClientIp();
      const email = testEmail('me-user');

      const regRes = await request(server)
        .post('/auth/register')
        .set('X-Forwarded-For', ip)
        .send({
          email,
          name: 'Profile User',
          password: validPassword,
        })
        .expect(201);
      const { accessToken, user } = regRes.body as AuthResponseBody;

      const meRes = await request(server)
        .get('/auth/me')
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      const profile = meRes.body as AuthUserBody;
      expect(profile).toEqual(user);
      expect(profile).not.toHaveProperty('passwordHash');

      // Missing Authorization header
      await request(server)
        .get('/auth/me')
        .set('X-Forwarded-For', ip)
        .expect(401);

      // Non-Bearer scheme
      await request(server)
        .get('/auth/me')
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Token ${accessToken}`)
        .expect(401);

      // Tampered JWT signature
      const parts = accessToken.split('.');
      expect(parts).toHaveLength(3);
      const sig = parts[2]!;
      const tamperedSig = (sig[0] === 'a' ? 'b' : 'a') + sig.slice(1);
      const tamperedToken = `${parts[0]}.${parts[1]}.${tamperedSig}`;

      await request(server)
        .get('/auth/me')
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${tamperedToken}`)
        .expect(401);
    });
  });

  describe('POST /auth/refresh', () => {
    it('rotates refresh token atomically and rejects replay of rotated or expired tokens with 401', async () => {
      const ip = nextClientIp();
      const email = testEmail('refresh-rotate');

      const regRes = await request(server)
        .post('/auth/register')
        .set('X-Forwarded-For', ip)
        .send({
          email,
          name: 'Refresh User',
          password: validPassword,
        })
        .expect(201);
      const initial = regRes.body as AuthResponseBody;

      const refreshRes = await request(server)
        .post('/auth/refresh')
        .set('X-Forwarded-For', ip)
        .send({ refreshToken: initial.refreshToken })
        .expect(200);

      const rotated = refreshRes.body as RefreshResponseBody;
      expect(typeof rotated.accessToken).toBe('string');
      expect(typeof rotated.refreshToken).toBe('string');
      expect(rotated.refreshToken).not.toBe(initial.refreshToken);

      // Old token hash was deleted; new token hash exists
      const oldHashRow = await prisma.refreshToken.findUnique({
        where: { tokenHash: sha256Hex(initial.refreshToken) },
      });
      const newHashRow = await prisma.refreshToken.findUnique({
        where: { tokenHash: sha256Hex(rotated.refreshToken) },
      });
      expect(oldHashRow).toBeNull();
      expect(newHashRow).not.toBeNull();

      // Rotated access token authenticates cleanly
      const meRes = await request(server)
        .get('/auth/me')
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${rotated.accessToken}`)
        .expect(200);
      expect((meRes.body as AuthUserBody).id).toBe(initial.user.id);

      // Replaying the already-rotated refresh token fails with 401
      const replayRes = await request(server)
        .post('/auth/refresh')
        .set('X-Forwarded-For', ip)
        .send({ refreshToken: initial.refreshToken })
        .expect(401);
      expect((replayRes.body as ErrorResponseBody).message).toBe(
        'Invalid refresh token',
      );

      // Backdating the active refresh token past expiry rejects with 401 and deletes it
      await prisma.refreshToken.update({
        where: { tokenHash: sha256Hex(rotated.refreshToken) },
        data: { expiresAt: new Date(Date.now() - 5_000) },
      });

      const expiredRes = await request(server)
        .post('/auth/refresh')
        .set('X-Forwarded-For', ip)
        .send({ refreshToken: rotated.refreshToken })
        .expect(401);
      expect((expiredRes.body as ErrorResponseBody).message).toBe(
        'Refresh token expired',
      );

      const cleanedRow = await prisma.refreshToken.findUnique({
        where: { tokenHash: sha256Hex(rotated.refreshToken) },
      });
      expect(cleanedRow).toBeNull();

      // Unknown refresh token -> 401; empty refresh token -> 400
      await request(server)
        .post('/auth/refresh')
        .set('X-Forwarded-For', ip)
        .send({ refreshToken: randomUUID() })
        .expect(401);
      await request(server)
        .post('/auth/refresh')
        .set('X-Forwarded-For', ip)
        .send({ refreshToken: '   ' })
        .expect(400);
    });

    it('allows strictly 1 success and 3 rejections across 4 concurrent refresh calls with the same token', async () => {
      const regIp = nextClientIp();
      const email = testEmail('refresh-race');

      const regRes = await request(server)
        .post('/auth/register')
        .set('X-Forwarded-For', regIp)
        .send({
          email,
          name: 'Race Refresh User',
          password: validPassword,
        })
        .expect(201);
      const { refreshToken, user } = regRes.body as AuthResponseBody;

      const responses = await Promise.all(
        Array.from({ length: 4 }, () =>
          request(server)
            .post('/auth/refresh')
            .set('X-Forwarded-For', nextClientIp())
            .send({ refreshToken }),
        ),
      );

      const statuses = responses.map((res) => res.status);
      expect(statuses.every((s) => s === 200 || s === 401)).toBe(true);

      const successes = responses.filter((res) => res.status === 200);
      const rejections = responses.filter((res) => res.status === 401);

      expect(successes).toHaveLength(1);
      expect(rejections).toHaveLength(3);

      const winner = successes[0]!.body as RefreshResponseBody;
      expect(winner.refreshToken).not.toBe(refreshToken);

      // Exactly 1 refresh token row remains for this user in Postgres
      const remainingTokens = await prisma.refreshToken.findMany({
        where: { userId: user.id },
        select: { tokenHash: true },
      });
      expect(remainingTokens).toHaveLength(1);
      expect(remainingTokens[0]!.tokenHash).toBe(
        sha256Hex(winner.refreshToken),
      );

      // Winning access token works on GET /auth/me
      const meRes = await request(server)
        .get('/auth/me')
        .set('X-Forwarded-For', nextClientIp())
        .set('Authorization', `Bearer ${winner.accessToken}`)
        .expect(200);
      expect((meRes.body as AuthUserBody).id).toBe(user.id);
    });
  });

  describe('POST /auth/logout', () => {
    it('returns 204 and revokes refresh token so subsequent refresh fails with 401', async () => {
      const ip = nextClientIp();
      const email = testEmail('logout-user');

      const regRes = await request(server)
        .post('/auth/register')
        .set('X-Forwarded-For', ip)
        .send({
          email,
          name: 'Logout User',
          password: validPassword,
        })
        .expect(201);
      const { refreshToken } = regRes.body as AuthResponseBody;

      await request(server)
        .post('/auth/logout')
        .set('X-Forwarded-For', ip)
        .send({ refreshToken })
        .expect(204);

      const stored = await prisma.refreshToken.findUnique({
        where: { tokenHash: sha256Hex(refreshToken) },
      });
      expect(stored).toBeNull();

      await request(server)
        .post('/auth/refresh')
        .set('X-Forwarded-For', ip)
        .send({ refreshToken })
        .expect(401);

      // Logout with an already-revoked token remains idempotent (204)
      await request(server)
        .post('/auth/logout')
        .set('X-Forwarded-For', ip)
        .send({ refreshToken })
        .expect(204);
    });
  });

  describe('RBAC Guards (ATTENDEE vs ORGANIZER vs ADMIN)', () => {
    it('enforces role-based access across organizer and admin endpoints', async () => {
      const attendeeIp = nextClientIp();
      const organizerIp = nextClientIp();
      const adminIp = nextClientIp();

      const attendeeReg = await request(server)
        .post('/auth/register')
        .set('X-Forwarded-For', attendeeIp)
        .send({
          email: testEmail('rbac-attendee'),
          name: 'RBAC Attendee',
          password: validPassword,
          role: 'ATTENDEE',
        })
        .expect(201);
      const attendeeToken = (attendeeReg.body as AuthResponseBody).accessToken;

      const organizerReg = await request(server)
        .post('/auth/register')
        .set('X-Forwarded-For', organizerIp)
        .send({
          email: testEmail('rbac-organizer'),
          name: 'RBAC Organizer',
          password: validPassword,
          role: 'ORGANIZER',
        })
        .expect(201);
      const organizerToken = (organizerReg.body as AuthResponseBody)
        .accessToken;

      // Seed ADMIN user directly in Postgres (cannot self-register as ADMIN) and log in
      const adminEmail = testEmail('rbac-admin');
      const adminPasswordHash = await hash(validPassword, 10);
      await prisma.user.create({
        data: {
          email: adminEmail,
          name: 'RBAC Admin',
          passwordHash: adminPasswordHash,
          role: 'ADMIN',
        },
      });

      const adminLogin = await request(server)
        .post('/auth/login')
        .set('X-Forwarded-For', adminIp)
        .send({ email: adminEmail, password: validPassword })
        .expect(200);
      const adminToken = (adminLogin.body as AuthResponseBody).accessToken;

      const sampleEventPayload = {
        title: `RBAC Probe Event ${runId}`,
        startsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        rows: 3,
        columns: 2,
        price: 100,
        vipPrice: 200,
      };
      const sampleCategoryPayload = { name: `RBAC Cat ${runId}` };
      const sampleVenuePayload = {
        name: `RBAC Venue ${runId}`,
        city: `RBAC-City-${runId}`,
      };

      // Unauthenticated requests are rejected with 401
      await request(server)
        .get('/events/manage')
        .set('X-Forwarded-For', nextClientIp())
        .expect(401);
      await request(server)
        .post('/events')
        .set('X-Forwarded-For', nextClientIp())
        .send(sampleEventPayload)
        .expect(401);
      await request(server)
        .post('/categories')
        .set('X-Forwarded-For', nextClientIp())
        .send(sampleCategoryPayload)
        .expect(401);

      // ATTENDEE is blocked (403) on organizer and admin routes
      await request(server)
        .post('/events')
        .set('X-Forwarded-For', attendeeIp)
        .set('Authorization', `Bearer ${attendeeToken}`)
        .send(sampleEventPayload)
        .expect(403);

      await request(server)
        .get('/events/manage')
        .set('X-Forwarded-For', attendeeIp)
        .set('Authorization', `Bearer ${attendeeToken}`)
        .expect(403);

      await request(server)
        .post('/categories')
        .set('X-Forwarded-For', attendeeIp)
        .set('Authorization', `Bearer ${attendeeToken}`)
        .send(sampleCategoryPayload)
        .expect(403);

      await request(server)
        .post('/venues')
        .set('X-Forwarded-For', attendeeIp)
        .set('Authorization', `Bearer ${attendeeToken}`)
        .send(sampleVenuePayload)
        .expect(403);

      // ORGANIZER is allowed on /events/manage (200) but blocked (403) on ADMIN-only routes
      const orgManageRes = await request(server)
        .get('/events/manage')
        .set('X-Forwarded-For', organizerIp)
        .set('Authorization', `Bearer ${organizerToken}`)
        .expect(200);
      expect(Array.isArray(orgManageRes.body)).toBe(true);

      await request(server)
        .post('/categories')
        .set('X-Forwarded-For', organizerIp)
        .set('Authorization', `Bearer ${organizerToken}`)
        .send(sampleCategoryPayload)
        .expect(403);

      await request(server)
        .post('/venues')
        .set('X-Forwarded-For', organizerIp)
        .set('Authorization', `Bearer ${organizerToken}`)
        .send(sampleVenuePayload)
        .expect(403);

      // ADMIN is allowed on ADMIN-only routes and organizer management routes
      const catRes = await request(server)
        .post('/categories')
        .set('X-Forwarded-For', adminIp)
        .set('Authorization', `Bearer ${adminToken}`)
        .send(sampleCategoryPayload)
        .expect(201);
      const createdCategory = catRes.body as CategoryBody;
      createdCategoryIds.push(createdCategory.id);
      expect(createdCategory.name).toBe(sampleCategoryPayload.name);

      const venueRes = await request(server)
        .post('/venues')
        .set('X-Forwarded-For', adminIp)
        .set('Authorization', `Bearer ${adminToken}`)
        .send(sampleVenuePayload)
        .expect(201);
      const createdVenue = venueRes.body as VenueBody;
      createdVenueIds.push(createdVenue.id);
      expect(createdVenue.name).toBe(sampleVenuePayload.name);

      await request(server)
        .get('/events/manage')
        .set('X-Forwarded-For', adminIp)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      // ORGANIZER is also blocked (403) on ADMIN update/delete endpoints
      await request(server)
        .patch(`/venues/${createdVenue.id}`)
        .set('X-Forwarded-For', organizerIp)
        .set('Authorization', `Bearer ${organizerToken}`)
        .send({ name: 'Forbidden Venue Edit' })
        .expect(403);

      await request(server)
        .delete(`/venues/${createdVenue.id}`)
        .set('X-Forwarded-For', organizerIp)
        .set('Authorization', `Bearer ${organizerToken}`)
        .expect(403);

      await request(server)
        .delete(`/categories/${createdCategory.id}`)
        .set('X-Forwarded-For', organizerIp)
        .set('Authorization', `Bearer ${organizerToken}`)
        .expect(403);
    });
  });
});
