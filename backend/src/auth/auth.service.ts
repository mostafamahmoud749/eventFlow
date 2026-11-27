import { PrismaModule } from './../prisma/prisma.module.js';
import { Injectable } from '@nestjs/common';

@Injectable()
export class AuthService {
  constructor(private readonly prisma : PrismaModule){}


}
