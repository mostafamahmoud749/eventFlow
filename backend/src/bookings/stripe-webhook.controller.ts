import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  type RawBodyRequest,
  Req,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import { PaymentService } from '../payment/payment.service.js';
import { BookingsService } from './bookings.service.js';

@SkipThrottle()
@Controller('webhooks')
export class StripeWebhookController {
  constructor(
    private readonly paymentService: PaymentService,
    private readonly bookingsService: BookingsService,
  ) {}

  @Post('stripe')
  @HttpCode(HttpStatus.OK)
  async handleStripeWebhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('stripe-signature') signature?: string,
  ) {
    if (!signature) {
      throw new BadRequestException('Missing stripe-signature header');
    }
    if (!req.rawBody) {
      throw new BadRequestException('Missing raw request body');
    }

    const event = await this.paymentService.verifyWebhook(
      req.rawBody,
      signature,
    );

    switch (event.type) {
      case 'payment_intent.succeeded': {
        const intent = event.data.object;
        await this.bookingsService.handlePaymentSucceeded(
          intent.id,
          intent.metadata?.bookingId,
        );
        break;
      }
      case 'payment_intent.payment_failed': {
        const intent = event.data.object;
        await this.bookingsService.handlePaymentFailed(
          intent.id,
          intent.last_payment_error?.message,
        );
        break;
      }
      default:
        break;
    }

    return { received: true };
  }
}
