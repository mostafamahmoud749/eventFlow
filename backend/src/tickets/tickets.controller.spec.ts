import { Test, TestingModule } from '@nestjs/testing';
import { AuthGuard } from '../auth/guards/auth.guard.js';
import { RolesGuard } from '../auth/guards/roles.guard.js';
import type { JwtPayload } from '../auth/types/jwt-payload.js';
import { TicketsController } from './tickets.controller.js';
import { TicketsService } from './tickets.service.js';

describe('TicketsController', () => {
  let controller: TicketsController;
  let ticketsService: {
    checkIn: ReturnType<typeof vi.fn>;
    getCheckInStats: ReturnType<typeof vi.fn>;
  };

  const eventId = '550e8400-e29b-41d4-a716-446655440000';
  const organizer: JwtPayload = {
    sub: 'org-1',
    email: 'org@example.com',
    role: 'ORGANIZER',
  };

  beforeEach(async () => {
    ticketsService = {
      checkIn: vi.fn(),
      getCheckInStats: vi.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [TicketsController],
      providers: [{ provide: TicketsService, useValue: ticketsService }],
    })
      .overrideGuard(AuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<TicketsController>(TicketsController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('delegates checkIn to TicketsService with dto, eventId, user, and idempotencyKey', async () => {
    const dto = { qrCode: 'ef1.abc1234567890123456789.sig1234567890123456789' };
    const expected = { ticketId: 'ticket-1', status: 'USED' };
    ticketsService.checkIn.mockResolvedValue(expected);

    await expect(
      controller.checkIn(eventId, organizer, 'idem-key-1', dto),
    ).resolves.toEqual(expected);

    expect(ticketsService.checkIn).toHaveBeenCalledWith(
      dto,
      eventId,
      organizer,
      'idem-key-1',
    );
  });

  it('delegates getCheckInStats to TicketsService with eventId and user', async () => {
    const expected = {
      eventId,
      totalIssued: 20,
      checkedIn: 12,
      remaining: 8,
      cancelled: 2,
    };
    ticketsService.getCheckInStats.mockResolvedValue(expected);

    await expect(
      controller.getCheckInStats(eventId, organizer),
    ).resolves.toEqual(expected);

    expect(ticketsService.getCheckInStats).toHaveBeenCalledWith(
      eventId,
      organizer,
    );
  });
});
