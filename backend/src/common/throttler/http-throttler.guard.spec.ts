import type { ExecutionContext } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import {
  ThrottlerModule,
  type ThrottlerStorage,
} from '@nestjs/throttler';
import { HttpThrottlerGuard } from './http-throttler.guard.js';

function createContext(
  type: 'http' | 'ws' | 'rpc',
  switchToHttp = vi.fn(),
): ExecutionContext {
  return {
    getType: () => type,
    getHandler: () => function testHandler() {},
    getClass: () => class TestController {},
    switchToHttp,
  } as unknown as ExecutionContext;
}

describe('HttpThrottlerGuard', () => {
  let guard: HttpThrottlerGuard;
  const increment = vi.fn<ThrottlerStorage['increment']>();
  const mockStorage: ThrottlerStorage = { increment };

  beforeEach(async () => {
    vi.clearAllMocks();
    increment.mockResolvedValue({
      totalHits: 1,
      timeToExpire: 60,
      isBlocked: false,
      timeToBlockExpire: 0,
    });

    const module: TestingModule = await Test.createTestingModule({
      imports: [
        ThrottlerModule.forRoot({
          throttlers: [{ name: 'default', ttl: 60_000, limit: 10 }],
          storage: mockStorage,
        }),
      ],
      providers: [HttpThrottlerGuard],
    }).compile();

    guard = module.get(HttpThrottlerGuard);
    await guard.onModuleInit();
  });

  it('skips rate limiting for WebSocket and RPC execution contexts', async () => {
    const wsSwitchToHttp = vi.fn();
    const rpcSwitchToHttp = vi.fn();

    await expect(
      guard.canActivate(createContext('ws', wsSwitchToHttp)),
    ).resolves.toBe(true);
    await expect(
      guard.canActivate(createContext('rpc', rpcSwitchToHttp)),
    ).resolves.toBe(true);

    expect(wsSwitchToHttp).not.toHaveBeenCalled();
    expect(rpcSwitchToHttp).not.toHaveBeenCalled();
    expect(increment).not.toHaveBeenCalled();
  });

  it('enforces rate limiting for HTTP execution contexts', async () => {
    const setHeader = vi.fn();
    const switchToHttp = vi.fn(() => ({
      getRequest: () => ({ ip: '203.0.113.5', headers: {} }),
      getResponse: () => ({ setHeader }),
    }));

    await expect(
      guard.canActivate(createContext('http', switchToHttp)),
    ).resolves.toBe(true);

    expect(switchToHttp).toHaveBeenCalledTimes(1);
    expect(increment).toHaveBeenCalledTimes(1);
    expect(setHeader).toHaveBeenCalledWith('X-RateLimit-Limit', 10);
  });
});
