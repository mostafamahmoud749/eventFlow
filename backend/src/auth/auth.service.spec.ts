import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import { createHash } from 'node:crypto';
import { compare, hash } from 'bcrypt';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthService } from './auth.service.js';
import { createPrismaError } from '../../test/utils/prisma-errors.js';
import { createTransactionMock } from '../../test/utils/prisma-mock.js';

vi.mock('bcrypt', () => ({
  hash: vi.fn(),
  compare: vi.fn(),
}));

function sha256(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

function createPrismaMock() {
  const tx = {
    user: {
      findUnique: vi.fn(),
    },
    refreshToken: {
      delete: vi.fn(),
      create: vi.fn(),
    },
  };

  const prisma = {
    user: {
      findUnique: vi.fn(),
      create: vi.fn(),
    },
    refreshToken: {
      create: vi.fn(),
      deleteMany: vi.fn(),
    },
    $transaction: createTransactionMock(tx),
  };

  return { prisma, tx };
}

describe('AuthService', () => {
  let service: AuthService;
  let prisma: ReturnType<typeof createPrismaMock>['prisma'];
  let tx: ReturnType<typeof createPrismaMock>['tx'];
  let jwtService: { signAsync: ReturnType<typeof vi.fn> };
  let configService: { get: ReturnType<typeof vi.fn> };

  const sampleUser = {
    id: 'user-1',
    email: 'mostafa@example.com',
    name: 'Mostafa',
    role: 'ATTENDEE' as const,
    avatarUrl: null,
    city: null,
    notificationsEnabled: true,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
  };

  beforeEach(async () => {
    vi.resetAllMocks();

    const mocks = createPrismaMock();
    prisma = mocks.prisma;
    tx = mocks.tx;
    jwtService = { signAsync: vi.fn().mockResolvedValue('signed-jwt') };
    configService = { get: vi.fn().mockReturnValue(604800) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: PrismaService, useValue: prisma },
        { provide: JwtService, useValue: jwtService },
        { provide: ConfigService, useValue: configService },
      ],
    }).compile();

    service = module.get(AuthService);
  });

  describe('register', () => {
    const registerDto = {
      name: 'Mostafa',
      email: 'mostafa@example.com',
      password: 'Password123!',
      role: 'ATTENDEE' as const,
    };

    it('creates a user, hashes password, stores hashed refresh token, and returns tokens', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      vi.mocked(hash).mockResolvedValue('hashed-pw' as never);
      prisma.user.create.mockResolvedValue(sampleUser);
      prisma.refreshToken.create.mockResolvedValue({});

      const result = await service.register(registerDto);

      expect(result.accessToken).toBe('signed-jwt');
      expect(result.refreshToken).toBeTruthy();
      expect(result.user).toEqual(sampleUser);
      expect(hash).toHaveBeenCalledWith('Password123!', 12);
      expect(jwtService.signAsync).toHaveBeenCalledWith({
        sub: sampleUser.id,
        email: sampleUser.email,
        role: sampleUser.role,
      });
      expect(prisma.refreshToken.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: sampleUser.id,
          tokenHash: sha256(result.refreshToken),
        }),
      });
    });

    it('throws ConflictException if email already exists', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'existing-user' });

      await expect(service.register(registerDto)).rejects.toThrow(
        ConflictException,
      );
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('throws ConflictException when user.create hits P2002 race', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      vi.mocked(hash).mockResolvedValue('hashed-pw' as never);
      prisma.user.create.mockRejectedValue(createPrismaError('P2002'));

      await expect(service.register(registerDto)).rejects.toThrow(
        ConflictException,
      );
    });
  });

  describe('login', () => {
    const loginDto = {
      email: 'mostafa@example.com',
      password: 'Password123!',
    };

    it('returns tokens and safe user without passwordHash on valid credentials', async () => {
      prisma.user.findUnique.mockResolvedValue({
        ...sampleUser,
        passwordHash: 'stored-hash',
      });
      vi.mocked(compare).mockResolvedValue(true as never);
      prisma.refreshToken.create.mockResolvedValue({});

      const result = await service.login(loginDto);

      expect(result.accessToken).toBe('signed-jwt');
      expect(result.user).toEqual(sampleUser);
      expect('passwordHash' in result.user).toBe(false);
    });

    it('throws UnauthorizedException when password does not match', async () => {
      prisma.user.findUnique.mockResolvedValue({
        ...sampleUser,
        passwordHash: 'stored-hash',
      });
      vi.mocked(compare).mockResolvedValue(false as never);

      await expect(service.login(loginDto)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('still runs bcrypt compare and throws UnauthorizedException when user is not found', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      vi.mocked(compare).mockResolvedValue(false as never);

      await expect(service.login(loginDto)).rejects.toThrow(
        UnauthorizedException,
      );
      expect(compare).toHaveBeenCalledTimes(1);
    });
  });

  describe('logout', () => {
    it('deletes the refresh token by its SHA-256 hash', async () => {
      prisma.refreshToken.deleteMany.mockResolvedValue({ count: 1 });

      await service.logout({ refreshToken: 'raw-refresh-token' });

      expect(prisma.refreshToken.deleteMany).toHaveBeenCalledWith({
        where: { tokenHash: sha256('raw-refresh-token') },
      });
    });
  });

  describe('me', () => {
    it('returns the user profile when found', async () => {
      prisma.user.findUnique.mockResolvedValue(sampleUser);

      await expect(service.me('user-1')).resolves.toEqual(sampleUser);
    });

    it('throws UnauthorizedException when user does not exist', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(service.me('missing-user')).rejects.toThrow(
        UnauthorizedException,
      );
    });
  });

  describe('refreshTokens', () => {
    it('deletes the old token atomically and stores a rotated token pair in one transaction', async () => {
      tx.refreshToken.delete.mockResolvedValue({
        userId: sampleUser.id,
        expiresAt: new Date(Date.now() + 60_000),
      });
      tx.user.findUnique.mockResolvedValue({
        id: sampleUser.id,
        email: sampleUser.email,
        role: sampleUser.role,
      });
      tx.refreshToken.create.mockResolvedValue({});

      const result = await service.refreshTokens({
        refreshToken: 'old-refresh-token',
      });

      expect(tx.refreshToken.delete).toHaveBeenCalledWith({
        where: { tokenHash: sha256('old-refresh-token') },
        select: { userId: true, expiresAt: true },
      });
      expect(tx.user.findUnique).toHaveBeenCalledWith({
        where: { id: sampleUser.id },
        select: { id: true, email: true, role: true },
      });
      expect(result.accessToken).toBe('signed-jwt');
      expect(tx.refreshToken.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: sampleUser.id,
          tokenHash: sha256(result.refreshToken),
        }),
      });
    });

    it('throws UnauthorizedException when refresh token does not exist (P2025)', async () => {
      tx.refreshToken.delete.mockRejectedValue(createPrismaError('P2025'));

      await expect(
        service.refreshTokens({ refreshToken: 'unknown-token' }),
      ).rejects.toThrow(new UnauthorizedException('Invalid refresh token'));
      expect(tx.user.findUnique).not.toHaveBeenCalled();
    });

    it('throws UnauthorizedException without issuing new tokens when refresh token is expired', async () => {
      tx.refreshToken.delete.mockResolvedValue({
        userId: sampleUser.id,
        expiresAt: new Date(Date.now() - 1_000),
      });

      await expect(
        service.refreshTokens({ refreshToken: 'expired-token' }),
      ).rejects.toThrow(new UnauthorizedException('Refresh token expired'));
      expect(tx.user.findUnique).not.toHaveBeenCalled();
      expect(tx.refreshToken.create).not.toHaveBeenCalled();
    });

    it('throws UnauthorizedException without issuing new tokens when the token owner no longer exists', async () => {
      tx.refreshToken.delete.mockResolvedValue({
        userId: 'deleted-user',
        expiresAt: new Date(Date.now() + 60_000),
      });
      tx.user.findUnique.mockResolvedValue(null);

      await expect(
        service.refreshTokens({ refreshToken: 'orphan-token' }),
      ).rejects.toThrow(new UnauthorizedException('User not found'));
      expect(tx.refreshToken.create).not.toHaveBeenCalled();
    });
  });
});
