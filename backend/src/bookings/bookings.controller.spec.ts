import { BadRequestException, type RawBodyRequest } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Request } from 'express';
import { AuthGuard } from '../auth/guards/auth.guard.js';
import { RolesGuard } from '../auth/guards/roles.guard.js';
import { PaymentService } from '../payment/payment.service.js';
import { BookingsController } from './bookings.controller.js';
import { BookingsService } from './bookings.service.js';
import { StripeWebhookController } from './stripe-webhook.controller.js';

describe('BookingsController & StripeWebhookController', () => {
  let bookingsController: BookingsController;
  let webhookController: StripeWebhookController;
  let bookingsService: {
    handlePaymentSucceeded: ReturnType<typeof vi.fn>;
    handlePaymentFailed: ReturnType<typeof vi.fn>;
  };
  let paymentService: {
    verifyWebhook: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    bookingsService = {
      handlePaymentSucceeded: vi.fn().mockResolvedValue(undefined),
      handlePaymentFailed: vi.fn().mockResolvedValue(undefined),
    };
    paymentService = {
      verifyWebhook: vi.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [BookingsController, StripeWebhookController],
      providers: [
        { provide: BookingsService, useValue: bookingsService },
        { provide: PaymentService, useValue: paymentService },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .compile();

    bookingsController = module.get(BookingsController);
    webhookController = module.get(StripeWebhookController);
  });

  it('defines both controllers', () => {
    expect(bookingsController).toBeDefined();
    expect(webhookController).toBeDefined();
  });

  it('rejects webhook requests without stripe-signature or rawBody', async () => {
    const reqWithRawBody = {
      rawBody: Buffer.from('{}'),
    } as RawBodyRequest<Request>;
    const reqWithoutRawBody = {} as RawBodyRequest<Request>;

    await expect(
      webhookController.handleStripeWebhook(reqWithRawBody, undefined),
    ).rejects.toThrow(BadRequestException);

    await expect(
      webhookController.handleStripeWebhook(reqWithoutRawBody, 't=1,v1=sig'),
    ).rejects.toThrow(BadRequestException);
  });

  it('dispatches verified payment_intent.succeeded and payment_intent.payment_failed events', async () => {
    const req = { rawBody: Buffer.from('{}') } as RawBodyRequest<Request>;

    paymentService.verifyWebhook.mockResolvedValueOnce({
      type: 'payment_intent.succeeded',
      data: {
        object: {
          id: 'pi_ok',
          metadata: { bookingId: 'booking-1' },
        },
      },
    });

    await expect(
      webhookController.handleStripeWebhook(req, 't=1,v1=sig'),
    ).resolves.toEqual({ received: true });
    expect(bookingsService.handlePaymentSucceeded).toHaveBeenCalledWith(
      'pi_ok',
      'booking-1',
    );

    paymentService.verifyWebhook.mockResolvedValueOnce({
      type: 'payment_intent.payment_failed',
      data: {
        object: {
          id: 'pi_fail',
          last_payment_error: { message: 'Insufficient funds' },
        },
      },
    });

    await expect(
      webhookController.handleStripeWebhook(req, 't=1,v1=sig'),
    ).resolves.toEqual({ received: true });
    expect(bookingsService.handlePaymentFailed).toHaveBeenCalledWith(
      'pi_fail',
      'Insufficient funds',
    );
  });
});
