/**
 * The schema walker, over schemas planted for it.
 *
 * `zod-shape.ts` exists because three load-bearing sweeps read zod's internals
 * and zod 4 renamed all of them. The hazard it was written against is not an
 * error: a walker that no longer recognises a node does not throw, it stops
 * descending — and a sweep that stops descending reports that it found nothing
 * wrong. Each of those sweeps keeps a floor for that (`isolation-sweep` fails
 * unless it swept more than 400 calls and found more than 40 procedures naming a
 * row), and those floors are what prove the real walk is live. This file proves
 * the PIECES, including the two the floors cannot see: a node kind that no
 * sweep's own fixtures happen to contain, and a wrapper nested inside another.
 *
 * It asserts the accessors against schemas built here rather than against
 * literal `_def` contents, so it keeps being a test of what the helper reads
 * rather than a copy of the version of zod that was installed when it was
 * written.
 */
import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import {
  kindOf, wraps, innerOf, shapeOf, elementOf, optionsOf, valueTypeOf,
  minLengthOf, formatOf, boundOf, enumValuesOf, literalValueOf, defaultValueOf,
} from './zod-shape.js';

describe('the kind of a node', () => {
  it('names every shape the router actually builds', () => {
    expect(kindOf(z.string())).toBe('string');
    expect(kindOf(z.number())).toBe('number');
    expect(kindOf(z.boolean())).toBe('boolean');
    expect(kindOf(z.object({}))).toBe('object');
    expect(kindOf(z.array(z.string()))).toBe('array');
    expect(kindOf(z.enum(['a', 'b']))).toBe('enum');
    expect(kindOf(z.literal('x'))).toBe('literal');
    expect(kindOf(z.union([z.string(), z.number()]))).toBe('union');
    expect(kindOf(z.record(z.string(), z.string()))).toBe('record');
    expect(kindOf(z.unknown())).toBe('unknown');
    expect(kindOf(z.string().optional())).toBe('optional');
    expect(kindOf(z.string().nullable())).toBe('nullable');
    expect(kindOf(z.string().default('x'))).toBe('default');
    expect(kindOf(z.object({}).prefault({}))).toBe('prefault');
    expect(kindOf(z.string().transform((v) => v))).toBe('pipe');
  });

  it('answers an empty string for something that is not a schema, rather than throwing', () => {
    // a walker that reads `_def.type` off an array's element under zod 4 gets the
    // STRING 'array'. It must terminate there, not crash and not descend.
    expect(kindOf('array')).toBe('');
    expect(kindOf(undefined)).toBe('');
    expect(kindOf(null)).toBe('');
    expect(kindOf({})).toBe('');
  });

  it('is unmoved by a refinement, which zod 4 keeps on the node instead of wrapping it', () => {
    // zod 3 wrapped `.refine()` in ZodEffects; zod 4 leaves the node its own kind.
    // A walker that unwrapped refinements must not now treat the string as a wrapper.
    expect(kindOf(z.string().refine(() => true))).toBe('string');
    expect(wraps(z.string().refine(() => true))).toBe(false);
    expect(innerOf(z.string().refine(() => true))).toBeUndefined();
  });
});

describe('unwrapping', () => {
  it('reaches through each wrapper to what it is about', () => {
    expect(kindOf(innerOf(z.number().optional()))).toBe('number');
    expect(kindOf(innerOf(z.number().nullable()))).toBe('number');
    expect(kindOf(innerOf(z.number().default(1)))).toBe('number');
    expect(kindOf(innerOf(z.object({}).prefault({})))).toBe('object');
  });

  it("takes a pipe's INPUT side, since the output is not what a caller sends", () => {
    const piped = z.string().transform((v) => v.length);
    expect(kindOf(innerOf(piped))).toBe('string');
  });

  it('nests, so an optional default still reaches the leaf', () => {
    // the shape `heldFields` meets on a patch member, and the one a single
    // unwrap would stop short of
    const nested = z.string().default('x').optional();
    expect(kindOf(innerOf(nested))).toBe('default');
    expect(kindOf(innerOf(innerOf(nested)))).toBe('string');
  });

  it('says nothing wraps a leaf or a container', () => {
    for (const s of [z.string(), z.object({ a: z.string() }), z.array(z.string())]) {
      expect(wraps(s)).toBe(false);
      expect(innerOf(s)).toBeUndefined();
    }
  });
});

describe('containers', () => {
  it('reads an object’s fields, and nothing else’s', () => {
    expect(Object.keys(shapeOf(z.object({ a: z.string(), b: z.number() })))).toEqual(['a', 'b']);
    expect(shapeOf(z.string())).toEqual({});
    expect(shapeOf(z.array(z.object({ a: z.string() })))).toEqual({});
  });

  it('reads an array’s element from `element`, not from `type`', () => {
    // THE regression this module was written for: under zod 4 `_def.type` on an
    // array is the string 'array'. Reading the element from it walks no further.
    expect(kindOf(elementOf(z.array(z.number())))).toBe('number');
    expect(elementOf(z.string())).toBeUndefined();
  });

  it('reads a union’s members and a record’s value schema', () => {
    expect(optionsOf(z.union([z.string(), z.number()])).map(kindOf)).toEqual(['string', 'number']);
    expect(optionsOf(z.string())).toEqual([]);
    expect(kindOf(valueTypeOf(z.record(z.string(), z.boolean())))).toBe('boolean');
    expect(kindOf(valueTypeOf(z.partialRecord(z.enum(['a']), z.number())))).toBe('number');
    expect(valueTypeOf(z.string())).toBeUndefined();
  });
});

