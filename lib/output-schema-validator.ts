/**
 * Adapted from oh-my-pi (OMP) `packages/coding-agent/src/tools/jtd-utils.ts`,
 * `jtd-to-json-schema.ts`, and `output-schema-validator.ts` (MIT License).
 * Includes a self-contained, CSP/Webpack-safe pure TS JSON Schema validator.
 */

export type JTDPrimitive =
  | "boolean"
  | "string"
  | "timestamp"
  | "float32"
  | "float64"
  | "int8"
  | "uint8"
  | "int16"
  | "uint16"
  | "int32"
  | "uint32";

export interface JsonSchemaValidationIssue {
  path: Array<string | number>;
  message: string;
}

export interface JsonSchemaValidationResult {
  success: boolean;
  issues: JsonSchemaValidationIssue[];
}

export interface OutputValidator {
  validate(value: unknown): JsonSchemaValidationResult;
  normalize(value: unknown): unknown;
  readonly requiredFields: readonly string[];
}

export interface BuildOutputValidatorResult {
  validator?: OutputValidator;
  jsonSchema?: Record<string, unknown>;
  normalized?: unknown;
  error?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasKey<K extends string>(schema: unknown, key: K): schema is Record<K, unknown> {
  return typeof schema === "object" && schema !== null && key in schema;
}

export function isJTDType(schema: unknown): schema is { type: JTDPrimitive } {
  return hasKey(schema, "type");
}
export function isJTDEnum(schema: unknown): schema is { enum: string[] } {
  return hasKey(schema, "enum") && Array.isArray(schema.enum);
}
export function isJTDElements(schema: unknown): schema is { elements: unknown } {
  return hasKey(schema, "elements");
}
export function isJTDValues(schema: unknown): schema is { values: unknown } {
  return hasKey(schema, "values");
}
export function isJTDProperties(
  schema: unknown,
): schema is { properties?: Record<string, unknown>; optionalProperties?: Record<string, unknown> } {
  return hasKey(schema, "properties") || hasKey(schema, "optionalProperties");
}
export function isJTDDiscriminator(
  schema: unknown,
): schema is { discriminator: string; mapping: Record<string, unknown> } {
  return (
    hasKey(schema, "discriminator")
    && hasKey(schema, "mapping")
    && typeof schema.discriminator === "string"
    && isRecord(schema.mapping)
  );
}
export function isJTDRef(schema: unknown): schema is { ref: string } {
  return hasKey(schema, "ref");
}

const PRIMITIVE_MAP: Record<JTDPrimitive, string> = {
  boolean: "boolean",
  string: "string",
  timestamp: "string",
  float32: "number",
  float64: "number",
  int8: "integer",
  uint8: "integer",
  int16: "integer",
  uint16: "integer",
  int32: "integer",
  uint32: "integer",
};

function isJTDOnlyType(type: unknown): boolean {
  return typeof type === "string" && type !== "boolean" && type !== "string" && Object.hasOwn(PRIMITIVE_MAP, type);
}

function convertSchema(schema: unknown): unknown {
  if (schema === null || typeof schema !== "object") return {};
  const converted = convertSchemaForm(schema);
  return "nullable" in schema && schema.nullable === true ? { anyOf: [converted, { type: "null" }] } : converted;
}

function convertSchemaForm(schema: unknown): unknown {
  if (isJTDEnum(schema)) return { enum: schema.enum };
  if (isJTDElements(schema)) return { type: "array", items: convertSchema(schema.elements) };
  if (isJTDType(schema)) return { type: PRIMITIVE_MAP[schema.type] ?? schema.type };
  if (isJTDValues(schema)) return { type: "object", additionalProperties: convertSchema(schema.values) };
  if (isJTDProperties(schema)) {
    const properties: Record<string, unknown> = {};
    const declared: Record<string, unknown> = { ...schema.properties, ...schema.optionalProperties };
    for (const key in declared) {
      if (Object.hasOwn(declared, key)) properties[key] = convertSchema(declared[key]);
    }
    const required = Object.keys(schema.properties ?? {});
    return { type: "object", properties, additionalProperties: false, ...(required.length > 0 ? { required } : {}) };
  }
  if (isJTDDiscriminator(schema)) {
    const { discriminator } = schema;
    const oneOf = Object.entries(schema.mapping).map(([tag, props]) => {
      const converted = convertSchema(props) as Record<string, unknown>;
      const properties = (converted.properties || {}) as Record<string, unknown>;
      properties[discriminator] = { const: tag };
      const required = ((converted.required as string[]) || []).slice();
      if (!required.includes(discriminator)) required.push(discriminator);
      return { ...converted, properties, required };
    });
    return { oneOf };
  }
  if (isJTDRef(schema)) return { $ref: `#/$defs/${schema.ref}` };
  return {};
}

function everyOwn(record: Record<string, unknown>, test: (value: unknown, key: string) => boolean): boolean {
  for (const key in record) {
    if (Object.hasOwn(record, key) && !test(record[key], key)) return false;
  }
  return true;
}

const isString = (value: unknown): boolean => typeof value === "string";
const isJTDSchemaMap = (map: unknown): boolean => map === undefined || (isRecord(map) && everyOwn(map, isJTDDocument));

const JTD_KEYWORD_VALUES: Record<string, (value: unknown) => boolean> = {
  type: (value) => typeof value === "string" && Object.hasOwn(PRIMITIVE_MAP, value),
  enum: (value) => Array.isArray(value) && value.every(isString),
  ref: isString,
  discriminator: isString,
  nullable: (value) => typeof value === "boolean",
  additionalProperties: (value) => typeof value === "boolean",
  elements: isJTDDocument,
  values: isJTDDocument,
  properties: isJTDSchemaMap,
  optionalProperties: isJTDSchemaMap,
  definitions: isJTDSchemaMap,
  mapping: isJTDSchemaMap,
};
const JTD_VALUE_KEYS = Object.keys(JTD_KEYWORD_VALUES);

function isJTDDocument(schema: unknown): boolean {
  if (!isRecord(schema)) return false;
  for (const key in schema) {
    if (Object.hasOwn(schema, key) && key !== "metadata" && !Object.hasOwn(JTD_KEYWORD_VALUES, key)) return false;
  }
  for (const key of JTD_VALUE_KEYS) {
    if (key in schema && !JTD_KEYWORD_VALUES[key]!(schema[key])) return false;
  }
  return true;
}

export function isJTDSchema(schema: unknown): boolean {
  if (schema === null || typeof schema !== "object") return false;
  const obj = schema as Record<string, unknown>;
  if (["elements", "values", "optionalProperties", "discriminator", "ref"].some((key) => key in obj)) return true;
  if (isJTDOnlyType(obj.type)) return true;
  return "properties" in obj && !("type" in obj) && isJTDDocument(obj);
}

export function jtdToJsonSchema(schema: unknown): unknown {
  return isJTDSchema(schema) ? convertSchema(schema) : schema;
}

export function normalizeSchema(schema: unknown): { normalized?: unknown; error?: string } {
  if (schema === undefined || schema === null) return {};
  if (typeof schema !== "string") return { normalized: schema };
  try {
    return { normalized: JSON.parse(schema) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

function resolvePointer(root: Record<string, unknown>, ref: string): unknown {
  if (!ref.startsWith("#/")) return undefined;
  const parts = ref.slice(2).split("/").map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
  let cur: unknown = root;
  for (const part of parts) {
    if (!isRecord(cur) || !Object.hasOwn(cur, part)) return undefined;
    cur = cur[part];
  }
  return cur;
}

function matchesJsonType(value: unknown, expectedType: string): boolean {
  switch (expectedType) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    case "array":
      return Array.isArray(value);
    case "object":
      return isRecord(value);
    default:
      return true;
  }
}

export function validateJsonSchemaValue(
  schema: unknown,
  value: unknown,
  rootSchema?: Record<string, unknown>,
  path: Array<string | number> = [],
): JsonSchemaValidationResult {
  if (schema === true || schema === undefined) return { success: true, issues: [] };
  if (schema === false) return { success: false, issues: [{ path, message: "schema rejects value" }] };
  if (!isRecord(schema)) return { success: true, issues: [] };

  const root = rootSchema ?? schema;
  const issues: JsonSchemaValidationIssue[] = [];

  if (typeof schema.$ref === "string") {
    const resolved = resolvePointer(root, schema.$ref);
    if (resolved !== undefined) {
      return validateJsonSchemaValue(resolved, value, root, path);
    }
  }

  if (Object.hasOwn(schema, "const")) {
    if (JSON.stringify(value) !== JSON.stringify(schema.const)) {
      issues.push({ path, message: `must equal constant ${JSON.stringify(schema.const)}` });
    }
  }

  if (Array.isArray(schema.enum)) {
    const serialized = JSON.stringify(value);
    if (!schema.enum.some((item) => JSON.stringify(item) === serialized)) {
      issues.push({ path, message: `must be one of ${JSON.stringify(schema.enum)}` });
    }
  }

  if (typeof schema.type === "string") {
    if (!matchesJsonType(value, schema.type)) {
      issues.push({ path, message: `expected type ${schema.type}` });
      return { success: false, issues };
    }
  } else if (Array.isArray(schema.type)) {
    const typeList = schema.type.filter((t): t is string => typeof t === "string");
    if (typeList.length > 0 && !typeList.some((t) => matchesJsonType(value, t))) {
      issues.push({ path, message: `expected type in [${typeList.join(", ")}]` });
      return { success: false, issues };
    }
  }

  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) {
      issues.push({ path, message: `string length must be >= ${schema.minLength}` });
    }
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
      issues.push({ path, message: `string length must be <= ${schema.maxLength}` });
    }
    if (typeof schema.pattern === "string") {
      try {
        if (!new RegExp(schema.pattern).test(value)) {
          issues.push({ path, message: `string must match pattern /${schema.pattern}/` });
        }
      } catch { /* ignore invalid pattern */ }
    }
  }

  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      issues.push({ path, message: `must be >= ${schema.minimum}` });
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      issues.push({ path, message: `must be <= ${schema.maximum}` });
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      issues.push({ path, message: `array length must be >= ${schema.minItems}` });
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      issues.push({ path, message: `array length must be <= ${schema.maxItems}` });
    }
    if (Array.isArray(schema.prefixItems)) {
      for (let i = 0; i < Math.min(value.length, schema.prefixItems.length); i += 1) {
        const res = validateJsonSchemaValue(schema.prefixItems[i], value[i], root, [...path, i]);
        issues.push(...res.issues);
      }
    }
    if (schema.items !== undefined) {
      const start = Array.isArray(schema.prefixItems) ? schema.prefixItems.length : 0;
      for (let i = start; i < value.length; i += 1) {
        const res = validateJsonSchemaValue(schema.items, value[i], root, [...path, i]);
        issues.push(...res.issues);
      }
    }
  }

  if (isRecord(value)) {
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (typeof reqKey === "string" && (!Object.hasOwn(value, reqKey) || value[reqKey] === undefined)) {
          issues.push({ path: [...path, reqKey], message: "missing required property" });
        }
      }
    }
    const props = isRecord(schema.properties) ? schema.properties : undefined;
    if (props) {
      for (const [key, propSchema] of Object.entries(props)) {
        if (Object.hasOwn(value, key) && value[key] !== undefined) {
          const res = validateJsonSchemaValue(propSchema, value[key], root, [...path, key]);
          issues.push(...res.issues);
        }
      }
    }
    if (schema.additionalProperties === false && props) {
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(props, key)) {
          issues.push({ path: [...path, key], message: "unexpected additional property" });
        }
      }
    } else if (isRecord(schema.additionalProperties)) {
      for (const key of Object.keys(value)) {
        if (!props || !Object.hasOwn(props, key)) {
          const res = validateJsonSchemaValue(schema.additionalProperties, value[key], root, [...path, key]);
          issues.push(...res.issues);
        }
      }
    }
  }

  if (Array.isArray(schema.allOf)) {
    for (const branch of schema.allOf) {
      const res = validateJsonSchemaValue(branch, value, root, path);
      issues.push(...res.issues);
    }
  }

  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    const anyPassed = schema.anyOf.some((branch) => validateJsonSchemaValue(branch, value, root, path).success);
    if (!anyPassed) issues.push({ path, message: "value does not match anyOf branches" });
  }

  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    const passCount = schema.oneOf.filter((branch) => validateJsonSchemaValue(branch, value, root, path).success).length;
    if (passCount !== 1) issues.push({ path, message: `value must match exactly one oneOf branch (matched ${passCount})` });
  }

  return { success: issues.length === 0, issues };
}

