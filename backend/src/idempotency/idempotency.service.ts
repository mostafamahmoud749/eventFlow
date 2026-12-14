import {
  ConflictException,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma } from '../generated/prisma/client.js';
import type {
  IdempotencyExecuteParams,
  IdempotencyResult,
} from './types/exec.js';
import { PrismaService } from '../prisma/prisma.service.js';

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class IdempotencyService {
  constructor(private readonly prisma: PrismaService) {}

  private canonicalize(value: unknown): unknown {
    if (Array.isArray(value)) {
      return value.map((item) => this.canonicalize(item));
    }
    if (value instanceof Date) {
      return value.toISOString();
    }
    if (value !== null && typeof value === 'object') {
      const sorted: Record<string, unknown> = {};
      for (const key of Object.keys(value).sort()) {
        const entry = (value as Record<string, unknown>)[key];
        if (entry !== undefined) {
          sorted[key] = this.canonicalize(entry);
        }
      }
      return sorted;
    }
    return value;
  }

  hashPayload(payload: unknown): string {
    const serialized = JSON.stringify(this.canonicalize(payload)) ?? 'null';
    return createHash('sha256').update(serialized).digest('hex');
  }

  async execute<T extends Prisma.InputJsonValue>(
    params: IdempotencyExecuteParams,
    handler: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<IdempotencyResult<T>> {
    const { userId, key, endpoint, payload, statusCode } = params;
    const requestHash = this.hashPayload(payload);

    let claimedRecord: { id: string } | null = null;

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        claimedRecord = await this.prisma.idempotencyRecord.create({
          data: {
            key,
            userId,
            endpoint,
            requestHash,
            status: 'PROCESSING',
            expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
          },
          select: { id: true },
        });
        break;
      } catch (error) {
        if (
          !(error instanceof Prisma.PrismaClientKnownRequestError) ||
          error.code !== 'P2002'
        ) {
          throw error;
        }

        const existing = await this.prisma.idempotencyRecord.findUnique({
          where: { userId_key_endpoint: { userId, key, endpoint } },
        });

        if (!existing) {
          if (attempt === 0) continue;
          throw new ConflictException(
            'Request with this Idempotency-Key is already in progress',
          );
        }

        const now = new Date();
        if (existing.expiresAt <= now) {
          await this.prisma.idempotencyRecord.deleteMany({
            where: { id: existing.id, expiresAt: { lte: now } },
          });
          if (attempt === 0) continue;
          throw new ConflictException('Please retry your request');
        }

        if (existing.requestHash !== requestHash) {
          throw new UnprocessableEntityException(
            'Idempotency-Key was already used with a different request payload',
          );
        }

        if (existing.status === 'COMPLETED') {
          return {
            data: existing.responseBody as T,
            statusCode: existing.statusCode ?? statusCode,
            replayed: true,
          };
        }

        if (existing.status === 'FAILED') {
          await this.prisma.idempotencyRecord.deleteMany({
            where: { id: existing.id, status: 'FAILED' },
          });
          if (attempt === 0) continue;
          throw new ConflictException('Please retry your request');
        }

        throw new ConflictException(
          'Request with this Idempotency-Key is already in progress',
        );
      }
    }

    if (!claimedRecord) {
      throw new ConflictException(
        'Request with this Idempotency-Key is already in progress',
      );
    }

    const recordId = claimedRecord.id;

    try {
      const data = await this.prisma.$transaction(async (tx) => {
        const result = await handler(tx);

        await tx.idempotencyRecord.update({
          where: { id: recordId },
          data: {
            status: 'COMPLETED',
            statusCode,
            responseBody: result,
          },
        });

        return result;
      });

      return {
        data,
        statusCode,
        replayed: false,
      };
    } catch (error) {
      try {
        await this.prisma.idempotencyRecord.deleteMany({
          where: { id: recordId, status: 'PROCESSING' },
        });
      } catch {
        // Preserve the original handler error if cleanup fails.
      }
      throw error;
    }
  }
}