describe('the leaf rules a sampler has to satisfy', () => {
  it('finds a string’s declared format', () => {
    expect(formatOf(z.string().email())).toBe('email');
    expect(formatOf(z.string().url())).toBe('url');
    expect(formatOf(z.string().uuid())).toBe('uuid');
    expect(formatOf(z.string())).toBe('');
    expect(formatOf(z.string().min(3))).toBe('');
  });

  it('finds a minimum length on a string and on an array', () => {
    expect(minLengthOf(z.string().min(4))).toBe(4);
    expect(minLengthOf(z.array(z.string()).min(2))).toBe(2);
    expect(minLengthOf(z.string())).toBe(0);
    expect(minLengthOf(z.array(z.string()))).toBe(0);
  });

  it('finds a number’s bounds, which zod 4 renamed to greater_than/less_than', () => {
    expect(boundOf(z.number().min(3), 'min')).toBe(3);
    expect(boundOf(z.number().max(9), 'max')).toBe(9);
    expect(boundOf(z.number().int().min(1).max(200), 'min')).toBe(1);
    expect(boundOf(z.number().int().min(1).max(200), 'max')).toBe(200);
    expect(boundOf(z.number(), 'min')).toBeUndefined();
    expect(boundOf(z.number().min(3), 'max')).toBeUndefined();
  });

  it('reads an enum’s members out of an entries OBJECT and a literal out of a list', () => {
    // both changed container type in zod 4: entries is value→value, not an array,
    // and a literal may now name several values.
    expect(enumValuesOf(z.enum(['a', 'b']))).toEqual(['a', 'b']);
    expect(enumValuesOf(z.string())).toEqual([]);
    expect(literalValueOf(z.literal('x'))).toBe('x');
    expect(literalValueOf(z.literal(7))).toBe(7);
  });

  it('reads the value a default carries', () => {
    expect(defaultValueOf(z.string().default('x'))).toBe('x');
    expect(defaultValueOf(z.object({ l: z.number().default(1) }).prefault({}))).toEqual({});
    expect(defaultValueOf(z.string())).toBeUndefined();
  });
});

/**
 * The distinction the whole migration turned on, asserted as behaviour rather
 * than as internals — it is why `prefault` sits beside `default` in this module
 * and in `lost-update-sweep`'s `hasDefault`.
 */
describe('default versus prefault', () => {
  it('shows that a zod 4 default does NOT parse what it hands back', () => {
    const d = z.object({ limit: z.number().default(50) }).default({} as never);
    expect(d.parse(undefined)).toEqual({});
  });

  it('shows that prefault does, which is what `.default({})` used to mean', () => {
    const p = z.object({ limit: z.number().default(50) }).prefault({});
    expect(p.parse(undefined)).toEqual({ limit: 50 });
  });
});

/**
 * Finds what it is meant to find.
 *
 * A module of accessors passes its own tests whatever it returns for a node it
 * does not know, so this is the case that fails if the file is reverted to
 * reading zod 3's names: every accessor answers empty, and a walker built on it
 * descends nowhere.
 */
describe('a walker built on it reaches the bottom of a real input', () => {
  const walk = (schema: unknown, seen: string[] = []): string[] => {
    const kind = kindOf(schema);
    if (!kind) return seen;
    seen.push(kind);
    for (const [, v] of Object.entries(shapeOf(schema))) walk(v, seen);
    const inner = innerOf(schema);
    if (inner) walk(inner, seen);
    const el = elementOf(schema);
    if (el) walk(el, seen);
    optionsOf(schema).forEach((o) => walk(o, seen));
    const val = valueTypeOf(schema);
    if (val) walk(val, seen);
    return seen;
  };

  it('visits every node of a schema shaped like the router’s own', () => {
    const input = z.object({
      dealId: z.string().min(1),
      patch: z.object({ name: z.string().optional(), units: z.array(z.object({ id: z.string() })).min(1) }),
      mode: z.union([z.literal('draft'), z.enum(['a', 'b'])]),
      meta: z.record(z.string(), z.unknown()).optional(),
      limit: z.number().int().min(1).default(25),
    });
    const kinds = walk(input);
    for (const expected of ['object', 'string', 'array', 'union', 'literal', 'enum', 'record', 'unknown', 'optional', 'default', 'number']) {
      expect(kinds, `never reached a ${expected}`).toContain(expected);
    }
    // the deepest leaf is a unit's id, four containers down
    expect(kinds.length).toBeGreaterThan(14);
  });
});