function normalizeStrictOutput(value: unknown, schema: unknown, root: Record<string, unknown>): unknown {
  if (!isRecord(schema)) return value;
  if (Array.isArray(schema.anyOf) && schema.anyOf.length === 2) {
    const [first, second] = schema.anyOf;
    if (isRecord(first) && first.type === "null") return normalizeStrictOutput(value, second, root);
    if (isRecord(second) && second.type === "null") return normalizeStrictOutput(value, first, root);
  }
  if (Array.isArray(value) && schema.items !== undefined) {
    return value.map((item) => normalizeStrictOutput(item, schema.items, root));
  }
  if (!isRecord(value) || !isRecord(schema.properties)) return value;

  let copy: Record<string, unknown> | undefined;
  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const [key, propSchema] of Object.entries(schema.properties)) {
    if (!Object.hasOwn(value, key)) continue;
    if (value[key] === null && !required.includes(key) && !validateJsonSchemaValue(propSchema, null, root).success) {
      copy ??= { ...value };
      delete copy[key];
      continue;
    }
    const nextProp = normalizeStrictOutput(value[key], propSchema, root);
    if (nextProp !== value[key]) {
      copy ??= { ...value };
      copy[key] = nextProp;
    }
  }
  return copy ?? value;
}

export function extractRequiredFields(jsonSchema: unknown): string[] {
  const required = isRecord(jsonSchema) ? jsonSchema.required : undefined;
  return Array.isArray(required) ? required.filter((k): k is string => typeof k === "string") : [];
}

