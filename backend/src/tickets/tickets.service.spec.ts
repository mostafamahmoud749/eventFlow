import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TicketsService } from './tickets.service.js';

describe('TicketsService', () => {
  let service: TicketsService;
  const eventId = '550e8400-e29b-41d4-a716-446655440000';
  const otherEventId = '550e8400-e29b-41d4-a716-446655440001';

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TicketsService,
        {
          provide: ConfigService,
          useValue: {
            get: () => 'test-ticket-signing-secret-at-least-32-characters',
          },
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
        ],
      }).compile();
      const otherService = otherModule.get<TicketsService>(TicketsService);
      const otherToken = otherService.generateQrCode(eventId);

      expect(service.verifyQrCode(eventId, otherToken)).toBe(false);
    });
  });
});
