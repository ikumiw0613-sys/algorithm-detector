import { afterAll, beforeAll, expect, it } from "vitest";
import type { Parser } from "web-tree-sitter";
import { loadLocalParser } from "../../examples/setup.ts";
import { inspectPython } from "../../src/parsers/python.ts";

let parser: Parser;
beforeAll(async () => { parser = await loadLocalParser(); });
afterAll(() => parser?.delete());

it("Pythonの代入とループを構文木に変換する", () => {
  const types = inspectPython(parser, "q = deque()\nwhile q:\n    q.popleft()", root =>
    root.namedChildren.map(n => n?.type));
  expect(types).toEqual(["expression_statement", "while_statement"]);
});

it("実行すると例外になる文も構文として読む", () => {
  expect(inspectPython(parser, "raise Exception()", root =>
    root.firstNamedChild?.type)).toBe("raise_statement");
});

it("構文エラーを本文なしの固定メッセージで返す", () => {
  expect(() => inspectPython(parser, "private_marker = (", () => true))
    .toThrow(/^Invalid Python syntax$/);
});

it("入力上限を超えた場合は解析しない", () => {
  expect(() => inspectPython(parser, "x".repeat(128_001), () => true))
    .toThrow("Input too large");
});

it("検出処理が失敗しても次の解析に使える", () => {
  expect(() => inspectPython(parser, "pass", () => { throw new Error("rule"); }))
    .toThrow("rule");
  expect(inspectPython(parser, "pass", root => root.type)).toBe("module");
});