export function buildOutputValidator(schema: unknown): BuildOutputValidatorResult {
  const { normalized, error } = normalizeSchema(schema);
  if (error) return { error, normalized };
  if (normalized === undefined) return {};
  const jsonSchema = jtdToJsonSchema(normalized);
  if (jsonSchema === true) return { normalized };
  if (jsonSchema === false) return { error: "boolean false schema rejects all outputs", normalized };
  if (!isRecord(jsonSchema)) return { error: "invalid JSON schema", normalized };

  const requiredFields = extractRequiredFields(jsonSchema);
  return {
    normalized,
    jsonSchema,
    validator: {
      requiredFields,
      validate: (value) => validateJsonSchemaValue(jsonSchema, value, jsonSchema),
      normalize: (value) => normalizeStrictOutput(value, jsonSchema, jsonSchema),
    },
  };
}

export function formatAllValidationIssues(issues: ReadonlyArray<JsonSchemaValidationIssue> | undefined): string {
  if (!issues || issues.length === 0) return "Unknown schema validation error.";
  return issues
    .slice(0, 8)
    .map((issue) => `${issue.path.length === 0 ? "" : `${issue.path.map(String).join("/")}: `}${issue.message}`)
    .join("; ");
}

export function summarizeValidationFailure(
  result: JsonSchemaValidationResult,
  value: unknown,
  requiredFields: readonly string[],
): { message: string; missingRequired: string[] } {
  if (result.success) return { message: "", missingRequired: [] };
  const missingRequired =
    value === null || value === undefined
      ? [...requiredFields]
      : isRecord(value)
        ? requiredFields.filter((key) => !(key in value) || value[key] === undefined)
        : [];
  return {
    message: formatAllValidationIssues(result.issues),
    missingRequired,
  };
}

