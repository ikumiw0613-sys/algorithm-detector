import { afterEach, expect, it, vi } from "vitest";
import { Language, Parser, Tree } from "web-tree-sitter";
import { loadLocalGrammar, loadLocalParser } from "../../examples/setup.ts";
import { createAnalyzer, type Detector } from "../../src/index.ts";
import { createPythonAnalyzer } from "../../src/core/analyze.ts";
import { Registry } from "../../src/core/registry.ts";

afterEach(() => { vi.restoreAllMocks(); });

const request = { language: "python", source: "private_marker = 1" };

function dummy(id: string, detect: Detector["detect"]): Detector {
  return { id, language: "python", displayName: id.toUpperCase(), detect };
}

it("同時初期化では WASM と文法だけを共有し、Parser は別々に破棄する", async () => {
  const pythonGrammar = await loadLocalGrammar();
  const init = vi.spyOn(Parser, "init");
  const load = vi.spyOn(Language, "load");
  const release = vi.spyOn(Parser.prototype, "delete");
  const [a, b] = await Promise.all([createAnalyzer({ pythonGrammar }), createAnalyzer({ pythonGrammar })]);
  try {
    expect(init).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(1);
    a.dispose();
    a.dispose();
    expect(release).toHaveBeenCalledTimes(1);
    expect(() => a.analyze(request)).toThrowError(expect.objectContaining({ code: "DISPOSED" }));
    expect(b.analyze(request).detections).toEqual([]);
  } finally {
    a.dispose();
    b.dispose();
  }
  expect(release).toHaveBeenCalledTimes(2);
});

it("AST を一度だけ生成し、同じ root を登録順で渡して一度だけ解放する", async () => {
  const parser = await loadLocalParser();
  const parse = vi.spyOn(parser, "parse");
  const release = vi.spyOn(Tree.prototype, "delete");
  const calls: string[] = [];
  let previous: Parameters<Detector["detect"]>[0] | undefined;
  let shared = false;
  const registry = new Registry([
    dummy("first", root => {
      calls.push("first");
      previous = root;
      return [{ algorithm: "FIRST", confidence: "high", evidence: { start: 1 } }];
    }),
    dummy("skip", () => { throw new Error(); }),
    dummy("last", root => {
      calls.push("last");
      shared = previous === root;
      previous = undefined;
      return [{ algorithm: "LAST", confidence: "medium", evidence: { loop: 1 } }];
    }),
  ]);
  const analyzer = createPythonAnalyzer(parser, registry);
  try {
    const result = analyzer.analyze({ ...request, detectors: ["last", "first", "last"] });
    expect(result.detections.map(d => d.algorithmId)).toEqual(["first", "last"]);
    expect(calls).toEqual(["first", "last"]);
    expect(shared).toBe(true);
    expect(parse).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
  } finally {
    analyzer.dispose();
  }
});

it("検出器例外の内容を伏せ、Tree を解放して次の解析に進める", async () => {
  const parser = await loadLocalParser();
  const release = vi.spyOn(Tree.prototype, "delete");
  const analyzer = createPythonAnalyzer(parser, new Registry([
    dummy("broken", root => { throw new Error(root.text); }),
  ]));
  try {
    expect(() => analyzer.analyze(request)).toThrowError(expect.objectContaining({
      code: "DETECTOR_FAILED", message: "Detector failed",
    }));
    expect(release).toHaveBeenCalledTimes(1);
    expect(analyzer.analyze({ ...request, detectors: [] }).detections).toEqual([]);
    expect(release).toHaveBeenCalledTimes(2);
  } finally {
    analyzer.dispose();
  }
});

it("構文エラーでも Tree を解放する", async () => {
  const analyzer = await createAnalyzer({ pythonGrammar: await loadLocalGrammar() });
  const release = vi.spyOn(Tree.prototype, "delete");
  try {
    expect(() => analyzer.analyze({ ...request, source: "x = (" })).toThrow("Invalid Python syntax");
    expect(release).toHaveBeenCalledTimes(1);
  } finally {
    analyzer.dispose();
  }
});

it("Parser の例外後はリセットし、入力コールバックに本文を残さない", async () => {
  const parser = await loadLocalParser();
  const reset = vi.spyOn(parser, "reset");
  const parse = vi.spyOn(parser, "parse").mockImplementationOnce(() => {
    throw new Error("private_marker");
  });
  const analyzer = createPythonAnalyzer(parser, new Registry([dummy("a", () => [])]));
  try {
    expect(() => analyzer.analyze(request)).toThrowError(expect.objectContaining({
      code: "PARSE_FAILED", message: "Parse failed",
    }));
    expect(reset).toHaveBeenCalledTimes(1);
    const read = parse.mock.calls[0][0];
    if (typeof read !== "function") throw new Error("Expected callback");
    expect(read(0, { row: 0, column: 0 })).toBe("");
    expect(analyzer.analyze(request).detections).toEqual([]);
  } finally {
    analyzer.dispose();
  }
});

