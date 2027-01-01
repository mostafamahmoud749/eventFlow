import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Env } from '../config/env.schema.js';

const QR_VERSION = 'ef1';
const BASE64URL_128BIT_REGEX = /^[A-Za-z0-9_-]{22}$/;

@Injectable()
export class TicketsService {
  constructor(private readonly config: ConfigService<Env, true>) {}

  private signCode(eventId: string, code: string): string {
    const secret = this.config.get('TICKET_SIGNING_SECRET', { infer: true });

    return createHmac('sha256', secret)
      .update(`${eventId}:${code}`)
      .digest()
      .subarray(0, 16)
      .toString('base64url');
  }

  generateQrCode(eventId: string): string {
    const code = randomBytes(16).toString('base64url');

    return `${QR_VERSION}.${code}.${this.signCode(eventId, code)}`;
  }

  verifyQrCode(eventId: string, qrCode: string): boolean {
    const parts = qrCode.split('.');
    if (parts.length !== 3) {
      return false;
    }

    const [version, code, sig] = parts;
    if (
      version !== QR_VERSION ||
      !BASE64URL_128BIT_REGEX.test(code) ||
      !BASE64URL_128BIT_REGEX.test(sig)
    ) {
      return false;
    }

    const expected = this.signCode(eventId, code);
    const actualBuf = Buffer.from(sig, 'utf8');
    const expectedBuf = Buffer.from(expected, 'utf8');

    if (actualBuf.length !== expectedBuf.length) {
      return false;
    }

    return timingSafeEqual(actualBuf, expectedBuf);
  }
}