/** Extract JSON object/array from assistant text (supports fenced ```json``` or raw JSON tail/body). */
export function extractJsonCandidateFromText(text: string): { found: boolean; parsed?: unknown; parseError?: string } {
  const trimmed = text.trim();
  if (!trimmed) return { found: false, parseError: "输出为空" };

  const fenceMatch = /```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```/i.exec(trimmed);
  if (fenceMatch?.[1]) {
    try {
      return { found: true, parsed: JSON.parse(fenceMatch[1].trim()) };
    } catch (err) {
      return { found: false, parseError: err instanceof Error ? err.message : String(err) };
    }
  }

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return { found: true, parsed: JSON.parse(trimmed) };
    } catch (err) {
      return { found: false, parseError: err instanceof Error ? err.message : String(err) };
    }
  }

  const firstObj = trimmed.indexOf("{");
  const lastObj = trimmed.lastIndexOf("}");
  if (firstObj >= 0 && lastObj > firstObj) {
    try {
      return { found: true, parsed: JSON.parse(trimmed.slice(firstObj, lastObj + 1)) };
    } catch { /* fall through */ }
  }

  const firstArr = trimmed.indexOf("[");
  const lastArr = trimmed.lastIndexOf("]");
  if (firstArr >= 0 && lastArr > firstArr) {
    try {
      return { found: true, parsed: JSON.parse(trimmed.slice(firstArr, lastArr + 1)) };
    } catch (err) {
      return { found: false, parseError: err instanceof Error ? err.message : String(err) };
    }
  }

  return { found: false, parseError: "未能从输出中解析出 JSON 对象或数组" };
}
