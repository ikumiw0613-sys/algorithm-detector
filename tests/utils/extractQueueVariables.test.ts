import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Parser } from "web-tree-sitter";
import { inspectPython } from "../../src/parsers/python.ts";
import { extractQueueVariables } from "../../src/utils/python/queue.ts";
import { loadLocalParser } from "../../examples/setup.ts";

let parser: Parser;

beforeAll(async () => {
  parser = await loadLocalParser();
});

afterAll(() => {
  parser.delete();
});

describe("extractQueueVariables", () => {
  it("キューとして使用されている変数を検出する", () => {
    const source = `
q = deque()
q.append(1)
q.popleft()
`;

    const result = inspectPython(parser, source, extractQueueVariables);

    expect(result).toEqual(new Set(["q"]));
  });

  // ここに2つ目のテストを書く
});
