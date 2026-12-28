import { newId, toPublicId, type Uuid } from "@centrava/core";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { paginationQuery, publicId, timeRangeQuery } from "./common.js";

describe("publicId", () => {
  it("accepts IDs of its own kind only", () => {
    const schema = publicId("key");
    expect(schema.safeParse(newId("key").id).success).toBe(true);
    expect(schema.safeParse(toPublicId("key", "ffffffff-ffff-7fff-bfff-ffffffffffff" as Uuid)).success).toBe(true);
    for (const value of [
      newId("cus").id,
      "key_",
      "key_8zzzzzzzzzzzzzzzzzzzzzzzzz",
      `${newId("key").id}x`,
      "KEY_01jfzq3v8se6fa5gq2k1v0m3xd",
    ]) {
      expect(schema.safeParse(value).success, value).toBe(false);
    }
  });
});

describe("timeRangeQuery", () => {
  const { "created[gte]": from } = timeRangeQuery("created");

  it("reads a time with any offset", () => {
    expect(from.parse("2026-12-23T20:05:00+05:30")).toEqual(new Date("2026-12-23T14:35:00Z"));
    expect(from.parse("0001-01-01T00:00:00Z")).toBeInstanceOf(Date);
    expect(from.parse("9999-12-31T23:59:59Z")).toBeInstanceOf(Date);
  });

  it("refuses times that PostgreSQL cannot read, also when only the offset moves them there", () => {
    for (const text of [
      "0000-12-31T23:59:59Z",
      "0001-01-01T00:00:00+00:01",
      "9999-12-31T23:59:59-00:01",
      "2026-02-30T00:00:00Z",
      "yesterday",
    ]) {
      expect(from.safeParse(text).success, text).toBe(false);
    }
  });
});

describe("paginationQuery", () => {
  const query = z.strictObject(paginationQuery("key"));

  it("reads limit as a number between 1 and 100", () => {
    expect(query.parse({ limit: "50" })).toEqual({ limit: 50 });
    expect(query.parse({})).toEqual({});
    for (const limit of ["0", "101", "-1", "1.5", "ten", "0010000"]) {
      expect(query.safeParse({ limit }).success, limit).toBe(false);
    }
  });

  it("takes a cursor of the listed kind", () => {
    expect(query.safeParse({ starting_after: newId("key").id }).success).toBe(true);
    expect(query.safeParse({ starting_after: newId("dep").id }).success).toBe(false);
  });
});
