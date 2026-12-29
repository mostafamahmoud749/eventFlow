export interface IdempotencyExecuteParams {
  userId: string;
  key: string;
  endpoint: string;
  payload: unknown;
  statusCode: number;
}

export interface IdempotencyResult<T> {
  data: T;
  statusCode: number;
  replayed: boolean;
}

export type ClaimResult<T> =
  | { replayed: true; result: IdempotencyResult<T> }
  | { replayed: false; id: string; lockedUntil: Date };
