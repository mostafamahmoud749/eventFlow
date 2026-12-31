import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import type { Env } from '../config/env.schema.js';
import type { CreateIntentParams } from './types/create-intent-params.js';

@Injectable()
export class PaymentService {
  private readonly logger = new Logger(PaymentService.name);
  private readonly stripe: Stripe | null;
  private readonly webhookSecret: string | undefined;

  constructor(private readonly config: ConfigService<Env, true>) {
    const secretKey = this.config.get('STRIPE_SECRET_KEY', { infer: true });
    this.stripe = secretKey ? new Stripe(secretKey) : null;
    this.webhookSecret = this.config.get('STRIPE_WEBHOOK_SECRET', {
      infer: true,
    });
  }

  private getClient(): Stripe {
    if (!this.stripe) {
      throw new ServiceUnavailableException(
        'Stripe is not configured. Set STRIPE_SECRET_KEY in backend/.env',
      );
    }
    return this.stripe;
  }

  async createIntent(params: CreateIntentParams) {
    try {
      const intent = await this.getClient().paymentIntents.create(
        {
          amount: params.amountCents,
          currency: params.currency.toLowerCase(),
          automatic_payment_methods: { enabled: true },
          metadata: {
            bookingId: params.bookingId,
            userId: params.userId,
            eventId: params.eventId,
          },
          ...(params.receiptEmail
            ? { receipt_email: params.receiptEmail }
            : {}),
        },
        { idempotencyKey: params.key },
      );

      return {
        id: intent.id,
        clientSecret: intent.client_secret,
        status: intent.status,
      };
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      this.logger.error(
        `Stripe createIntent failed for booking ${params.bookingId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw new BadGatewayException(
        'Unable to initialize payment with Stripe. Please try again.',
      );
    }
  }

  async getIntent(intentId: string) {
    try {
      const intent = await this.getClient().paymentIntents.retrieve(intentId);

      return {
        id: intent.id,
        clientSecret: intent.client_secret,
        status: intent.status,
      };
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      this.logger.error(
        `Stripe getIntent failed for ${intentId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw new BadGatewayException(
        'Unable to retrieve payment session from Stripe. Please try again.',
      );
    }
  }

  async cancelIntent(intentId: string): Promise<void> {
    if (!this.stripe) return;

    try {
      await this.stripe.paymentIntents.cancel(intentId);
    } catch (error) {
      this.logger.warn(
        `Stripe cancelIntent failed for ${intentId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async verifyWebhook(
    rawBody: Buffer,
    signature: string,
  ): Promise<Stripe.Event> {
    if (!this.webhookSecret) {
      throw new ServiceUnavailableException(
        'Stripe webhook secret is not configured. Set STRIPE_WEBHOOK_SECRET in backend/.env',
      );
    }

    try {
      return await Stripe.webhooks.constructEventAsync(
        rawBody,
        signature,
        this.webhookSecret,
      );
    } catch (error) {
      this.logger.warn(
        `Stripe webhook signature verification failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw new BadRequestException('Invalid Stripe webhook signature');
    }
  }

  async refundIntent(intentId: string, reason?: string) {
    try {
      const refund = await this.getClient().refunds.create(
        {
          payment_intent: intentId,
          ...(reason ? { metadata: { reason } } : {}),
        },
        { idempotencyKey: `refund:${intentId}` },
      );

      return {
        id: refund.id,
        status: refund.status,
      };
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      this.logger.error(
        `Stripe refundIntent failed for ${intentId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw new BadGatewayException('Unable to process refund with Stripe');
    }
  }
}
