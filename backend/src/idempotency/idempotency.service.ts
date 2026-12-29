import {
  ConflictException,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma } from '../generated/prisma/client.js';
import type {
  ClaimResult,
  IdempotencyExecuteParams,
  IdempotencyResult,
} from './types/exec.js';
import { PrismaService } from '../prisma/prisma.service.js';

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const PROCESSING_LEASE_MS = 60 * 1000;
const TX_TIMEOUT_MS = 15 * 1000;
const TX_MAX_WAIT_MS = 5 * 1000;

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

  private async claim<T extends Prisma.InputJsonValue>(
    params: IdempotencyExecuteParams,
  ): Promise<ClaimResult<T>> {
    const { userId, key, endpoint, payload, statusCode } = params;
    const requestHash = this.hashPayload(payload);

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const nowMs = Date.now();
        const lockedUntil = new Date(nowMs + PROCESSING_LEASE_MS);
        const created = await this.prisma.idempotencyRecord.create({
          data: {
            key,
            userId,
            endpoint,
            requestHash,
            status: 'PROCESSING',
            lockedUntil,
            expiresAt: new Date(nowMs + IDEMPOTENCY_TTL_MS),
          },
          select: { id: true },
        });
        return { replayed: false, id: created.id, lockedUntil };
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
            replayed: true,
            result: {
              data: existing.responseBody as T,
              statusCode: existing.statusCode ?? statusCode,
              replayed: true,
            },
          };
        }

        if (existing.status === 'PROCESSING') {
          if (existing.lockedUntil && existing.lockedUntil > now) {
            throw new ConflictException(
              'Request with this Idempotency-Key is already in progress',
            );
          }

          const nextLockedUntil = new Date(now.getTime() + PROCESSING_LEASE_MS);
          const taken = await this.prisma.idempotencyRecord.updateMany({
            where: {
              id: existing.id,
              status: 'PROCESSING',
              lockedUntil: existing.lockedUntil,
            },
            data: {
              lockedUntil: nextLockedUntil,
            },
          });

          if (taken.count === 1) {
            return {
              replayed: false,
              id: existing.id,
              lockedUntil: nextLockedUntil,
            };
          }

          if (attempt === 0) continue;
        }

        throw new ConflictException(
          'Request with this Idempotency-Key is already in progress',
        );
      }
    }

    throw new ConflictException(
      'Request with this Idempotency-Key is already in progress',
    );
  }

  private async release(id: string, lockedUntil: Date): Promise<void> {
    try {
      await this.prisma.idempotencyRecord.deleteMany({
        where: { id, status: 'PROCESSING', lockedUntil },
      });
    } catch {}
  }

  async execute<T extends Prisma.InputJsonValue>(
    params: IdempotencyExecuteParams,
    handler: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<IdempotencyResult<T>> {
    const claimed = await this.claim<T>(params);
    if (claimed.replayed) return claimed.result;

    const { id: recordId, lockedUntil } = claimed;
    const { statusCode } = params;

    try {
      const data = await this.prisma.$transaction(
        async (tx) => {
          const result = await handler(tx);

          const updated = await tx.idempotencyRecord.updateMany({
            where: {
              id: recordId,
              status: 'PROCESSING',
              lockedUntil,
            },
            data: {
              status: 'COMPLETED',
              statusCode,
              responseBody: result,
              lockedUntil: null,
            },
          });

          if (updated.count !== 1) {
            throw new ConflictException(
              'Idempotency lease lost; please retry your request',
            );
          }

          return result;
        },
        {
          timeout: TX_TIMEOUT_MS,
          maxWait: TX_MAX_WAIT_MS,
        },
      );

      return { data, statusCode, replayed: false };
    } catch (error) {
      await this.release(recordId, lockedUntil);
      throw error;
    }
  }

  async executeExternal<T extends Prisma.InputJsonValue>(
    params: IdempotencyExecuteParams,
    handler: () => Promise<T>,
  ): Promise<IdempotencyResult<T>> {
    const claimed = await this.claim<T>(params);
    if (claimed.replayed) return claimed.result;

    const { id: recordId, lockedUntil } = claimed;
    const { statusCode } = params;

    try {
      const data = await handler();

      await this.prisma.idempotencyRecord
        .updateMany({
          where: { id: recordId, status: 'PROCESSING', lockedUntil },
          data: {
            status: 'COMPLETED',
            statusCode,
            responseBody: data,
            lockedUntil: null,
          },
        })
        .catch(() => {});

      return { data, statusCode, replayed: false };
    } catch (error) {
      await this.release(recordId, lockedUntil);
      throw error;
    }
  }
}
