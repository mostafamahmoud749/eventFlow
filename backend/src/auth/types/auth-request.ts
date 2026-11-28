import { Request } from 'express';
import { JwtPayload } from './jwt-payload.js';

export interface AuthenticatedRequest extends Request {
  user?: JwtPayload;
}
