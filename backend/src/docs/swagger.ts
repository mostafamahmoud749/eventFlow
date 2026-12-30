import type { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  Router,
  type Express,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import helmet from 'helmet';
import {
  generateHTML,
  serveFiles,
  type SwaggerUiOptions,
} from 'swagger-ui-express';
import type { Env } from '../config/env.schema.js';
import { buildOpenApiDocument } from './openapi-document.js';
import type { OpenApiDocument } from './openapi.types.js';

export const DOCS_PATH = '/docs';
export const DOCS_JSON_PATH = '/docs-json';

export interface HelmetMiddlewareOptions {
  swaggerEnabled?: boolean;
  docsPath?: string;
}

export interface SetupSwaggerOptions {
  enabled?: boolean;
  docsPath?: string;
  jsonPath?: string;
  serverUrl?: string;
}

export interface SetupSwaggerResult {
  enabled: boolean;
  docsPath: string;
  jsonPath: string;
  document?: OpenApiDocument;
}

function normalizePath(path: string): string {
  if (!path.startsWith('/')) {
    return `/${path}`;
  }
  return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
}

function isSwaggerUiPath(requestPath: string, docsPath: string): boolean {
  return requestPath === docsPath || requestPath.startsWith(`${docsPath}/`);
}

/**
 * Returns a Helmet middleware that enforces strict default `helmet()` headers
 * (including strict CSP) on all API routes, while applying a Swagger-UI-compatible
 * Content-Security-Policy strictly to `/docs` routes when Swagger UI is enabled.
 */
export function createHelmetMiddleware(
  options: HelmetMiddlewareOptions = {},
): RequestHandler {
  const strictHelmet = helmet();
  if (!options.swaggerEnabled) {
    return strictHelmet;
  }

  const docsPath = normalizePath(options.docsPath ?? DOCS_PATH);
  const docsHelmet = helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'self'"],
        upgradeInsecureRequests: null,
      },
    },
  });

  return (req: Request, res: Response, next: NextFunction): void => {
    if (isSwaggerUiPath(req.path, docsPath)) {
      docsHelmet(req, res, next);
      return;
    }
    strictHelmet(req, res, next);
  };
}

function rewriteSwaggerAssetPaths(html: string, docsPath: string): string {
  return html
    .replaceAll('href="./', `href="${docsPath}/`)
    .replaceAll('src="./', `src="${docsPath}/`);
}

/**
 * Mounts interactive Swagger UI at `GET /docs` and raw OpenAPI 3.1 JSON at
 * `GET /docs-json` when `SWAGGER_ENABLED` is true.
 */
export function setupSwagger(
  app: NestExpressApplication,
  config: ConfigService<Env, true>,
  options: SetupSwaggerOptions = {},
): SetupSwaggerResult {
  const docsPath = normalizePath(options.docsPath ?? DOCS_PATH);
  const jsonPath = normalizePath(options.jsonPath ?? DOCS_JSON_PATH);
  const enabled =
    options.enabled ?? config.get('SWAGGER_ENABLED', { infer: true });

  if (!enabled) {
    return { enabled: false, docsPath, jsonPath };
  }

  const port = config.get('PORT', { infer: true });
  const document = buildOpenApiDocument({
    port,
    serverUrl: options.serverUrl,
  });

  const uiOptions: SwaggerUiOptions = {
    customSiteTitle: 'EventFlow API Docs',
    swaggerUrl: jsonPath,
    swaggerOptions: {
      persistAuthorization: true,
      displayRequestDuration: true,
      docExpansion: 'list',
      filter: true,
      validatorUrl: null,
    },
  };

  const renderedHtml = rewriteSwaggerAssetPaths(
    generateHTML(document, uiOptions),
    docsPath,
  );

  const expressApp: Express = app.getHttpAdapter().getInstance();

  expressApp.get(jsonPath, (_req: Request, res: Response) => {
    res.type('application/json').status(200).json(document);
  });

  const docsRouter = Router();
  docsRouter.get('/', (_req: Request, res: Response) => {
    res.type('text/html; charset=utf-8').status(200).send(renderedHtml);
  });
  docsRouter.use(...serveFiles(document, uiOptions));

  expressApp.use(docsPath, docsRouter);

  return {
    enabled: true,
    docsPath,
    jsonPath,
    document,
  };
}
