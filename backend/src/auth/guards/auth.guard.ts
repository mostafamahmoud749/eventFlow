import { JwtService } from '@nestjs/jwt';
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Role } from '../../generated/prisma/enums.js';
import type { AuthenticatedRequest } from '../types/auth-request.js';
import type { JwtPayload } from '../types/jwt-payload.js';

const VALID_ROLES = new Set<string>(Object.values(Role));

function isJwtPayload(value: unknown): value is JwtPayload {
  if (typeof value !== 'object' || value === null) return false;
  const payload = value as Record<string, unknown>;
  return (
    typeof payload.sub === 'string' &&
    payload.sub.length > 0 &&
    typeof payload.email === 'string' &&
    typeof payload.role === 'string' &&
    VALID_ROLES.has(payload.role)
  );
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly jwtService: JwtService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const match = /^Bearer\s+(\S+)$/i.exec(
      request.headers.authorization?.trim() ?? '',
    );
    const token = match?.[1];

    if (!token) {
      throw new UnauthorizedException(
        'Missing or invalid authorization header',
      );
    }

    try {
      const payload =
        await this.jwtService.verifyAsync<Record<string, unknown>>(token);
      if (!isJwtPayload(payload)) {
        throw new UnauthorizedException(
          'Missing or invalid authorization header',
        );
      }
      request.user = payload;

      return true;
    } catch {
      throw new UnauthorizedException(
        'Missing or invalid authorization header',
      );
    }
  }
}
