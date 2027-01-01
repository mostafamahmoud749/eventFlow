import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import type { JwtPayload } from '../auth/types/jwt-payload.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { TicketsService } from './tickets.service.js';

describe('TicketsService', () => {
  let service: TicketsService;
  let tx: {
    event: { findUnique: ReturnType<typeof vi.fn> };
    $queryRaw: ReturnType<typeof vi.fn>;
    ticket: {
      findUniqueOrThrow: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    bookingEvent: { create: ReturnType<typeof vi.fn> };
  };
  let idempotency: { execute: ReturnType<typeof vi.fn> };
  let prisma: {
    event: { findUnique: ReturnType<typeof vi.fn> };
    ticket: { groupBy: ReturnType<typeof vi.fn> };
  };

  const eventId = '550e8400-e29b-41d4-a716-446655440000';
  const otherEventId = '550e8400-e29b-41d4-a716-446655440001';
  const organizer: JwtPayload = {
    sub: 'org-1',
    email: 'org@example.com',
    role: 'ORGANIZER',
  };

  beforeEach(async () => {
    tx = {
      event: { findUnique: vi.fn() },
      $queryRaw: vi.fn(),
      ticket: {
        findUniqueOrThrow: vi.fn(),
        update: vi.fn(),
      },
      bookingEvent: { create: vi.fn() },
    };

    idempotency = {
      execute: vi.fn(
        async <T>(_params: unknown, handler: (client: typeof tx) => Promise<T>) => ({
          data: await handler(tx),
          statusCode: 200,
          replayed: false,
        }),
      ),
    };

    prisma = {
      event: { findUnique: vi.fn() },
      ticket: { groupBy: vi.fn() },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TicketsService,
        {
          provide: ConfigService,
          useValue: {
            get: () => 'test-ticket-signing-secret-at-least-32-characters',
          },
        },
        {
          provide: IdempotencyService,
          useValue: idempotency,
        },
        {
          provide: PrismaService,
          useValue: prisma,
        },
      ],
    }).compile();

    service = module.get<TicketsService>(TicketsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('generateQrCode / verifyQrCode', () => {
    it('generates a signed ef1 token that verifies for the same event', () => {
      const qrCode = service.generateQrCode(eventId);

      expect(qrCode).toMatch(/^ef1\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{22}$/);
      expect(service.verifyQrCode(eventId, qrCode)).toBe(true);
    });

    it('rejects a valid token presented for a different event', () => {
      const qrCode = service.generateQrCode(eventId);

      expect(service.verifyQrCode(otherEventId, qrCode)).toBe(false);
    });

    it('rejects tampered code or signature segments', () => {
      const [version, code, sig] = service.generateQrCode(eventId).split('.');
      const alteredSig = `${sig[0] === 'A' ? 'B' : 'A'}${sig.slice(1)}`;
      const alteredCode = `${code[0] === 'A' ? 'B' : 'A'}${code.slice(1)}`;

      expect(
        service.verifyQrCode(eventId, `${version}.${code}.${alteredSig}`),
      ).toBe(false);
      expect(
        service.verifyQrCode(eventId, `${version}.${alteredCode}.${sig}`),
      ).toBe(false);
    });

    it('rejects malformed tokens with wrong version, length, or extra segments', () => {
      const [, code, sig] = service.generateQrCode(eventId).split('.');

      expect(service.verifyQrCode(eventId, `ef2.${code}.${sig}`)).toBe(false);
      expect(service.verifyQrCode(eventId, `ef1.${code}.${sig}.extra`)).toBe(
        false,
      );
      expect(service.verifyQrCode(eventId, `ef1.${code}`)).toBe(false);
      expect(service.verifyQrCode(eventId, 'not-a-valid-token')).toBe(false);
    });

    it('generates unique QR codes on repeated calls for the same event', () => {
      const first = service.generateQrCode(eventId);
      const second = service.generateQrCode(eventId);

      expect(first).not.toBe(second);
      expect(service.verifyQrCode(eventId, first)).toBe(true);
      expect(service.verifyQrCode(eventId, second)).toBe(true);
    });

    it('rejects a token signed with a different secret', async () => {
      const otherModule: TestingModule = await Test.createTestingModule({
        providers: [
          TicketsService,
          {
            provide: ConfigService,
            useValue: {
              get: () => 'different-ticket-signing-secret-at-least-32-chars',
            },
          },
          {
            provide: IdempotencyService,
            useValue: { execute: vi.fn() },
          },
          {
            provide: PrismaService,
            useValue: {
              event: { findUnique: vi.fn() },
              ticket: { groupBy: vi.fn() },
            },
          },
        ],
      }).compile();
      const otherService = otherModule.get<TicketsService>(TicketsService);
      const otherToken = otherService.generateQrCode(eventId);

      expect(service.verifyQrCode(eventId, otherToken)).toBe(false);
    });
  });

  describe('checkIn', () => {
    const activeEvent = () => ({
      id: eventId,
      status: 'PUBLISHED',
      doorsAt: new Date(Date.now() - 30 * 60_000),
      startsAt: new Date(Date.now() + 30 * 60_000),
      endsAt: new Date(Date.now() + 3 * 60 * 60_000),
    });

    const baseTicket = (overrides: Record<string, unknown> = {}) => ({
      id: 'ticket-1',
      status: 'VALID',
      checkedInAt: null,
      bookingSeat: {
        seat: {
          id: 'seat-1',
          row: 'A',
          number: 12,
          ticketClass: { name: 'VIP' },
        },
        booking: {
          id: 'booking-1',
          eventId,
          status: 'CONFIRMED',
          attendeeName: 'Mostafa',
          attendeeEmail: 'mostafa@example.com',
        },
      },
      ...overrides,
    });

    it('rejects invalid QR signatures without calling idempotency.execute', async () => {
      await expect(
        service.checkIn({ qrCode: 'bad-qr' }, eventId, organizer, 'key-1'),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(idempotency.execute).not.toHaveBeenCalled();
    });

    it('checks in a VALID ticket, logs CHECKED_IN, and returns ticket details', async () => {
      const qrCode = service.generateQrCode(eventId);
      tx.event.findUnique.mockResolvedValue(activeEvent());
      tx.$queryRaw.mockResolvedValue([
        { id: 'ticket-1', status: 'VALID', checkedInAt: null },
      ]);
      tx.ticket.findUniqueOrThrow.mockResolvedValue(baseTicket());
      tx.ticket.update.mockResolvedValue({});
      tx.bookingEvent.create.mockResolvedValue({});

      const result = await service.checkIn(
        { qrCode },
        eventId,
        organizer,
        'key-1',
      );

      expect(tx.ticket.update).toHaveBeenCalledWith({
        where: { id: 'ticket-1' },
        data: expect.objectContaining({
          status: 'USED',
          checkedInAt: expect.any(Date),
          checkedInById: organizer.sub,
        }),
      });
      expect(tx.bookingEvent.create).toHaveBeenCalledWith({
        data: {
          bookingId: 'booking-1',
          action: 'CHECKED_IN',
          metadata: {
            ticketId: 'ticket-1',
            seatId: 'seat-1',
            seatLabel: 'A12',
            checkedInById: organizer.sub,
          },
        },
      });
      expect(result).toMatchObject({
        ticketId: 'ticket-1',
        status: 'USED',
        bookingId: 'booking-1',
        attendeeName: 'Mostafa',
        attendeeEmail: 'mostafa@example.com',
        seatId: 'seat-1',
        seatLabel: 'A12',
        tier: 'VIP',
      });
      expect(typeof result.checkedInAt).toBe('string');
    });

    it('rejects an already USED ticket with checkedInAt and seatLabel', async () => {
      const qrCode = service.generateQrCode(eventId);
      const checkedInAt = new Date('2027-01-01T18:42:00.000Z');
      tx.event.findUnique.mockResolvedValue(activeEvent());
      tx.$queryRaw.mockResolvedValue([
        { id: 'ticket-1', status: 'USED', checkedInAt },
      ]);
      tx.ticket.findUniqueOrThrow.mockResolvedValue(
        baseTicket({ status: 'USED', checkedInAt }),
      );

      await expect(
        service.checkIn({ qrCode }, eventId, organizer, 'key-2'),
      ).rejects.toMatchObject({
        status: 409,
        response: {
          message: 'Ticket has already been used',
          checkedInAt: checkedInAt.toISOString(),
          seatLabel: 'A12',
          attendeeName: 'Mostafa',
        },
      });
      expect(tx.ticket.update).not.toHaveBeenCalled();
    });

    it('rejects CANCELLED tickets and out-of-window events', async () => {
      const qrCode = service.generateQrCode(eventId);

      // Cancelled ticket
      tx.event.findUnique.mockResolvedValue(activeEvent());
      tx.$queryRaw.mockResolvedValue([
        { id: 'ticket-1', status: 'CANCELLED', checkedInAt: null },
      ]);
      tx.ticket.findUniqueOrThrow.mockResolvedValue(
        baseTicket({ status: 'CANCELLED' }),
      );
      await expect(
        service.checkIn({ qrCode }, eventId, organizer, 'key-3'),
      ).rejects.toBeInstanceOf(ConflictException);

      // Not yet open
      tx.event.findUnique.mockResolvedValue({
        ...activeEvent(),
        doorsAt: new Date(Date.now() + 2 * 60 * 60_000),
        startsAt: new Date(Date.now() + 3 * 60 * 60_000),
      });
      await expect(
        service.checkIn({ qrCode }, eventId, organizer, 'key-4'),
      ).rejects.toThrow('Check-in has not opened yet');

      // Already closed
      tx.event.findUnique.mockResolvedValue({
        ...activeEvent(),
        doorsAt: new Date(Date.now() - 5 * 60 * 60_000),
        startsAt: new Date(Date.now() - 4 * 60 * 60_000),
        endsAt: new Date(Date.now() - 1 * 60 * 60_000),
      });
      await expect(
        service.checkIn({ qrCode }, eventId, organizer, 'key-5'),
      ).rejects.toThrow('Check-in window has closed');
    });
  });

  describe('getCheckInStats', () => {
    it('returns aggregated ticket check-in counts for the event', async () => {
      prisma.event.findUnique.mockResolvedValue({ id: eventId });
      prisma.ticket.groupBy.mockResolvedValue([
        { status: 'USED', _count: { _all: 12 } },
        { status: 'VALID', _count: { _all: 8 } },
        { status: 'CANCELLED', _count: { _all: 2 } },
      ]);

      const stats = await service.getCheckInStats(eventId, organizer);

      expect(stats).toEqual({
        eventId,
        totalIssued: 20,
        checkedIn: 12,
        remaining: 8,
        cancelled: 2,
      });
    });

    it('throws NotFoundException when event is missing or not owned by organizer', async () => {
      prisma.event.findUnique.mockResolvedValue(null);

      await expect(
        service.getCheckInStats(eventId, organizer),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(prisma.ticket.groupBy).not.toHaveBeenCalled();
    });
  });
});
