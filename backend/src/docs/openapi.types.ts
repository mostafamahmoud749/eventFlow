export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
export interface JsonObject {
  [key: string]: JsonValue;
}

export interface OpenApiReference {
  $ref: string;
  summary?: string;
  description?: string;
}

export interface OpenApiSchemaObject {
  type?: string | string[];
  format?: string;
  title?: string;
  description?: string;
  default?: unknown;
  const?: unknown;
  enum?: unknown[];
  example?: unknown;
  examples?: unknown[];
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  multipleOf?: number;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  items?: OpenApiSchemaOrRef | boolean;
  prefixItems?: OpenApiSchemaOrRef[];
  properties?: Record<string, OpenApiSchemaOrRef>;
  required?: string[];
  additionalProperties?: boolean | OpenApiSchemaOrRef;
  propertyNames?: OpenApiSchemaOrRef;
  patternProperties?: Record<string, OpenApiSchemaOrRef>;
  allOf?: OpenApiSchemaOrRef[];
  anyOf?: OpenApiSchemaOrRef[];
  oneOf?: OpenApiSchemaOrRef[];
  not?: OpenApiSchemaOrRef;
  readOnly?: boolean;
  writeOnly?: boolean;
  deprecated?: boolean;
  contentEncoding?: string;
  contentMediaType?: string;
  $defs?: Record<string, OpenApiSchemaOrRef>;
  [key: string]: unknown;
}

export type OpenApiSchemaOrRef = OpenApiSchemaObject | OpenApiReference;

export interface OpenApiExample {
  summary?: string;
  description?: string;
  value?: unknown;
}

export interface OpenApiMediaType {
  schema?: OpenApiSchemaOrRef;
  example?: unknown;
  examples?: Record<string, OpenApiExample | OpenApiReference>;
}

export interface OpenApiHeader {
  description?: string;
  required?: boolean;
  deprecated?: boolean;
  schema?: OpenApiSchemaOrRef;
  example?: unknown;
}

export interface OpenApiParameter {
  name: string;
  in: 'query' | 'header' | 'path' | 'cookie';
  description?: string;
  required?: boolean;
  deprecated?: boolean;
  schema?: OpenApiSchemaOrRef;
  example?: unknown;
}

export interface OpenApiRequestBody {
  description?: string;
  required?: boolean;
  content: Record<string, OpenApiMediaType>;
}

export interface OpenApiResponse {
  description: string;
  headers?: Record<string, OpenApiHeader | OpenApiReference>;
  content?: Record<string, OpenApiMediaType>;
}

export type OpenApiSecurityRequirement = Record<string, string[]>;

export interface OpenApiOperation {
  operationId: string;
  summary: string;
  description?: string;
  tags: string[];
  security?: OpenApiSecurityRequirement[];
  parameters?: Array<OpenApiParameter | OpenApiReference>;
  requestBody?: OpenApiRequestBody | OpenApiReference;
  responses: Record<string, OpenApiResponse | OpenApiReference>;
  deprecated?: boolean;
}

export type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';

export type OpenApiPathItem = Partial<Record<HttpMethod, OpenApiOperation>> & {
  summary?: string;
  description?: string;
  parameters?: Array<OpenApiParameter | OpenApiReference>;
};

export interface OpenApiSecurityScheme {
  type: 'http' | 'apiKey' | 'oauth2' | 'openIdConnect';
  description?: string;
  scheme?: string;
  bearerFormat?: string;
  name?: string;
  in?: 'query' | 'header' | 'cookie';
}

export interface OpenApiTag {
  name: string;
  description?: string;
}

export interface OpenApiServer {
  url: string;
  description?: string;
}

export interface OpenApiInfo {
  title: string;
  version: string;
  description?: string;
}

export interface OpenApiComponents {
  schemas?: Record<string, OpenApiSchemaObject>;
  responses?: Record<string, OpenApiResponse>;
  parameters?: Record<string, OpenApiParameter>;
  headers?: Record<string, OpenApiHeader>;
  securitySchemes?: Record<string, OpenApiSecurityScheme>;
}

export interface OpenApiDocument {
  openapi: '3.1.0';
  jsonSchemaDialect?: string;
  info: OpenApiInfo;
  servers?: OpenApiServer[];
  tags?: OpenApiTag[];
  paths: Record<string, OpenApiPathItem>;
  components: OpenApiComponents;
}
