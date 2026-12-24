# algorithm-detector

[AlgoNote](https://github.com/ikumiw0613-sys/AtCoder-study) 向けの静的解析ライブラリです。現在は TypeScript と web-tree-sitter で Python のサンプルを構文木に変換する段階です。BFS 判定・C++・ブラウザ連携は未実装です。

## 始め方

Node.js 24 と pnpm 11.25.0 を使います。配布済みの WASM を読み込むためネイティブビルドは不要です。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm demo
pnpm typecheck
pnpm test
```

デモは [examples/inspect.ts](examples/inspect.ts) の固定サンプルから、最上位の構文の種類だけを表示します。

```text
[ 'import_from_statement', 'expression_statement', 'while_statement' ]
```

## 最初の練習

1. デモの root.namedChildren を見て、なぜ popleft の呼び出しが一覧にないか考えます。
2. while_statement の子を調べ、ループ内の呼び出しを見つけます。
3. 次に、同じキューを操作する例と、異なる変数を操作する例をテストにします。キュー操作だけで BFS と判定しないようにします。

## 実装上の約束

- [src/python.ts](src/python.ts) は文法のバイト列を受け取ります。ローカルファイルの読み込みは Node.js 用の [examples/setup.ts](examples/setup.ts) に分けています。
- inspectPython のコールバックは同期処理に限定します。終了時に構文木を解放するので Node や Tree を返したり保持したりせず、必要な特徴だけを返します。最後に呼び出し元で parser.delete() を実行します。
- 提出本文を実行・送信・保存・ログ出力しません。テストには人工的な例だけを使います。入力上限は暫定で UTF-16 の 128,000 コード単位です。ブラウザ公開前に Worker での時間制限と通信・保存の検証が必要です。
- 本人が担当する基本ルールと既存 Python ファイルを無断で変更しません。実装や仕様を変更したら同じ変更内で README も更新します。

## 検証状況

Node.js 24 でデモ、型検査、[Vitest 5件](tests/python.test.ts) を確認。構文の取得、例外を起こす文の静的な読み取り、構文エラー、サイズ制限、処理失敗後の再利用が対象です。検出精度や Vercel 上の動作は未検証です。
