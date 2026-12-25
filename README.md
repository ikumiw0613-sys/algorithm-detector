# algorithm-detector

AtCoder などの提出コードをブラウザ内で静的解析し、使用されたアルゴリズムの候補と根拠を返す TypeScript ライブラリです。[AlgoNote](https://github.com/ikumiw0613-sys/AtCoder-study) などで学習履歴の可視化に使うことを想定しています。解析対象を実行・送信・保存・ログ出力しません。

| 言語 | 検出器 ID | 表示名 | 主な対象 |
| --- | --- | --- | --- |
| python | bfs | BFS | deque を使うグラフ、グリッド、多始点の幅優先探索 |
| python | dfs | DFS | 再帰または明示的なスタックを使うグラフ、木、グリッドの深さ優先探索 |
| python | binary-search | Binary Search | 通常・めぐる式・答えの二分探索、bisect |
| python | prefix-sum | Prefix Sum | 一次元・二次元の累積和と区間和、itertools.accumulate |
| python | union-find | Union-Find | 関数・自作クラスによる素集合データ構造、atcoder.dsu.DSU |
| python | dijkstra | Dijkstra | heapq を使う隣接リスト・グリッドの最短経路探索 |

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

不完全な実装の候補がある場合に限り、通常の `detections` とは分離した任意の `diagnostics` 配列を返します（候補がない場合はプロパティ自体を省略し、既存の返り値形状を維持します）。各診断には `algorithmId`、`algorithm`、`kind: "incomplete"`、固定識別子の `reason`、1 始まりの行番号のみの `evidence` が入り、本文や識別子名は含めません。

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
3. 後続の for で `adj[v]` や `neighbors(v)` を列挙するか、4 方向・8 方向の座標列挙（リスト・タプル・混在）または方向配列から `ny, nx = y + dy, x + dx` のように次の座標を作ることを確認します。座標を別々に代入しても構いません。
4. [式の解析](src/detectors/python/bfs/expressions.ts) では、`not used[w]`、`w not in seen`、`d[w] == -1`、`d[w] < 0` などを調べます。`if used[w]: continue` の後や、訪問済みを判定する if の else、状態拡張 BFS の 3 次元訪問配列（`visited[nr][nc][state]` など）も対象です。複合条件は未訪問が確定する場合だけ使います。
5. その経路で同じ頂点・座標に対するフラグ更新、集合の `add` または距離更新と、元のキューへの `append` を確認します。追加直後の更新も認めます。取り出しと投入の要素数を揃え、`popleft()` で展開した各座標スロットと `append` 時の格納位置を照合します。座標が先頭にある場合（`(ny, nx, d + 1)`、`[ny, nx, state]`）だけでなく、距離や状態が先頭にある場合（`(d + 1, ny, nx)`、`(state, ny, nx)`）にも対応します。

### 確信度と診断情報

確信度はルールの成立状況を示します。統計的な確率や実測精度を表すものではありません。

| 段階 | 判定基準 |
| --- | --- |
| medium | 上記 1〜5 が成立。bool 配列や set だけで訪問を記録する BFS も含みます。 |
| high | さらに `d[w] = d[v] + 1` または左右の加算項を入れ替えた形を確認。同じ距離配列の現在地と次の位置を照合します。訪問用の配列と距離配列は別でも構いません。 |

条件が欠ける候補は通常の `detections`（`high` / `medium`）には入れません。ただし 1〜4 とキューへの `append` がすべて揃い、訪問済み更新だけが欠落している候補は、通常の検出結果とは分離した診断情報 `diagnostics`（`kind: "incomplete"`, `reason: "missing_visit_mark"`）として返します。単純な FIFO や入次数を減らして 0 で投入するトポロジカルソート、同じ while 内で同じキューへの `appendleft` や `pop` を直接確認した候補（01-BFS 等）は検出・診断の両方から除外します。

### 限界と誤検出の可能性

- deque の別名 import、キューの別名代入、関数をまたぐ操作、取り出した時に初めて訪問を記録する方式、for を使わず四方向を直接記述する方式は対象外です。try や with の内部、式の奥にある呼び出しなど、追跡しない構文もあります。
- Python の型、実行時の値、全経路の到達可能性は検証しません。同名の自作 deque、空のままのキュー、未訪問の番兵に見える変数との比較、訪問管理と同形のイベント処理は誤検出し得ます。別名や関数内に隠れた appendleft も見逃す場合があります。
- 距離をタプルで運ぶだけの場合は、距離配列の更新を確認できないため、訪問管理が成立しても medium です。

## DFS の検出方法

公開 API で `analyzer.analyze({ language: "python", source, detectors: ["dfs"] })` と指定します。指定を省略すると、同じ AST で冒頭の一覧順に全検出器を実行します。

次の木の探索では、隣接先から親を除外し、現在地を次の親として渡しています。

```python
def walk(v, parent=-1):
    for child in tree[v]:
        if child == parent:
            continue
        walk(child, v)
```

```json
{
  "language": "python",
  "detections": [{
    "algorithmId": "dfs",
    "algorithm": "DFS",
    "confidence": "high",
    "evidence": { "function": 1, "neighbors": 2, "parent": 3, "recurse": 5 }
  }]
}
```

明示的なスタックでは末尾から取り出し、次の頂点を同じスタックに追加する関係を確認します。

```python
work = [start]
while work:
    v = work.pop()
    for w in graph[v]:
        if w not in seen:
            seen.add(w)
            work.append(w)
```

### 条件と根拠

- **再帰**では、関数の仮引数を現在地とし、その隣接先を同じ関数の対応する引数位置に渡すことを調べます。文としての呼び出しに加え、`if dfs(v, y):`、`if not dfs(v):`、`if cond and dfs(v):`、`if dfs(v) or cond:` などの条件式内や、`cur = dfs(v, c) + c`、`ans = max(ans, dfs(v))`、`return dfs(v) + 1`、`total += dfs(v)` など式中の再帰呼び出しも追跡します。根拠は `function` と `recurse` です。関数名は任意です。
- **スタック**では、リスト、`list()`、`deque()` などの生成後に同じ変数を条件にした while を探します。`pop()` または `pop(-1)` の結果から隣接先を求め、`append` で積むことを確認します。取り出し時に訪問管理する `extend(graph[v])` も対象です。根拠は `stack`、`while`、`pop`、`append` または `extend` です。
- **隣接先**の根拠は `neighbors` です。`graph[v]`、`graph.get(v, [])`、`node.children`、同一スコープで `g = graph[v]` のように別名代入した変数（再代入・分岐での上書き時は解除）、方向ループで計算する `ny, nx = y + dy, x + dx`、方向配列 `dy[k]` などを扱います。四方向を直接列挙した座標リストや、上下左右の 4 呼び出し、さらに `for i in range(N):` 内で `E[v][i]` の辺存在・重み判定を伴う**隣接行列**（根拠 `edge`）も対象です。
- **訪問管理**では、同じ配列・集合と頂点または座標を照合します。`not used[w]` と `used[w] = True`、`w not in seen` と `seen.add(w)`、`int(val) in seen` と `seen.add(int(val))`、入口で訪問済みなら return / continue する形、探索後の訪問状態復元（バックトラック）に対応します。現在地を記録して隣接先を調べる形も含みます。グリッドを直接塗る場合は、1 文字の比較条件が塗り替えで偽になることを確認します。根拠は `unvisited` と `mark` です。
- **親頂点・単調制約**では、次の頂点と親を比較して親を除外し現在地を次の親に渡す形（根拠 `parent`）や、隣接リスト上で単調制約（`v > val` 等）のもと遷移値を引数へ引き継ぐ形（根拠 `order`）を確認します。
- **暗黙グラフ・状態空間の再帰探索**では、ループ内で現在の状態引数とループ変数から次状態を生成して再帰する構造を対象とします。訪問集合による管理があれば `high`、基底条件の早期 return（根拠 `baseCase`）と結果収集（根拠 `collect`）が揃っていれば `medium` とします。

### 確信度と制約

| 段階 | 判定基準 |
| --- | --- |
| high | 隣接リスト・隣接行列・グリッドへの遷移に加え訪問管理または親の除外を確認、または状態空間の再帰探索で訪問集合を確認。 |
| medium | 隣接リスト・子属性の無条件な再帰／スタック遷移、隣接リスト上の単調制約付き遷移、または基底条件と結果収集を伴う状態空間の再帰探索。 |

1 関数または 1 スタック処理の while ごとに最も根拠の揃った 1 件を返します。階乗、フィボナッチ数列、ユークリッドの互除法、再帰二分探索、マージソート・クイックソートなどの分割統治、探索根拠のない数値再帰や `range(n)` だけの再帰、隣接先と無関係なスタック操作は対象外です。`popleft()` や `pop(0)` は末尾の取り出しとして扱いません。

相互再帰、関数やスタックの別名、ジェネレーター内の再帰、全ての制御経路には対応していません。型や実行時の値は検証しないため、木と同じ形で依存関係を展開する処理などを DFS と判定する場合があります。確信度は実測精度を表しません。

## 二分探索・累積和・Union-Find・ダイクストラ法

次のように ID で選択できます。複数の検出器を指定してもパースは入力ごとに 1 回です。

```ts
const result = analyzer.analyze({
  language: "python",
  source,
  detectors: ["binary-search", "prefix-sum", "union-find", "dijkstra"],
});
```

ライブラリは import と呼び出しの両方を確認します。`import bisect as b`、`from bisect import bisect_left as pos` のような別名を解決します。import だけの場合、同名の自作関数だけの場合はライブラリ利用の根拠にしません。通常の代入や引数による名前の上書きも考慮しますが、ワイルドカード import、動的 import、別変数への関数の代入、すべての分岐での名前解決には対応していません。

### 二分探索（binary-search）

- [判定処理](src/detectors/python/binary-search/index.ts) は、while の条件に現れる両端から中点を計算し、中点を使った判定の異なる分岐でそれぞれの端を更新する形を探します。例は `while abs(ok-ng)>1`、`m=(ok+ng)//2`、`if feasible(m): ok=m`、`else: ng=m` です。
- 中点には `(l+r)//2`、切り上げ、右シフト、`l+(r-l)//2`、実数の `(l+r)/2` を使えます。端の更新は中点そのものか中点 ± 1 です。単に両端を 1 ずつ動かすだけの処理は対象外です。
- **high** は配列の中点参照や判定関数の呼び出しを確認した場合、または `bisect_left`、`bisect_right`、`bisect` の呼び出しを確認した場合です。**medium** は `m*m <= n` など中点を使った算術比較です。
- 根拠は `while`、`midpoint`、`decision`、`firstBound`、`secondBound` または `bisect` です。再帰版や固定回数の for は対象外です。配列のソート状態や判定関数の単調性は証明しません。

### 累積和（prefix-sum）

- [判定処理](src/detectors/python/prefix-sum/index.ts) は `s[i+1] = s[i] + a[i]`、`a[i] += a[i-1]`、`s.append(s[-1]+x)`、加算中の値を各回で append する形、および `p.append(a[i] + s)` / `p.append(s + a[i])` の直後に同じ入力項を `s += a[i]` で加算する形を確認します。合計変数への加算だけ、無関係な append と加算の組、配列の差だけでは検出しません。
- 二次元では現在の値に上・左を足して左上を引く包除、または同じ表への縦横 2 方向の累積加算を確認します。構築後に同じ配列の `s[r]-s[l]`、`total = s[r]` の後で `total -= s[l-1]`（条件付き含む）を行う複数文の区間和、または長方形の 4 隅の差を確認できると、`query` に開始行を記録します。
- **medium** は一次元の構築だけを確認した場合です。**high** は区間和の取得まで確認した場合、二次元の構築、または加算の `itertools.accumulate` です。初期値や `operator.add` にも対応し、`max` や乗算の累積は除外します。
- 根拠は `loop`、`update`、任意の `secondAxis`、`query` または `accumulate` です。別関数をまたぐ照会や剰余を含む複雑な更新式は追跡しません。入力の型や区間の大小関係は検証しません。

### Union-Find（union-find）

- [自作実装の判定](src/detectors/python/union-find/custom.ts) では、同じブロックやクラスの中で親配列をたどる根探索と、異なる 2 入力の代表元を同じ親配列で結ぶ処理を照合します。根を自分自身や負のサイズで表す方式、再帰や while、代表元の同時代入にも対応します。単に木の親をたどるだけでは検出しません。
- **medium** は根探索と併合の組、または `atcoder.dsu.DSU(n)` の構築です。**high** は経路圧縮・経路半減、サイズの合算やサイズ・ランク比較も確認した場合、または構築したインスタンスの `merge`、`same`、`leader`、`size`、`groups` を確認した場合です。
- 根拠は `find`、`merge`、任意の `compression`、`balance` または `construct`、`operation` です。親配列を別オブジェクト経由で共有する実装や複数関数に分割した圧縮は見逃すことがあります。比較対象が本当にサイズ・ランクを表すかは静的には確定できません。

### ダイクストラ法（dijkstra）

- [判定処理](src/detectors/python/dijkstra/index.ts) は、while で `heapq.heappop` から取り出した距離と頂点を追います。例は `for v, w in graph[u]`、`nd = cost + w`、`if nd < dist[v]`、`dist[v] = nd`、`heappush(q, (nd, v))` です。逆向きの比較や、改善しないときに continue する形も対象です。
- グリッドでは現在座標と方向から次の座標を作り、移動先の重み・距離・ヒープの座標を照合します。要素は `(距離, y, x)` または `(距離, (y, x))` です。
- **medium** は候補距離の計算、改善判定、距離更新、同じヒープへの再投入が順に揃った場合です。**high** はさらに `if cost > dist[u]: continue` などで古い距離を除外するか、現在地の距離配列を加算元に使う場合です。
- 根拠は `while`、`pop`、任意の `stale`、`neighbors`、`candidate`、`relax`、`update`、`push` です。優先度付きキューの操作だけでは検出しません。自作ヒープ、密グラフの線形探索版、関数に切り出した緩和は対象外です。辺の重みの非負性や最短経路の正しさは検証しません。

## ディレクトリ構成

```text
src/index.ts                 公開 API
src/core/                    型、エラー、Registry、解析の実行
src/parsers/python.ts        WASM 初期化、Parser と Tree の管理
src/detectors/python/bfs/    BFS の登録情報、文と式の判定
src/detectors/python/dfs/    DFS の登録情報、文と式の判定
src/detectors/python/binary-search/  二分探索
src/detectors/python/prefix-sum/     累積和
src/detectors/python/union-find/     Union-Find
src/detectors/python/dijkstra/       ダイクストラ法
src/utils/python/            AST、import、添字、キュー操作の共通処理
src/algorithm_detector/      既存の Python 実装（TypeScript 版から独立）
examples/                    Node.js 用の文法読み込みとデモ
tests/                       core、parsers、detectors、utils ごとのテスト
docs/adding-detector.md      検出器を追加する手順
```

既存の内部 import は `src/python.ts` から `src/parsers/python.ts`、`src/bfs.ts` から `src/detectors/python/bfs/index.ts`、`src/extractQueueVariables.ts` から `src/utils/python/queue.ts` に移動しました。アプリからは公開 API を利用してください。

## 実装上の約束

- 要素を順に取り出すだけの場所（for の対象、キューやスタックに入れる値、同時代入）では、リストとタプルを同じ意味として扱います。添字、集合の要素、`+` での連結では区別します。前者は [ast.ts](src/utils/python/ast.ts) の `isSequence` と `parts`、後者は `keyParts` と `keyNames` を使います。
- `inspectPython` のコールバックは同期処理に限定します。Node や Tree を返したり保持したりせず、必要な特徴だけを返します。低水準の `createPythonParser` を直接使う場合は呼び出し元で `parser.delete()` を実行します。
- テストには自作の例だけを使います。ブラウザ公開前に処理時間や通信・保存の検証が必要です。現時点では Worker やタイムアウトはありません。
- 本人が担当する基本ルールと既存 Python ファイルを無断で変更しません。実装や仕様を変更したら同じ変更内で README も更新します。

## 検証状況

DFS・累積和・BFS 検出器の精度改善と不完全 BFS 診断情報の追加を行い、回帰テスト 63 件を追加して Vitest 全 419 件と TypeScript 型チェック・デモ実行が成功しました。開発者ローカルの実コード 108 件（改善用データ）でも誤検出 0 件を維持しつつ検出漏れを大幅に改善しています（改善用データに対する確認であり、未知コードに対する精度保証ではありません）。

リストとタプルの扱いを6検出器で見直し、テストを47件追加して Vitest 全356件と TypeScript 型チェックが成功しました。

4 検出器の追加時点で Vitest 全 309 件と TypeScript 型チェックが成功しました。既存 171 件に [二分探索 30 件](tests/detectors/python/binary-search.test.ts)、[累積和 36 件](tests/detectors/python/prefix-sum.test.ts)、[Union-Find 31 件](tests/detectors/python/union-find.test.ts)、[ダイクストラ法 39 件](tests/detectors/python/dijkstra.test.ts)、公開 API 2 件を追加しました。公開 API では 6 種類の同時検出・単独実行・import の分離を確認しています。

Node.js 24 で `pnpm test`（Vitest）と `pnpm typecheck` を実行します。[公開 API](tests/core/api.test.ts)、[登録と選択](tests/core/registry.test.ts)、[リソース管理](tests/core/resources.test.ts)、[構文解析](tests/parsers/python.test.ts)、[キュー抽出](tests/utils/extractQueueVariables.test.ts)、[BFS](tests/detectors/python/bfs.test.ts)、[DFS](tests/detectors/python/dfs.test.ts) が対象です。実際の提出に対する検出精度や Vercel 上の動作は未検証です。
