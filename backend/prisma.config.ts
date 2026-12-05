import 'dotenv/config';
import { defineConfig, env } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: './node_modules/.bin/nest build && node dist/prisma/seed.js',
  },
  datasource: {
    url: env('DATABASE_URL'),
  },
});
