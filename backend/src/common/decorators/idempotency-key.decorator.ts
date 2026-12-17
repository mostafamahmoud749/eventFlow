import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { ZodValidationPipe } from '../pipes/zod-validation.pipe.js';
import { idempotencyKeySchema } from '../dto/idempotency-key.dto.js';

const idempotencyKeyPipe = new ZodValidationPipe(idempotencyKeySchema);

export const IdempotencyKey = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string => {
    const request = ctx.switchToHttp().getRequest<Request>();
    return idempotencyKeyPipe.transform(request.headers['idempotency-key']);
  },
);
