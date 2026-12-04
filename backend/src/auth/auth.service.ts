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

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService<Env, true>,
  ) {}

  async register(dto: RegisterDto) {
    const { name, email, password, role } = dto;

    const user = await this.prisma.user.findUnique({ where: { email } });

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
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          createdAt: true,
        },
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
        id: true,
        name: true,
        role: true,
        email: true,
        passwordHash: true,
      },
    });

    if (!user) throw new UnauthorizedException('Invalid email or password');

    const isValidPassword = await compare(password, user.passwordHash);

    if (!isValidPassword)
      throw new UnauthorizedException('Invalid email or password');

    const payload = {
      sub: user.id,
      email,
      role: user.role,
    };

    const token = await this.generateUserTokens(payload);
    return {
      ...token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
      },
    };
  }

  async logout(dto: RefreshDto): Promise<void> {
    const tokenHash = this.hashToken(dto.refreshToken);
    await this.prisma.refreshToken.deleteMany({ where: { tokenHash } });
  }

  async me(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        avatarUrl: true,
        city: true,
        notificationsEnabled: true,
        createdAt: true,
      },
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

    const tokens = await this.prisma.$transaction(async (tx) => {
      let token;
      try {
        token = await tx.refreshToken.delete({
          where: { tokenHash },
          include: {
            user: {
              select: { id: true, email: true, role: true },
            },
          },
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
        return null;
      }

      return this.generateUserTokens(
        {
          sub: token.user.id,
          email: token.user.email,
          role: token.user.role,
        },
        tx,
      );
    });

    if (!tokens) {
      throw new UnauthorizedException('Refresh token expired');
    }

    return tokens;
  }
}
