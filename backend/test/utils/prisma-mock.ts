import { vi } from 'vitest';
import type { Prisma } from '../../src/generated/prisma/client.js';

export function createTransactionMock<TTx extends object>(tx: TTx) {
  return vi.fn(
    async <T>(
      callback: (txClient: Prisma.TransactionClient) => Promise<T>,
    ): Promise<T> => callback(tx as unknown as Prisma.TransactionClient),
  );
}