it("文法ロード失敗を区別し、同じバイト列で再試行できる", async () => {
  const pythonGrammar = await loadLocalGrammar();
  vi.spyOn(Language, "load").mockRejectedValueOnce(new Error("loader detail"));
  await expect(createAnalyzer({ pythonGrammar })).rejects.toMatchObject({
    code: "WASM_INIT_FAILED", message: "WASM initialization failed",
  });
  const analyzer = await createAnalyzer({ pythonGrammar });
  analyzer.dispose();
});

it("言語設定失敗時に確保済みの Parser を解放する", async () => {
  const release = vi.spyOn(Parser.prototype, "delete");
  vi.spyOn(Parser.prototype, "setLanguage").mockImplementationOnce(() => { throw new Error(); });
  await expect(createAnalyzer({ pythonGrammar: await loadLocalGrammar() }))
    .rejects.toMatchObject({ code: "WASM_INIT_FAILED" });
  expect(release).toHaveBeenCalledTimes(1);
});

it("解析中の再入と破棄を拒否する", async () => {
  const parser = await loadLocalParser();
  const codes: unknown[] = [];
  const analyzer = createPythonAnalyzer(parser, new Registry([dummy("a", () => {
    for (const action of [() => analyzer.analyze(request), () => analyzer.dispose()]) {
      try { action(); } catch (error) { codes.push(error); }
    }
    return [];
  })]));
  try {
    analyzer.analyze(request);
    expect(codes).toMatchObject([{ code: "BUSY" }, { code: "BUSY" }]);
  } finally {
    analyzer.dispose();
  }
});

it("余分な本文・AST フィールドは公開結果に引き継がない", async () => {
  const parser = await loadLocalParser();
  const analyzer = createPythonAnalyzer(parser, new Registry([dummy("a", root => [{
    algorithm: "A", confidence: "high", evidence: { start: 1 }, source: root.text, root,
  }])]));
  try {
    expect(Object.keys(analyzer.analyze(request).detections[0]).sort())
      .toEqual(["algorithm", "algorithmId", "confidence", "evidence"]);
  } finally {
    analyzer.dispose();
  }
});

it("0始まりの行番号を検出器の不具合として扱う", async () => {
  const parser = await loadLocalParser();
  const analyzer = createPythonAnalyzer(parser, new Registry([dummy("a", () => [{
    algorithm: "A", confidence: "medium", evidence: { start: 0 },
  }])]));
  try {
    expect(() => analyzer.analyze(request)).toThrow("Detector failed");
  } finally {
    analyzer.dispose();
  }
});

it("診断情報の余分なフィールドを除去し、不正な診断を拒否する", async () => {
  const parser = await loadLocalParser();
  const safeDetector: Detector = {
    id: "a",
    language: "python",
    displayName: "A",
    detect: () => [],
    analyze: root => ({
      detections: [],
      diagnostics: [{
        algorithm: "A",
        kind: "incomplete",
        reason: "missing_mark",
        evidence: { while: 1 },
        raw: root.text,
      } as never],
    }),
  };
  const safe = createPythonAnalyzer(parser, new Registry([safeDetector]));
  try {
    const result = safe.analyze(request);
    expect(result.diagnostics).toEqual([{
      algorithmId: "a",
      algorithm: "A",
      kind: "incomplete",
      reason: "missing_mark",
      evidence: { while: 1 },
    }]);
    expect(JSON.stringify(result)).not.toContain("private_marker");
  } finally {
    safe.dispose();
  }

  const parser2 = await loadLocalParser();
  const brokenDetector: Detector = {
    id: "a",
    language: "python",
    displayName: "A",
    detect: () => [],
    analyze: () => ({
      detections: [],
      diagnostics: [{
        algorithm: "A",
        kind: "incomplete",
        reason: "bad reason!",
        evidence: { while: 1 },
      }],
    }),
  };
  const broken = createPythonAnalyzer(parser2, new Registry([brokenDetector]));
  try {
    expect(() => broken.analyze(request)).toThrow("Detector failed");
  } finally {
    broken.dispose();
  }
});
