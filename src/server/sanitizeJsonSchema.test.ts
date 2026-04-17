import { toJsonSchemaCompat } from '@modelcontextprotocol/sdk/server/zod-json-schema-compat.js';
import { normalizeObjectSchema } from '@modelcontextprotocol/sdk/server/zod-compat.js';

import { testProductVersion } from '../testShared.js';
import { toolFactories } from '../tools/tools.js';
import { Provider } from '../utils/provider.js';
import { sanitizeJsonSchemaForOpenApi30 } from './sanitizeJsonSchema.js';

function getAllValues(value: unknown): Array<unknown> {
  if (Array.isArray(value)) {
    return value.flatMap((item) => [item, ...getAllValues(item)]);
  }
  if (value && typeof value === 'object') {
    return Object.values(value).flatMap((item) => [item, ...getAllValues(item)]);
  }
  return [];
}

function hasSchemaKeyword(value: unknown, keyword: string): boolean {
  if (Array.isArray(value)) {
    return value.some((item) => hasSchemaKeyword(item, keyword));
  }
  if (!value || typeof value !== 'object') {
    return false;
  }

  const record = value as Record<string, unknown>;
  if (keyword in record) {
    return true;
  }

  return Object.values(record).some((item) => hasSchemaKeyword(item, keyword));
}

describe('sanitizeJsonSchemaForOpenApi30', () => {
  it('converts numeric exclusiveMinimum/exclusiveMaximum to OpenAPI 3.0 style', () => {
    const result = sanitizeJsonSchemaForOpenApi30({
      type: 'object',
      properties: {
        age: { type: 'number', exclusiveMinimum: 0 },
        score: { type: 'number', exclusiveMaximum: 100 },
      },
    });

    expect(result).toEqual({
      type: 'object',
      properties: {
        age: { type: 'number', minimum: 0, exclusiveMinimum: true },
        score: { type: 'number', maximum: 100, exclusiveMaximum: true },
      },
    });
  });

  it('converts nullable union type arrays into nullable=true', () => {
    const result = sanitizeJsonSchemaForOpenApi30({
      type: 'object',
      properties: {
        text: { type: ['string', 'null'] },
      },
    });

    expect(result).toEqual({
      type: 'object',
      properties: {
        text: { type: 'string', nullable: true },
      },
    });
  });

  it('inlines local refs and strips draft-7 keys', () => {
    const result = sanitizeJsonSchemaForOpenApi30({
      $schema: 'http://json-schema.org/draft-07/schema#',
      $defs: {
        PositiveInt: { type: 'integer', exclusiveMinimum: 0 },
      },
      type: 'object',
      properties: {
        limit: { $ref: '#/$defs/PositiveInt' },
      },
    });

    expect(result).toEqual({
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 0, exclusiveMinimum: true },
      },
    });
  });

  it('flattens oneOf and anyOf nodes to permissive objects', () => {
    const result = sanitizeJsonSchemaForOpenApi30({
      type: 'object',
      properties: {
        payload: {
          description: 'Union payload',
          oneOf: [{ type: 'string' }, { type: 'number' }],
        },
      },
    });

    expect(result).toEqual({
      type: 'object',
      properties: {
        payload: {
          type: 'object',
          additionalProperties: true,
          description:
            'Union payload\n\nCopilot compatibility: accepts one of 2 schema variants.',
        },
      },
    });
  });

  it('keeps rendered tool input schemas compatible and stable', async () => {
    const fakeServer = {} as never;
    const renderedEntries = await Promise.all(
      toolFactories.map(async (toolFactory) => {
        const tool = toolFactory(fakeServer, testProductVersion);
        const paramsSchema = await Provider.from(tool.paramsSchema);
        const normalized = normalizeObjectSchema(paramsSchema);
        const schema = normalized
          ? toJsonSchemaCompat(normalized, { strictUnions: true, pipeStrategy: 'input' })
          : { type: 'object' };
        return [tool.name, sanitizeJsonSchemaForOpenApi30(schema)];
      }),
    );
    const rendered = Object.fromEntries(renderedEntries);

    expect(hasSchemaKeyword(rendered, 'oneOf')).toBe(false);
    expect(hasSchemaKeyword(rendered, 'anyOf')).toBe(false);
    expect(hasSchemaKeyword(rendered, '$defs')).toBe(false);
    expect(hasSchemaKeyword(rendered, 'definitions')).toBe(false);

    const allValues = getAllValues(rendered);
    const hasNumericExclusiveBounds = allValues.some((value) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
      const record = value as Record<string, unknown>;
      return (
        typeof record.exclusiveMinimum === 'number' ||
        typeof record.exclusiveMaximum === 'number'
      );
    });

    expect(hasNumericExclusiveBounds).toBe(false);
    expect(rendered).toMatchSnapshot();
  });
});
