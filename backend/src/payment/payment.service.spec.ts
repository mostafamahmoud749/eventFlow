import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import Stripe from 'stripe';
import { PaymentService } from './payment.service.js';

const WEBHOOK_SECRET = 'whsec_test_unit_secret_123456';

function createConfigMock(values: Record<string, string | undefined>) {
  return {
    get: vi.fn((key: string) => values[key]),
  };
}

describe('PaymentService', () => {
  async function buildService(values: Record<string, string | undefined>) {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PaymentService,
        { provide: ConfigService, useValue: createConfigMock(values) },
      ],
    }).compile();

    return module.get(PaymentService);
  }

  describe('unconfigured Stripe env vars', () => {
    it('throws 503 when STRIPE_SECRET_KEY is not configured', async () => {
      const service = await buildService({});

      await expect(
        service.createIntent({
          amountCents: 47250,
          currency: 'EGP',
          bookingId: 'b-1',
          userId: 'u-1',
          eventId: 'e-1',
          key: 'k-1',
        }),
      ).rejects.toThrow(ServiceUnavailableException);

      await expect(service.getIntent('pi_123')).rejects.toThrow(
        ServiceUnavailableException,
      );

      await expect(service.refundIntent('pi_123')).rejects.toThrow(
        ServiceUnavailableException,
      );
    });

    it('throws 503 when STRIPE_WEBHOOK_SECRET is not configured', async () => {
      const service = await buildService({});

      await expect(
        service.verifyWebhook(Buffer.from('{}'), 't=1,v1=sig'),
      ).rejects.toThrow(ServiceUnavailableException);
    });
  });

  describe('verifyWebhook', () => {
    it('verifies a valid Stripe webhook signature and returns the parsed event', async () => {
      const service = await buildService({
        STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
      });

      const payload = JSON.stringify({
        id: 'evt_test_1',
        object: 'event',
        type: 'payment_intent.succeeded',
        data: {
          object: {
            id: 'pi_test_1',
            object: 'payment_intent',
            metadata: { bookingId: 'booking-1' },
          },
        },
      });

      const signature = Stripe.webhooks.generateTestHeaderString({
        payload,
        secret: WEBHOOK_SECRET,
      });

      const event = await service.verifyWebhook(
        Buffer.from(payload),
        signature,
      );

      expect(event.id).toBe('evt_test_1');
      expect(event.type).toBe('payment_intent.succeeded');
    });

    it('throws 400 BadRequestException when payload is tampered or signature is invalid', async () => {
      const service = await buildService({
        STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
      });

      const payload = JSON.stringify({ id: 'evt_test_2', type: 'charge.paid' });
      const signature = Stripe.webhooks.generateTestHeaderString({
        payload,
        secret: WEBHOOK_SECRET,
      });

      await expect(
        service.verifyWebhook(Buffer.from(`${payload} `), signature),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.verifyWebhook(Buffer.from(payload), 't=1,v1=bad_sig'),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
