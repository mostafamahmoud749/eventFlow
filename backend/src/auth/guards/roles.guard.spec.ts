import { ForbiddenException } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { RolesGuard } from './roles.guard.js';
import { ROLES_KEY } from '../decorators/roles.decorator.js';
import { createMockExecutionContext } from '../../../test/utils/execution-context.js';

describe('RolesGuard', () => {
  let guard: RolesGuard;
  let reflector: { getAllAndOverride: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    reflector = {
      getAllAndOverride: vi.fn(),
    };
    guard = new RolesGuard(reflector as unknown as Reflector);
  });

  it('allows access when no roles metadata is set', () => {
    reflector.getAllAndOverride.mockReturnValue(undefined);
    const { context } = createMockExecutionContext();

    expect(guard.canActivate(context)).toBe(true);
    expect(reflector.getAllAndOverride).toHaveBeenCalledWith(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
  });

  it('throws ForbiddenException when user is missing from request', () => {
    reflector.getAllAndOverride.mockReturnValue(['ADMIN']);
    const { context } = createMockExecutionContext();

    expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
  });

  it('throws ForbiddenException when user role is not allowed', () => {
    reflector.getAllAndOverride.mockReturnValue(['ORGANIZER', 'ADMIN']);
    const { context } = createMockExecutionContext({
      user: { sub: 'user-1', email: 'a@example.com', role: 'ATTENDEE' },
    });

    expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
  });

  it('allows access when user role matches required roles', () => {
    reflector.getAllAndOverride.mockReturnValue(['ORGANIZER', 'ADMIN']);
    const { context } = createMockExecutionContext({
      user: { sub: 'user-1', email: 'org@example.com', role: 'ORGANIZER' },
    });

    expect(guard.canActivate(context)).toBe(true);
  });
});
