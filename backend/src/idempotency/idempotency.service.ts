import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';

@Injectable()
export class IdempotencyService {
  canonicalize(value: unknown): unknown {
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
    const serialized = JSON.stringify(this.canonicalize(payload));
    return createHash('sha256').update(serialized).digest('hex') ?? 'null';
  }
}
