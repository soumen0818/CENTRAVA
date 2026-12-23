import { describe, expect, it } from "vitest";
import { z } from "zod";
import { MAX_FIELD_ERRORS, toFieldErrors } from "./field-errors.js";

function issues(schema: z.ZodType, input: unknown) {
  const result = schema.safeParse(input, { reportInput: true });
  if (result.success) throw new Error("expected a failure");
  return result.error.issues;
}

const Body = z.strictObject({
  customer: z.string(),
  amount: z.string().regex(/^[0-9]{1,39}$/),
  memo: z.string().max(5).optional(),
  kind: z.enum(["a", "b"]).optional(),
  nested: z.strictObject({ ref: z.string() }).optional(),
});

describe("toFieldErrors", () => {
  it("maps each Zod issue to a stable code and a located field", () => {
    const errors = toFieldErrors("body", issues(Body, { amount: 12, memo: "too long", kind: "c", nested: { ref: 1 } }));
    expect(errors).toEqual([
      { field: "body.customer", code: "required", message: "Required" },
      { field: "body.amount", code: "invalid_type", message: expect.any(String) },
      { field: "body.memo", code: "too_big", message: expect.any(String) },
      { field: "body.kind", code: "invalid_value", message: expect.any(String) },
      { field: "body.nested.ref", code: "invalid_type", message: expect.any(String) },
    ]);
  });

  it("reports format errors and unknown keys (one error per key)", () => {
    const errors = toFieldErrors("query", issues(Body, { customer: "c", amount: "1.5", extra: 1, other: 2 }));
    expect(errors).toEqual([
      { field: "query.amount", code: "invalid_format", message: expect.any(String) },
      { field: "query.extra", code: "unknown_field", message: "Unknown field" },
      { field: "query.other", code: "unknown_field", message: "Unknown field" },
    ]);
  });

  it("never echoes the rejected value", () => {
    const secretish = "value-that-must-not-be-echoed";
    const errors = toFieldErrors("body", issues(Body, { customer: "c", amount: secretish, kind: secretish }));
    expect(JSON.stringify(errors)).not.toContain(secretish);
  });

  it("shortens long client-supplied field names and caps the number of errors", () => {
    const long = "k".repeat(500);
    const [first] = toFieldErrors("body", issues(z.strictObject({}), { [long]: 1 }));
    expect(first?.field).toBe(`body.${"k".repeat(64)}…`);
    const many = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`f${i}`, 1]));
    expect(toFieldErrors("body", issues(z.strictObject({}), many))).toHaveLength(MAX_FIELD_ERRORS);
  });
});
