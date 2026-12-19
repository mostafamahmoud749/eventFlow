import type { ExecutionContext } from '@nestjs/common';
import type { JwtPayload } from '../../src/auth/types/jwt-payload.js';

export interface MockHttpRequest {
  headers: Record<string, string | string[] | undefined>;
  user?: JwtPayload;
}

export function createMockExecutionContext(
  options: {
    headers?: Record<string, string | string[] | undefined>;
    user?: JwtPayload;
  } = {},
): { context: ExecutionContext; request: MockHttpRequest } {
  const request: MockHttpRequest = {
    headers: options.headers ?? {},
    user: options.user,
  };

  const handler = () => {};
  class MockController {}

  const context = {
    switchToHttp: () => ({
      getRequest: () => request,
    }),
    getHandler: () => handler,
    getClass: () => MockController,
  } as unknown as ExecutionContext;

  return { context, request };
}
