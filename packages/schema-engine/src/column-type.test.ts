import { describe, expect, it } from "vitest";
import { compareTypes, normalizeType } from "./column-type.js";

describe("normalizeType", () => {
  it.each([
    ["varchar(50)", "varchar(50)"],
    ["character varying(50)", "varchar(50)"],
    ["VARCHAR( 50 )", "varchar(50)"],
    ["int", "integer"],
    ["int4", "integer"],
    ["int8", "bigint"],
    ["timestamptz", "timestamptz"],
    ["timestamp with time zone", "timestamptz"],
    ["timestamp without time zone", "timestamp"],
    ["numeric(12, 3)", "numeric(12,3)"],
    ["decimal(12,3)", "numeric(12,3)"],
    ["bool", "boolean"],
    ["character(3)", "char(3)"],
    ["double precision", "double precision"],
    ["float8", "double precision"],
  ])("%s → %s", (input, expected) => {
    expect(normalizeType(input)).toBe(expected);
  });

  it("rejects unknown types", () => {
    expect(() => normalizeType("geometry")).toThrow();
  });
});

describe("compareTypes", () => {
  it.each([
    ["varchar(50)", "varchar(50)", "same"],
    ["varchar(50)", "varchar(100)", "widen"],
    ["varchar(100)", "varchar(50)", "narrow"],
    ["varchar(50)", "text", "widen"],
    ["text", "varchar(50)", "narrow"],
    ["smallint", "integer", "widen"],
    ["integer", "bigint", "widen"],
    ["bigint", "integer", "narrow"],
    ["integer", "numeric(12,0)", "widen"],
    ["integer", "numeric(5,0)", "narrow"],
    ["numeric(10,3)", "numeric(12,3)", "widen"],
    ["numeric(10,3)", "numeric(12,2)", "narrow"],
    ["numeric(10,3)", "numeric", "widen"],
    ["numeric", "numeric(10,3)", "narrow"],
    ["real", "double precision", "widen"],
    ["timestamp", "timestamptz", "incompatible"],
    ["integer", "text", "incompatible"],
    ["char(3)", "varchar(5)", "widen"],
  ])("%s → %s is %s", (from, to, expected) => {
    expect(compareTypes(from, to)).toBe(expected);
  });
});
