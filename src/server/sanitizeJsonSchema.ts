type JsonValue = string | number | boolean | null | JsonArray | JsonObject;
type JsonArray = Array<JsonValue>;
type JsonObject = { [key: string]: JsonValue };

const DRAFT7_ONLY_KEYS = new Set(['$schema', '$defs', 'definitions', 'examples']);

type RefMaps = {
  $defs?: Record<string, JsonValue>;
  definitions?: Record<string, JsonValue>;
};

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cloneJsonValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function decodeRefPathComponent(component: string): string {
  return component.replaceAll('~1', '/').replaceAll('~0', '~');
}

function resolveLocalRef(ref: string, refMaps: RefMaps): JsonValue | undefined {
  if (!ref.startsWith('#/')) {
    return undefined;
  }

  const parts = ref
    .slice(2)
    .split('/')
    .map((part) => decodeRefPathComponent(part));

  if (parts.length !== 2) {
    return undefined;
  }

  const [root, key] = parts;
  if (root === '$defs') {
    return refMaps.$defs?.[key];
  }
  if (root === 'definitions') {
    return refMaps.definitions?.[key];
  }

  return undefined;
}

function sanitizeNode(value: JsonValue, refMaps: RefMaps): JsonValue {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeNode(item, refMaps));
  }
  if (!isJsonObject(value)) {
    return value;
  }

  let node = value;

  if (typeof node.$ref === 'string') {
    const resolvedRef = resolveLocalRef(node.$ref, refMaps);
    if (resolvedRef !== undefined) {
      const { $ref: _, ...nodeWithoutRef } = node;
      const sanitizedResolved = sanitizeNode(cloneJsonValue(resolvedRef), refMaps);
      if (isJsonObject(sanitizedResolved)) {
        node = { ...sanitizedResolved, ...nodeWithoutRef };
      } else {
        node = nodeWithoutRef;
      }
    }
  }

  for (const [key, rawChild] of Object.entries(node)) {
    if (DRAFT7_ONLY_KEYS.has(key)) {
      delete node[key];
      continue;
    }
    if (rawChild === undefined) continue;
    node[key] = sanitizeNode(rawChild, refMaps);
  }

  if (typeof node.exclusiveMinimum === 'number') {
    node.minimum = node.exclusiveMinimum;
    node.exclusiveMinimum = true;
  }
  if (typeof node.exclusiveMaximum === 'number') {
    node.maximum = node.exclusiveMaximum;
    node.exclusiveMaximum = true;
  }

  if (Array.isArray(node.type) && node.type.includes('null')) {
    const nonNullTypes = node.type.filter((item): item is string => item !== 'null');
    if (nonNullTypes.length === 1) {
      node.type = nonNullTypes[0];
    } else if (nonNullTypes.length > 1) {
      node.type = nonNullTypes;
    } else {
      delete node.type;
    }
    node.nullable = true;
  }

  const unionVariants = node.oneOf ?? node.anyOf;
  if (Array.isArray(unionVariants)) {
    const mergedDescription = [
      typeof node.description === 'string' ? node.description : undefined,
      `Copilot compatibility: accepts one of ${unionVariants.length} schema variants.`,
    ]
      .filter(Boolean)
      .join('\n\n');

    return {
      type: 'object',
      additionalProperties: true,
      description: mergedDescription,
    } satisfies JsonObject;
  }

  return node;
}

export function sanitizeJsonSchemaForOpenApi30<T>(schema: T): T {
  if (schema === null || schema === undefined) {
    return schema;
  }

  const clone = cloneJsonValue(schema);
  if (!isJsonObject(clone)) {
    return clone;
  }

  const refMaps: RefMaps = {
    $defs: isJsonObject(clone.$defs) ? (clone.$defs as Record<string, JsonValue>) : undefined,
    definitions: isJsonObject(clone.definitions)
      ? (clone.definitions as Record<string, JsonValue>)
      : undefined,
  };

  return sanitizeNode(clone, refMaps) as T;
}
