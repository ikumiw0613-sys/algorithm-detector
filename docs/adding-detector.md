# Python の検出器を追加する

追加の単位は、検出器、Registry の登録、テスト、ドキュメントです。既存の Python パーサーと解析エンジンはそのまま利用できます。実装例は [BFS](../src/detectors/python/bfs/index.ts)、共通契約は [types.ts](../src/core/types.ts) にあります。

## 1. 条件を決めてファイルを作る

最初に「どの操作を、どの変数・スコープ・順序で確認するか」「似ていても除外する例は何か」を書き出します。判定根拠には、利用者が元のコードを見直せるように操作ごとの行番号を選びます。

- `src/detectors/python/<id>/index.ts` に検出器と型を定義します。
- 長くなったら探索本体を `detect.ts`、固有の条件式を `expressions.ts` に分けます。不要な空ファイルは作りません。
- ID は小文字の英字で始め、英小文字・数字の単語をハイフンでつなぎます。同じ言語で重複できません。表示名は利用者向けの名前です。

以下は契約を説明するために、最上位の `pass` を数える練習用の例です。本番の検出器一覧には追加しません。

```ts
import type { Node } from "web-tree-sitter";
import type { DetectionResult, Detector } from "../../../core/types.ts";
import { children } from "../../../utils/python/ast.ts";

type ExampleDetection = DetectionResult<"Example", {
  statement: number;
  related?: number;
}>;

export function detectExample(root: Node): ExampleDetection[] {
  const results: ExampleDetection[] = [];
  for (const node of children(root)) {
    if (node.type !== "pass_statement") continue;
    results.push({
      algorithm: "Example",
      confidence: "medium",
      evidence: { statement: node.startPosition.row + 1 },
    });
  }
  return results;
}

export const exampleDetector = {
  id: "example",
  language: "python",
  displayName: "Example",
  detect: detectExample,
} as const satisfies Detector<ExampleDetection>;
```

`DetectionResult` の第 1 型引数は表示名、第 2 型引数は行番号の型です。任意の根拠は省略し、0 や null で埋めません。`algorithm` と `displayName` は一致させます。公開用の `algorithmId` は解析エンジンが付加します。

## 2. 既存の解析部品を使う

- [ast.ts](../src/utils/python/ast.ts) の `children` はコメントを除いた名前付きの子を返します。`field` は必須フィールド用です。省略可能な項目には `node.childForFieldName(...)` を使います。
- 同ファイルの `unwrap` は括弧を外し、`parts` はタプルなどの要素を返します。`names` は識別子の一覧、`args` は call の引数を取得します。`sameExpression` は括弧や空白の差を無視して 2 つの式が構文上同じ形かを比較します。
- [scan.ts](../src/utils/python/scan.ts) の `scanPython` は出現順にノードとスコープ、import の対応表を渡します。`importedCall` は表を参照して呼び出し元の完全名を返します。対応表は走査中に変わるため、その場で解決してください。`within` と `callsWithin` はネストした関数・クラス・lambda・文字列を除外して部分木や関数呼び出しを走査します。
- [subscript.ts](../src/utils/python/subscript.ts) の `cell` で、配列の参照先と 1〜2 次元の添字ノードを取り出せます。
- [queue.ts](../src/utils/python/queue.ts) の `isDequeCall` と `queueMethod` で deque の生成や呼び出し元を確認できます。`extractQueueVariables` はファイル全体の名前を集めるため、単独では同一スコープや処理順序を保証しません。
- スコープや分岐の扱いは [BFS の scan](../src/detectors/python/bfs/detect.ts) を参照してください。BFS の訪問判定や距離更新は固有のルールです。別の検出器の結果を前提にしません。

### 実装時の約束

1. `detect(root)` は同期関数です。渡された root を読み取り、同じ木を複製・編集・破棄しません。Parser を初期化したりソースを再パースしたりしません。
2. Map や配列などの作業状態は呼び出し内で作ります。Node、Tree、本文、変数名を結果・モジュール変数・キャッシュ・ログ・例外に残しません。根拠のキーも固定の名前にします。
3. ソースを実行・送信・永続保存しません。ブラウザ用の src に Node.js 専用 API を import しません。
4. 走査中に必要な情報を記録し、候補ごとに root を全探索する実装は避けます。検出器間の走査統合は実測で必要性を確認してから検討します。
5. 未検出は `[]`、複数箇所はソース順の配列です。内部エラーを空配列に変換しません。公開 API は内部例外を `DETECTOR_FAILED` に変換し、Tree を解放します。
6. `medium` は基本条件、`high` は追加の根拠を確認した場合とし、具体的な境界を検出器ごとに明文化します。確率として扱いません。
7. 不完全な候補を通常の `detections` と分離して返したい場合は、既存の `detect(root)` を維持したまま任意の `analyze(root)` フックを実装し、`{ detections, diagnostics }` を 1 回の走査で返します。診断の `reason` は英小文字・数字・アンダースコアの固定識別子、`evidence` は 1 始まりの行番号のみとします。

## 3. Registry に登録する

[registry.ts](../src/core/registry.ts) の import と末尾の `detectors` 配列だけを変更します。練習用の例を実際の ID に置き換えてください。

```ts
import { exampleDetector } from "../detectors/python/example/index.ts";

// 既存の配列を更新する
const detectors = [
  bfsDetector, dfsDetector, binarySearchDetector, prefixSumDetector,
  unionFindDetector, dijkstraDetector, exampleDetector,
] as const;
```

配列順が実行順になります。`RegisteredDetection` は各 detect の戻り値から自動で導出されます。呼び出し側では `detection.algorithm` を判定して固有の根拠を参照できます。新しい言語を扱う場合はパーサーと解析側の対応が別途必要です。

## 4. テストを書く

`tests/detectors/python/<id>.test.ts` で、実際の文法 WASM と自作入力を使用します。次の例は練習用の検出器だけを直接呼びます。

```ts
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Parser } from "web-tree-sitter";
import { loadLocalParser } from "../../../examples/setup.ts";
import { inspectPython } from "../../../src/parsers/python.ts";
import { detectExample } from "../../../src/detectors/python/example/index.ts";

let parser: Parser;
beforeAll(async () => { parser = await loadLocalParser(); });
afterAll(() => parser?.delete());

it("最上位の2箇所を1始まりの行番号で返す", () => {
  const results = inspectPython(parser, "pass\n# comment\npass", detectExample);
  expect(results.map(r => r.evidence.statement)).toEqual([1, 3]);
});

it("文字列には反応しない", () => {
  expect(inspectPython(parser, 's = "pass"', detectExample)).toEqual([]);
});
```

- 正常系では典型例、変数名変更、関数内、複数箇所、任意の根拠がある場合とない場合を確認します。
- 誤検出のテストでは必須条件を 1 つずつ崩し、別変数・別関数・別分岐や似たアルゴリズムを組み合わせます。
- 境界ではコメント、文字列、空入力、構文エラー、連続解析を確認します。低水準 API の空構文木と公開 API の `EMPTY_INPUT` を区別してください。
- 登録後は `listDetectors("python")`、`detectors: ["<id>"]`、既存検出器との混在を [公開 API テスト](../tests/core/api.test.ts) で確認します。既存の検出結果を弱めず、一覧のテストには新しい登録情報を加えます。

## 5. 検証して記録する

`pnpm typecheck`、`pnpm test`、`pnpm demo` を実行します。[README](../README.md) の対応一覧と、検出条件、対応例、除外例、確信度、既知の限界を更新します。人工例の通過件数と実際の提出に対する精度は区別してください。
