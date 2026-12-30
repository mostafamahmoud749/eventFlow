import { Test, type TestingModule } from '@nestjs/testing';
import type { Namespace } from 'socket.io';
import { PrismaService } from '../prisma/prisma.service.js';
import { RealtimeService } from './realtime.service.js';

describe('RealtimeService', () => {
  let service: RealtimeService;

  const findUnique = vi.fn();
  const mockPrisma = {
    event: { findUnique },
  };

  beforeEach(async () => {
    vi.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RealtimeService,
        { provide: PrismaService, useValue: mockPrisma },
      ],
    }).compile();

    service = module.get(RealtimeService);
  });

  describe('canJoinEvent', () => {
    it('returns true only when the event exists and is PUBLISHED', async () => {
      findUnique.mockResolvedValueOnce({ status: 'PUBLISHED' });
      await expect(service.canJoinEvent('event-1')).resolves.toBe(true);
      expect(findUnique).toHaveBeenCalledWith({
        where: { id: 'event-1' },
        select: { status: true },
      });

      findUnique.mockResolvedValueOnce({ status: 'DRAFT' });
      await expect(service.canJoinEvent('event-2')).resolves.toBe(false);

      findUnique.mockResolvedValueOnce(null);
      await expect(service.canJoinEvent('event-3')).resolves.toBe(false);
    });
  });

  describe('emitSeatsUpdated', () => {
    it('emits seats:updated to the target event room with public payload fields only', () => {
      const emit = vi.fn();
      const to = vi.fn(() => ({ emit }));
      service.setServer({ to } as unknown as Namespace);

      service.emitSeatsUpdated('event-1', ['seat-1', 'seat-2'], 'HELD');

      expect(to).toHaveBeenCalledWith('event:event-1');
      expect(emit).toHaveBeenCalledWith('seats:updated', {
        eventId: 'event-1',
        seatIds: ['seat-1', 'seat-2'],
        status: 'HELD',
        updatedAt: expect.any(String),
      });
    });

    it('is a no-op before server is bound or when seatIds is empty', () => {
      expect(() =>
        service.emitSeatsUpdated('event-1', ['seat-1'], 'HELD'),
      ).not.toThrow();

      const emit = vi.fn();
      const to = vi.fn(() => ({ emit }));
      service.setServer({ to } as unknown as Namespace);

      service.emitSeatsUpdated('event-1', [], 'AVAILABLE');
      expect(to).not.toHaveBeenCalled();
    });

    it('does not throw when Socket.IO emit fails', () => {
      const to = vi.fn(() => {
        throw new Error('Redis pub error');
      });
      service.setServer({ to } as unknown as Namespace);

      expect(() =>
        service.emitSeatsUpdated('event-1', ['seat-1'], 'BOOKED'),
      ).not.toThrow();
    });
  });
});
