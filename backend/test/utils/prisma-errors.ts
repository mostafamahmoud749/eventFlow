import { Prisma } from '../../src/generated/prisma/client.js';

export type PrismaErrorCode = 'P2002' | 'P2003' | 'P2025';

export function createPrismaError(
  code: PrismaErrorCode,
  message = `Prisma error ${code}`,
): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(message, {
    code,
    clientVersion: '7.10.1',
  });
}
