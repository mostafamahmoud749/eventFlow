import { ConfigService } from '@nestjs/config';
import type { RegisterDto } from './dto/register.dto.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import {
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { hash } from 'bcrypt';
import { JwtService } from '@nestjs/jwt';
import { JwtPayload } from './types/jwt-payload.js';
import { createHash, randomUUID } from 'node:crypto';
import { Env } from '../config/env.schema.js';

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

    try {
      const createdUser = await this.prisma.user.create({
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

      return createdUser;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Email is already registered');
      }
      throw error;
    }
  }

  private async generateUserTokens(payload: JwtPayload) {
    const refreshToken = randomUUID();
    const accessToken = await this.jwtService.signAsync(payload);

    await this.storeRefreshToken(refreshToken, payload.sub);
    return { refreshToken, accessToken };
  }

  private async storeRefreshToken(token: string, userId: string) {
    const tokenHash = this.hashToken(token);
    const ttlSeconds = this.configService.get(
      'REFRESH_TOKEN_EXPIRES_IN_SECONDS',
      {
        infer: true,
      },
    );

    await this.prisma.refreshToken.create({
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

  async refreshTokens(refreshToken: string) {
    const tokenHash = this.hashToken(refreshToken);

    let token;
    try {
      token = await this.prisma.refreshToken.delete({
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
      throw new UnauthorizedException('Refresh token expired');
    }

    return this.generateUserTokens({
      sub: token.user.id,
      email: token.user.email,
      role: token.user.role,
    });
  }
}
