import { z } from 'zod';
import type {
  OpenApiParameter,
  OpenApiSchemaObject,
  OpenApiSchemaOrRef,
} from './openapi.types.js';

type ZodPipeLikeDef = {
  type: 'pipe';
  in: z.ZodType;
  out: z.ZodType;
};

type ZodInternalDef = {
  type?: string;
  in?: unknown;
  out?: unknown;
};

type ZodInternalObject = {
  _zod?: {
    def?: ZodInternalDef;
    traits?: Set<string>;
  };
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasTransformTrait(schema: unknown): boolean {
  if (!isRecord(schema)) return false;
  const traits = (schema as ZodInternalObject)._zod?.traits;
  return traits instanceof Set && traits.has('$ZodTransform');
}

function isValidationPipe(
  schema: unknown,
): schema is { _zod: { def: ZodPipeLikeDef } } {
  if (!isRecord(schema)) return false;
  const def = (schema as ZodInternalObject)._zod?.def;
  if (!def || def.type !== 'pipe') return false;
  if (!def.in || !def.out) return false;
  return !hasTransformTrait(def.in) && !hasTransformTrait(def.out);
}

const STRIPPED_KEYS = new Set(['$schema', '_prefault']);

/**
 * Recursively removes JSON Schema meta-keywords (`$schema`) and internal Zod
 * keywords (`_prefault`) so converted schemas embed cleanly inside OpenAPI 3.1.
 */
export function sanitizeOpenApiSchema<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeOpenApiSchema(item)) as T;
  }

  if (!isRecord(value)) {
    return value;
  }

  const cleaned: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (STRIPPED_KEYS.has(key) || entry === undefined) {
      continue;
    }
    cleaned[key] = sanitizeOpenApiSchema(entry);
  }

  return cleaned as T;
}

function mergeValidationPipeSchema(
  target: Record<string, unknown>,
  outSchema: Record<string, unknown>,
): void {
  const preservedMinLength =
    typeof target.minLength === 'number' ? target.minLength : undefined;
  const preservedMaxLength =
    typeof target.maxLength === 'number' ? target.maxLength : undefined;

  for (const key of Object.keys(target)) {
    delete target[key];
  }

  Object.assign(target, outSchema);

  if (preservedMinLength !== undefined && target.type === 'string') {
    const outMin =
      typeof target.minLength === 'number' ? target.minLength : undefined;
    target.minLength =
      outMin !== undefined
        ? Math.max(preservedMinLength, outMin)
        : preservedMinLength;
  }

  if (preservedMaxLength !== undefined && target.type === 'string') {
    const outMax =
      typeof target.maxLength === 'number' ? target.maxLength : undefined;
    target.maxLength =
      outMax !== undefined
        ? Math.min(preservedMaxLength, outMax)
        : preservedMaxLength;
  }
}

/**
 * Converts any Zod v4 schema to an OpenAPI 3.1 (JSON Schema Draft 2020-12)
 * Schema Object using Zod v4's native `z.toJSONSchema()`.
 *
 * Uses `io: 'input'` so `.transform(...)` and `z.preprocess(...)` schemas
 * produce the wire input shape without throwing, while still preserving
 * downstream constraints on validation pipes like `.trim().toLowerCase().pipe(z.email())`.
 */
export function zodToOpenApiSchema(schema: z.ZodType): OpenApiSchemaObject {
  const raw = z.toJSONSchema(schema, {
    target: 'draft-2020-12',
    io: 'input',
    unrepresentable: 'any',
    override: ({ zodSchema, jsonSchema }) => {
      if (isValidationPipe(zodSchema)) {
        const outSchema = zodToOpenApiSchema(zodSchema._zod.def.out);
        mergeValidationPipeSchema(
          jsonSchema as Record<string, unknown>,
          outSchema,
        );
      }
    },
  });

  return sanitizeOpenApiSchema(raw as OpenApiSchemaObject);
}

/**
 * Expands a Zod object query DTO schema into OpenAPI 3.1 `in: 'query'` parameters.
 */
export function zodObjectToQueryParameters(
  schema: z.ZodType,
  descriptions: Record<string, string> = {},
): OpenApiParameter[] {
  const objectSchema = zodToOpenApiSchema(schema);
  const properties = objectSchema.properties ?? {};
  const requiredSet = new Set(objectSchema.required ?? []);

  return Object.entries(properties).map(([name, propSchema]) => {
    const description =
      descriptions[name] ??
      (!('$ref' in propSchema) && typeof propSchema.description === 'string'
        ? propSchema.description
        : undefined);

    const param: OpenApiParameter = {
      name,
      in: 'query',
      required: requiredSet.has(name),
      schema: propSchema as OpenApiSchemaOrRef,
    };

    if (description) {
      param.description = description;
    }

    return param;
  });
}

export function zodSchemaToPathParameter(
  name: string,
  schema: z.ZodType,
  description: string,
  example?: string,
): OpenApiParameter {
  const param: OpenApiParameter = {
    name,
    in: 'path',
    required: true,
    description,
    schema: zodToOpenApiSchema(schema),
  };

  if (example !== undefined) {
    param.example = example;
  }

  return param;
}

export function zodSchemaToHeaderParameter(
  name: string,
  schema: z.ZodType,
  description: string,
  options: { required?: boolean; example?: string } = {},
): OpenApiParameter {
  const param: OpenApiParameter = {
    name,
    in: 'header',
    required: options.required ?? true,
    description,
    schema: zodToOpenApiSchema(schema),
  };

  if (options.example !== undefined) {
    param.example = options.example;
  }

  return param;
}
