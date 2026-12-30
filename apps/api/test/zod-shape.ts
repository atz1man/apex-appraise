/**
 * How a schema is taken apart, in ONE place.
 *
 * Three sweeps walk the router's real zod inputs rather than a hand-kept list:
 * `isolation-sweep` (does every procedure refuse another firm's ids), its own
 * id-field audit, `lost-update-sweep` (does a held-row update take a stamp or
 * write only what it was given) and `deal-details` (is a figure the engine owns
 * absent from the contract). Each of them read zod's INTERNALS to do it, and
 * zod 4 renamed every one: `_def.typeName === 'ZodObject'` is `_def.type ===
 * 'object'`, `_def.shape()` is an object rather than a function, `ZodEffects`
 * with its `_def.schema` is a `pipe` with `_def.in`, and an array's element
 * moved from `_def.type` — which now holds the KIND — to `_def.element`.
 *
 * That last one is why this is a module and not four local edits: under zod 4 a
 * walker still reading `def.type` for an array's element gets the string
 * `'array'`, which is not a schema, has no `_def`, and so walks no further. It
 * does not throw. It silently stops descending, and a sweep that stops
 * descending reports that it found nothing wrong. Every one of these sweeps is
 * load-bearing — `isolation-sweep` is the whole proof that one firm cannot name
 * another's rows — so the failure mode to design against is not an error, it is
 * a green run over an empty walk. The sweeps keep their own floors for that
 * (>400 calls swept, >40 procedures naming a row); this file keeps the
 * knowledge those floors are measuring, so there is one thing to correct the
 * next time zod moves it rather than four.
 *
 * `prefault` is in `INNER` beside `default` deliberately. It is new in zod 4 and
 * it is what `.default({})` used to mean: zod 4's `.default()` SHORT-CIRCUITS,
 * handing back the literal default without parsing it, where `.prefault()`
 * parses it and so still fills in the inner fields' own defaults. A walker that
 * knew only `default` would treat a prefaulted object as a leaf and never see
 * the fields inside it.
 */
import type { z } from 'zod';

type Def = Record<string, any>;
const def = (schema: unknown): Def => ((schema as { _def?: Def })?._def ?? {}) as Def;

/** 'string' | 'object' | 'optional' | 'array' | 'pipe' | … — zod 4's own word for the node. */
export const kindOf = (schema: unknown): string => String(def(schema).type ?? '');

/** the schemas that wrap exactly one other: unwrap to reach what they are about. */
const INNER = new Set(['optional', 'nullable', 'default', 'prefault', 'readonly', 'nonoptional', 'catch', 'lazy']);
export const wraps = (schema: unknown): boolean => INNER.has(kindOf(schema));

/**
 * What a wrapper wraps, or what a pipe takes IN. A pipe's input side is the half
 * a caller has to satisfy — `.transform()` builds one, and the transform's output
 * is not something anybody sends.
 */
export function innerOf(schema: unknown): z.ZodTypeAny | undefined {
  const d = def(schema);
  if (wraps(schema)) return d.innerType as z.ZodTypeAny | undefined;
  if (kindOf(schema) === 'pipe') return d.in as z.ZodTypeAny | undefined;
  return undefined;
}

/** an object's fields, or {} for anything else. */
export function shapeOf(schema: unknown): Record<string, z.ZodTypeAny> {
  if (kindOf(schema) !== 'object') return {};
  return (def(schema).shape ?? {}) as Record<string, z.ZodTypeAny>;
}

/** an array's element — `_def.element`, NOT `_def.type`, which now holds the kind. */
export const elementOf = (schema: unknown): z.ZodTypeAny | undefined =>
  kindOf(schema) === 'array' ? (def(schema).element as z.ZodTypeAny | undefined) : undefined;

/** a union's members. */
export const optionsOf = (schema: unknown): z.ZodTypeAny[] =>
  kindOf(schema) === 'union' ? ((def(schema).options ?? []) as z.ZodTypeAny[]) : [];

/** a record's value schema (its keys are not row-shaped here). */
export const valueTypeOf = (schema: unknown): z.ZodTypeAny | undefined =>
  kindOf(schema) === 'record' ? (def(schema).valueType as z.ZodTypeAny | undefined) : undefined;

/**
 * How many entries an array demands. Checks moved out of `_def.minLength.value`
 * into the `checks` list, where each carries its rule under `_zod.def`.
 */
export function minLengthOf(schema: unknown): number {
  const checks = (def(schema).checks ?? []) as Array<{ _zod?: { def?: { check?: string; minimum?: number } } }>;
  for (const c of checks) {
    const rule = c?._zod?.def;
    if (rule?.check === 'min_length' && typeof rule.minimum === 'number') return rule.minimum;
  }
  return 0;
}

/** the value a `default`/`prefault` carries, for a walker that wants to stop there. */
export const defaultValueOf = (schema: unknown): unknown => def(schema).defaultValue;

/**
 * The leaf rules a sampler has to satisfy, which moved too. Every check now sits
 * in one `checks` list under `_zod.def`, keyed by a `check` name, where zod 3
 * had a `kind` per check and a named refinement of its own: `.email()` was
 * `{ kind: 'email' }` and is now `{ check: 'string_format', format: 'email' }`,
 * and a number's `.min()` was `{ kind: 'min', value }` and is now
 * `{ check: 'greater_than', value }`.
 */
const rules = (schema: unknown): Array<Record<string, any>> =>
  ((def(schema).checks ?? []) as Array<{ _zod?: { def?: Record<string, any> } }>)
    .map((c) => c?._zod?.def ?? {});

/** 'email' | 'url' | 'uuid' | … for a string that must look like one, else ''. */
export const formatOf = (schema: unknown): string =>
  String(rules(schema).find((r) => r.check === 'string_format')?.format ?? '');

/** a number's inclusive bound, or undefined where it has none. */
export function boundOf(schema: unknown, end: 'min' | 'max'): number | undefined {
  const check = end === 'min' ? 'greater_than' : 'less_than';
  const v = rules(schema).find((r) => r.check === check)?.value;
  return typeof v === 'number' ? v : undefined;
}

/** an enum's members (`_def.entries` is now a value→value object, not an array). */
export const enumValuesOf = (schema: unknown): unknown[] => Object.values(def(schema).entries ?? {});

/** a literal's value (`_def.values` is now a list, since a literal may name several). */
export const literalValueOf = (schema: unknown): unknown => (def(schema).values ?? [])[0];
