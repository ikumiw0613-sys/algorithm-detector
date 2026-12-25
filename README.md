# algorithm-detector

AtCoder などの提出コードをブラウザ内で静的解析し、使用されたアルゴリズムの候補と根拠を返す TypeScript ライブラリです。[AlgoNote](https://github.com/ikumiw0613-sys/AtCoder-study) などで学習履歴の可視化に使うことを想定しています。解析対象を実行・送信・保存・ログ出力しません。

| 言語 | 検出器 ID | 表示名 | 主な対象 |
| --- | --- | --- | --- |
| python | bfs | BFS | deque を使うグラフ、グリッド、多始点の幅優先探索 |

キュー抽出は検出器とデモで使う補助処理です。検出器の追加方法は [開発者ガイド](docs/adding-detector.md) を参照してください。

## 始め方

Node.js 24 と pnpm 11.25.0 を使います。配布済みの WASM を読み込むためネイティブビルドは不要です。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm demo
pnpm typecheck
pnpm test
```

デモは [examples/inspect.ts](examples/inspect.ts) の固定サンプルから、キューとして使われる変数名を表示します。サンプルには訪問判定がないため、BFS の検出条件は満たしません。

```text
Set(1) { 'q' }
```

## 公開 API と WASM の準備

公開入口は [src/index.ts](src/index.ts) です。npm 未公開のため、以下はローカルのパッケージをリンクし、TypeScript を処理できるバンドラーを使う例です。リポジトリ内では `./src/index.ts` からの相対 import も使えます。

アプリの静的ファイルとして、次の 2 ファイルを同一オリジンの `/wasm/` に配置します。MIME タイプは `application/wasm` を推奨します。

- `node_modules/web-tree-sitter/web-tree-sitter.wasm` は Tree-sitter 本体です。
- `node_modules/tree-sitter-python/tree-sitter-python.wasm` は Python 文法です。

```ts
import { createAnalyzer, listDetectors, AnalysisError } from "algorithm-detector";

const available = listDetectors("python"); // WASM の読み込みは不要
const response = await fetch("/wasm/tree-sitter-python.wasm");
if (!response.ok) throw new Error("Python grammar unavailable");
const analyzer = await createAnalyzer({
  pythonGrammar: new Uint8Array(await response.arrayBuffer()),
  runtimeWasmUrl: "/wasm/web-tree-sitter.wasm",
});
try {
  // source と otherSource はアプリがメモリ上で受け取った文字列
  const result = analyzer.analyze({ language: "python", source });
  const selected = analyzer.analyze({
    language: "python", source: otherSource, detectors: ["bfs"],
  });
} catch (error) {
  if (!(error instanceof AnalysisError)) throw error;
  // error.code を使って利用者へ案内する
} finally {
  analyzer.dispose();
}
```

初期化は非同期、解析は同期です。文法の取得と初期化に失敗する場合もあるので、呼び出し元で初期化の例外も処理してください。Node.js では [examples/setup.ts](examples/setup.ts) の `loadLocalGrammar()` を使い、`runtimeWasmUrl` を省略できます。

### 解析の流れとリソース管理

1. `createAnalyzer` で Parser を 1 個確保します。WASM 本体はモジュール内で最初の初期化設定を共有します。同じ `Uint8Array` オブジェクトを渡すと文法のロードも共有します。渡したバイト列は変更しないでください。
2. `analyze` は言語と ID を検証します。検出器の指定を省略すると全件、`[]` なら検出器なしで構文だけを検証します。指定順や重複にかかわらず登録順に 1 回ずつ実行します。
3. 入力ごとに 1 回だけ構文木を生成し、同じ root を各検出器が独立して読みます。各検出器は複数件を返せます。どれかが失敗すると解析全体を失敗として扱います。
4. 結果を組み立て、成功時も例外時も `finally` で本文への参照を切って Tree を解放します。次の入力には同じ Parser を再利用します。
5. 利用終了時に `dispose()` で Parser を解放します。複数回呼んでも安全です。通常の呼び出しは順次完了し、同一インスタンスへの解析中の再入や破棄は拒否します。別インスタンスは個別の Parser を持ちます。メインスレッド上の解析は同期的に処理時間を占有します。

### 返り値

`AnalysisResult` は `language` と `detections` 配列を持ちます。各要素には選択用の `algorithmId`、表示名の `algorithm`、確信度の `confidence`、根拠ごとの行番号を持つ `evidence` が入ります。型定義は [core/types.ts](src/core/types.ts) にあります。登録済みの検出器から推論する `RegisteredDetection` で、アルゴリズム固有の必須・任意項目を区別できます。

### エラー

正常に解析して該当しなければ `detections: []` です。失敗時は `AnalysisError.code` で区別します。元の例外や提出本文は含めません。

| code | 意味 |
| --- | --- |
| EMPTY_INPUT / INPUT_TOO_LARGE | 空白のみを含む空入力、または UTF-16 で 128,000 コード単位を超える入力 |
| UNSUPPORTED_LANGUAGE / UNKNOWN_DETECTOR | 未対応の言語、またはその言語にない検出器 ID |
| WASM_INIT_FAILED | WASM の初期化、文法のロード、Parser の設定に失敗 |
| SYNTAX_ERROR / PARSE_FAILED | 構文木にエラーがある、または構文木を生成できない |
| DETECTOR_FAILED | 検出器の例外または不正な結果 |
| DISPOSED / BUSY | 破棄後の解析、または処理中の再入・破棄 |
| INVALID_DETECTOR_ID / DUPLICATE_DETECTOR | 開発時の登録 ID の形式違反または同じ言語内の重複 |

## BFS の検出方法

たとえば次の例では、取り出した頂点 `v` から隣接頂点 `w` を列挙し、未訪問の `w` に距離を記録して同じキューに入れています。

```python
q = deque([s])
while q:
    v = q.popleft()
    for w in adj[v]:
        if d[w] == -1:
            d[w] = d[v] + 1
            q.append(w)
```

```json
{ "language": "python", "detections": [{
  "algorithmId": "bfs",
  "algorithm": "BFS",
  "confidence": "high",
  "evidence": {
    "deque": 1, "while": 2, "popleft": 3, "neighbors": 4,
    "unvisited": 5, "mark": 6, "append": 7, "distance": 6
  }
}] }
```

`evidence` は各操作の開始行（1 始まり）です。本文・変数名・構文木は含みません。1 つの while につき最も根拠の揃った 1 件を返し、複数の探索は while の出現順に並べます。内部の `detectBfs(root)` は従来通り ID を付ける前の配列を返し、空の構文木なら `[]` です。公開 API では空入力を独立したエラーにしています。

### 条件と対応する記法

1. [キュー操作の抽出](src/utils/python/queue.ts) と同じ方法で `deque()`、`deque([start])`、`deque(starts)`、`collections.deque()` などの代入を認識します。多始点をループで投入する形も扱えます。初期値や始点数は検証しません。
2. [文の解析](src/detectors/python/bfs/detect.ts) では、同じ関数またはモジュール内で生成後に続く `while q`、`while len(q)`、`while len(q) > 0`、`while len(q) != 0` を探します。その中で同じキューの `popleft()` を変数に代入する必要があります。
3. 後続の for で `adj[v]` や `neighbors(v)` を列挙するか、方向と現在座標から `ny, nx = y + dy, x + dx` のように次の座標を作ることを確認します。座標を別々に代入しても構いません。
4. [式の解析](src/detectors/python/bfs/expressions.ts) では、`not used[w]`、`w not in seen`、`d[w] == -1`、`d[w] < 0` などを調べます。`if used[w]: continue` の後や、訪問済みを判定する if の else も対象です。複合条件は未訪問が確定する場合だけ使います。
5. その経路で同じ頂点・座標に対するフラグ更新、集合の `add` または距離更新と、元のキューへの `append` を確認します。追加直後の更新も認めます。取り出しと投入の要素数を揃え、タプルでは先頭から順に訪問キーと照合します。例は `(ny, nx)` や `(w, depth + 1)` です。

### 確信度

確信度はルールの成立状況を示します。統計的な確率や実測精度を表すものではありません。

| 段階 | 判定基準 |
| --- | --- |
| medium | 上記 1〜5 が成立。bool 配列や set だけで訪問を記録する BFS も含みます。 |
| high | さらに `d[w] = d[v] + 1` または左右の加算項を入れ替えた形を確認。同じ距離配列の現在地と次の位置を照合します。訪問用の配列と距離配列は別でも構いません。 |

条件が欠ける候補に low は付けず、結果から除外します。単純な FIFO や入次数を減らして 0 で投入するトポロジカルソートは、訪問判定と更新の組がありません。同じ while 内で同じキューへの `appendleft` や `pop` を直接確認した場合は、その候補全体を除外します。01-BFS の専用判定は行いません。

### 限界と誤検出の可能性

- deque の別名 import、キューの別名代入、関数をまたぐ操作、取り出した時に初めて訪問を記録する方式、for を使わず四方向を直接記述する方式は対象外です。try や with の内部、式の奥にある呼び出しなど、追跡しない構文もあります。
- Python の型、実行時の値、全経路の到達可能性は検証しません。同名の自作 deque、空のままのキュー、未訪問の番兵に見える変数との比較、訪問管理と同形のイベント処理は誤検出し得ます。別名や関数内に隠れた appendleft も見逃す場合があります。
- 距離をタプルで運ぶだけの場合は、距離配列の更新を確認できないため、訪問管理が成立しても medium です。

## ディレクトリ構成

```text
src/index.ts                 公開 API
src/core/                    型、エラー、Registry、解析の実行
src/parsers/python.ts        WASM 初期化、Parser と Tree の管理
src/detectors/python/bfs/    BFS の登録情報、文と式の判定
src/utils/python/            AST とキュー操作の共通処理
src/algorithm_detector/      既存の Python 実装（TypeScript 版から独立）
examples/                    Node.js 用の文法読み込みとデモ
tests/                       core、parsers、detectors、utils ごとのテスト
docs/adding-detector.md      検出器を追加する手順
```

既存の内部 import は `src/python.ts` から `src/parsers/python.ts`、`src/bfs.ts` から `src/detectors/python/bfs/index.ts`、`src/extractQueueVariables.ts` から `src/utils/python/queue.ts` に移動しました。アプリからは公開 API を利用してください。

## 実装上の約束

- `inspectPython` のコールバックは同期処理に限定します。Node や Tree を返したり保持したりせず、必要な特徴だけを返します。低水準の `createPythonParser` を直接使う場合は呼び出し元で `parser.delete()` を実行します。
- テストには自作の例だけを使います。ブラウザ公開前に処理時間や通信・保存の検証が必要です。現時点では Worker やタイムアウトはありません。
- 本人が担当する基本ルールと既存 Python ファイルを無断で変更しません。実装や仕様を変更したら同じ変更内で README も更新します。

## 検証状況

Node.js 24 で `pnpm test`（Vitest）と `pnpm typecheck` を実行します。[公開 API](tests/core/api.test.ts)、[登録と選択](tests/core/registry.test.ts)、[リソース管理](tests/core/resources.test.ts)、[構文解析](tests/parsers/python.test.ts)、[キュー抽出](tests/utils/extractQueueVariables.test.ts)、[BFS](tests/detectors/python/bfs.test.ts) が対象です。実際の提出に対する検出精度や Vercel 上の動作は未検証です。
