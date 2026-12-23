/**
 * The part of JSON Schema the chain event schema copy uses: type, const, enum, pattern, minLength,
 * maxLength, minimum, minItems, items, required, properties and anyOf. Anything else in a schema
 * is refused, so a schema that grows past this subset fails loudly instead of passing unchecked.
 */
type Schema = Record<string, unknown>;

const KNOWN = new Set([
  "$schema",
  "$id",
  "title",
  "description",
  "type",
  "const",
  "enum",
  "pattern",
  "minLength",
  "maxLength",
  "minimum",
  "minItems",
  "items",
  "required",
  "properties",
  "anyOf",
  "additionalProperties",
]);

const typeOf = (value: unknown) =>
  value === null
    ? "null"
    : Array.isArray(value)
      ? "array"
      : Number.isInteger(value)
        ? "integer"
        : typeof value;

const fits = (value: unknown, type: string) =>
  typeOf(value) === type || (type === "number" && typeof value === "number");

/** Every way the value breaks the schema, as "path: reason"; empty when it is valid. */
export function validate(schema: Schema, value: unknown, path = "$"): string[] {
  for (const key of Object.keys(schema)) {
    if (!KNOWN.has(key)) throw new Error(`${path}: schema keyword ${key} is not supported`);
  }
  if (schema.additionalProperties !== undefined && schema.additionalProperties !== true) {
    throw new Error(`${path}: only additionalProperties true is supported`);
  }
  const errors: string[] = [];
  if (typeof schema.type === "string" && !fits(value, schema.type)) {
    return [`${path}: is not ${schema.type}`];
  }
  if ("const" in schema && JSON.stringify(value) !== JSON.stringify(schema.const)) {
    errors.push(`${path}: is not ${JSON.stringify(schema.const)}`);
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value as never)) {
    errors.push(`${path}: is not one of ${schema.enum.join(", ")}`);
  }
  if (typeof value === "string") {
    if (typeof schema.pattern === "string" && !new RegExp(schema.pattern, "u").test(value)) {
      errors.push(`${path}: does not match ${schema.pattern}`);
    }
    const length = [...value].length;
    if (typeof schema.minLength === "number" && length < schema.minLength) {
      errors.push(`${path}: is shorter than ${schema.minLength}`);
    }
    if (typeof schema.maxLength === "number" && length > schema.maxLength) {
      errors.push(`${path}: is longer than ${schema.maxLength}`);
    }
  }
  if (typeof value === "number" && typeof schema.minimum === "number" && value < schema.minimum) {
    errors.push(`${path}: is below ${schema.minimum}`);
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      errors.push(`${path}: has fewer than ${schema.minItems} items`);
    }
    if (schema.items) {
      value.forEach((item, i) =>
        errors.push(...validate(schema.items as Schema, item, `${path}[${i}]`)),
      );
    }
  }
  if (typeOf(value) === "object") {
    const object = value as Record<string, unknown>;
    for (const key of (schema.required as string[] | undefined) ?? []) {
      if (!(key in object)) errors.push(`${path}: lacks ${key}`);
    }
    for (const [key, sub] of Object.entries((schema.properties as Record<string, Schema>) ?? {})) {
      if (key in object) errors.push(...validate(sub, object[key], `${path}.${key}`));
    }
  }
  if (Array.isArray(schema.anyOf)) {
    const branches = (schema.anyOf as Schema[]).map((branch) => validate(branch, value, path));
    if (!branches.some((b) => b.length === 0)) {
      errors.push(
        `${path}: matches none of anyOf (${branches.map((b) => b.join("; ")).join(" | ")})`,
      );
    }
  }
  return errors;
}
