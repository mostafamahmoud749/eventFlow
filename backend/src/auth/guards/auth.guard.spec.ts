import { UnauthorizedException } from '@nestjs/common';
import type { JwtService } from '@nestjs/jwt';
import { AuthGuard } from './auth.guard.js';
import { createMockExecutionContext } from '../../../test/utils/execution-context.js';

describe('AuthGuard', () => {
  let guard: AuthGuard;
  let jwtService: { verifyAsync: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    jwtService = {
      verifyAsync: vi.fn(),
    };
    guard = new AuthGuard(jwtService as unknown as JwtService);
  });

  it('throws UnauthorizedException when Authorization header is missing', async () => {
    const { context } = createMockExecutionContext();

    await expect(guard.canActivate(context)).rejects.toThrow(
      UnauthorizedException,
    );
    expect(jwtService.verifyAsync).not.toHaveBeenCalled();
  });

  it('throws UnauthorizedException when Authorization header is malformed', async () => {
    const { context } = createMockExecutionContext({
      headers: { authorization: 'Basic some-token' },
    });

    await expect(guard.canActivate(context)).rejects.toThrow(
      UnauthorizedException,
    );
    expect(jwtService.verifyAsync).not.toHaveBeenCalled();
  });

  it('throws UnauthorizedException when JWT verification fails', async () => {
    jwtService.verifyAsync.mockRejectedValue(new Error('Token expired'));
    const { context } = createMockExecutionContext({
      headers: { authorization: 'Bearer bad-token' },
    });

    await expect(guard.canActivate(context)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('throws UnauthorizedException when JWT payload shape or role is invalid', async () => {
    jwtService.verifyAsync.mockResolvedValue({
      sub: 'user-1',
      email: 'user@example.com',
      role: 'SUPERADMIN',
    });
    const { context } = createMockExecutionContext({
      headers: { authorization: 'Bearer valid-signature-bad-payload' },
    });

    await expect(guard.canActivate(context)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('attaches verified payload to request.user and returns true', async () => {
    const payload = {
      sub: 'user-1',
      email: 'user@example.com',
      role: 'ATTENDEE' as const,
    };
    jwtService.verifyAsync.mockResolvedValue(payload);

    const { context, request } = createMockExecutionContext({
      headers: { authorization: 'bearer valid-token' },
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(jwtService.verifyAsync).toHaveBeenCalledWith('valid-token');
    expect(request.user).toEqual(payload);
  });
});
