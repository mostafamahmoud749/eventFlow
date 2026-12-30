import { ConfigService } from '@nestjs/config';
import type { RegisterDto } from './dto/register.dto.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import {
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { compare, hash } from 'bcrypt';
import { JwtService } from '@nestjs/jwt';
import { JwtPayload } from './types/jwt-payload.js';
import { createHash, randomUUID } from 'node:crypto';
import { Env } from '../config/env.schema.js';
import type { LoginDto } from './dto/login.dto.js';
import type { RefreshDto } from './dto/refresh.dto.js';

const DUMMY_PASSWORD_HASH =
  '$2b$12$ZwYiI7OM5oDUa2wG35bMVe/BlXdupZYH31rtFdT5xqYAJEK2oLA7C';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService<Env, true>,
  ) {}

  private readonly authUserSelect = {
    id: true,
    email: true,
    name: true,
    role: true,
    avatarUrl: true,
    city: true,
    notificationsEnabled: true,
    createdAt: true,
  } satisfies Prisma.UserSelect;

  async register(dto: RegisterDto) {
    const { name, email, password, role } = dto;

    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });

    if (user) throw new ConflictException('Email is already registered');

    const hashedPassword = await hash(password, 12);
    let createdUser;
    try {
      createdUser = await this.prisma.user.create({
        data: {
          name,
          email,
          passwordHash: hashedPassword,
          role,
        },
        select: this.authUserSelect,
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Email is already registered');
      }
      throw error;
    }

    const payload = {
      sub: createdUser.id,
      email,
      role: createdUser.role,
    };
    const token = await this.generateUserTokens(payload);

    return {
      ...token,
      user: createdUser,
    };
  }

  async login(dto: LoginDto) {
    const { email, password } = dto;
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: {
        ...this.authUserSelect,
        passwordHash: true,
      },
    });

    const isValidPassword = await compare(
      password,
      user?.passwordHash ?? DUMMY_PASSWORD_HASH,
    );

    if (!user || !isValidPassword) {
      throw new UnauthorizedException('Invalid email or password');
    }

    const payload = {
      sub: user.id,
      email,
      role: user.role,
    };

    const token = await this.generateUserTokens(payload);
    const { passwordHash: _passwordHash, ...safeUser } = user;

    return {
      ...token,
      user: safeUser,
    };
  }

  async logout(dto: RefreshDto): Promise<void> {
    const tokenHash = this.hashToken(dto.refreshToken);
    await this.prisma.refreshToken.deleteMany({ where: { tokenHash } });
  }

  async me(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: this.authUserSelect,
    });

    if (!user) throw new UnauthorizedException('User not found');
    return user;
  }

  private async generateUserTokens(
    payload: JwtPayload,
    tx: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    const refreshToken = randomUUID();
    const accessToken = await this.jwtService.signAsync(payload);

    await this.storeRefreshToken(refreshToken, payload.sub, tx);
    return { refreshToken, accessToken };
  }

  private async storeRefreshToken(
    token: string,
    userId: string,
    tx: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    const tokenHash = this.hashToken(token);
    const ttlSeconds = this.configService.get(
      'REFRESH_TOKEN_EXPIRES_IN_SECONDS',
      {
        infer: true,
      },
    );

    await tx.refreshToken.create({
      data: {
        tokenHash,
        userId,
        expiresAt: new Date(Date.now() + ttlSeconds * 1000),
      },
    });
  }

  private hashToken(token: string) {
    return createHash('sha256').update(token).digest('hex');
  }

  async refreshTokens(refreshToken: RefreshDto) {
    const tokenHash = this.hashToken(refreshToken.refreshToken);

    const outcome = await this.prisma.$transaction(async (tx) => {
      let token: { userId: string; expiresAt: Date };
      try {
        token = await tx.refreshToken.delete({
          where: { tokenHash },
          select: { userId: true, expiresAt: true },
        });
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2025'
        ) {
          throw new UnauthorizedException('Invalid refresh token');
        }
        throw error;
      }

      if (token.expiresAt <= new Date()) {
        return { status: 'expired' as const };
      }

      const user = await tx.user.findUnique({
        where: { id: token.userId },
        select: { id: true, email: true, role: true },
      });

      if (!user) {
        return { status: 'missing_user' as const };
      }

      const tokens = await this.generateUserTokens(
        {
          sub: user.id,
          email: user.email,
          role: user.role,
        },
        tx,
      );

      return { status: 'ok' as const, tokens };
    });

    if (outcome.status === 'expired') {
      throw new UnauthorizedException('Refresh token expired');
    }

    if (outcome.status === 'missing_user') {
      throw new UnauthorizedException('User not found');
    }

    return outcome.tokens;
  }
}
