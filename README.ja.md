> 历史版本说明：下方安装版本与图片可能为旧版。Agent Web Plus 当前源码的安装、Codex 配置与兼容说明以 [README.md](README.md) 为准。

# Agent Web Plus

[English](./README.md) | [简体中文](./README.zh-CN.md) | [Русский](./README.ru.md)

Agent Web Plus は、**Pi Agent** と **Codex** の双方に対応した統合ローカル Web ワークスペースです。ワークスペースには、[pi コーディングエージェント](https://github.com/earendil-works/pi)（`@earendil-works/pi-coding-agent`）向けの **Pi Web Plus** と、[Codex CLI](https://github.com/openai/codex) 向けの **Codex Web Plus** の 2 つのエントリが含まれます。これらは単一の Web ワークスペース（共通フロントエンド・同一サーバープロセス）を共有しており、別々にインストールする必要はありません。

画面左上のエージェント切り替えメニューの実際の項目名は **Pi Agent** と **Codex** であり、ワンクリックで Pi Web Plus と Codex Web Plus の各エントリを切り替えられます。ブラウザーから会話の検索と再開、エージェントの実行、モデルやリソースの設定、プロジェクトファイルの確認を行えます。

> **注記**：外部アップストリームの静的デモは旧アップストリーム版の画面であり、組み込み拡張機能を備えた **Agent Web Plus**（[`koxircom/agent-web-plus`](https://github.com/koxircom/agent-web-plus) より配布）とは異なります。

![構造化された Markdown、ツール呼び出し、プロジェクトナビゲーションとともに pi セッションを表示する Pi Web](docs/screenshot2.png)

## 機能

- **オブシディアン・インセット UI と操作性**：グラファイト外枠と丸角オブシディアンキャンバスの二層構成、モノクロ白アクセント、右クリック複数選択＆`Shift+Click` 連続選択、アイコン式ツール安全承認メニューを搭載。
- **マルチユーザー 4 層 ACL・Git 納品・LSP 最適化**：メール/bcrypt 認証と権限ワークベンチ、Git Commit/Push/PR 配信カプセルと MultiDiff レビュー、Artifacts プレビュー、適応型 LSP 自動制御、高速プリウォームキャッシュに対応。
- **セッションワークスペース**：プロジェクトごとに会話を閲覧、再開、名前変更、エクスポート、削除し、実行状態、コンテキスト使用量、コスト、コンパクション情報を確認できます。
- **2 種類の分岐**：**New session** は以前のメッセージから独立したセッションファイルを作成し、**Edit from here** は現在のセッション内にブランチを作成します。
- **プロジェクトファイルツール**：ファイルの閲覧とアップロード、Git Diff の確認、ソース、Markdown、画像、音声、PDF、DOCX のプレビューに対応し、変更時は自動更新されます。
- **Git worktree**：同じリポジトリのセッションをまとめたまま、サイドバーからチェックアウトを切り替えられます。
- **Web での設定**：Pi Web を離れずに、Provider のログインと API Key、モデル、モデルテスト、プラグインパッケージ、スキルを管理できます。
- **英語、簡体字中国語、繁体字中国語の UI**：初回はブラウザーの言語に従い、トップバーから言語を切り替えられます。

## クイックスタート

Agent Web Plus には Node.js 22.19.0 以降（`node >=22.19`）が必要です。`node --version` でバージョンを確認してから、[`koxircom/agent-web-plus` GitHub Releases](https://github.com/koxircom/agent-web-plus/releases) の公式 `.tgz` パッケージをグローバルにインストールして推奨コマンド `agent-web` を起動します（互換コマンド `pi-web` も引き続き利用可能です）：

```bash
npm install -g https://github.com/koxircom/agent-web-plus/releases/download/v1.30.13/agent-web-plus-1.30.13.tgz
agent-web
```

> **重要**：バージョン 1.4.10 より、公式リリースの標準パッケージ名は `agent-web-plus-<version>.tgz` に統一されました（以前の `pi-web-plus-*.tgz` は履歴互換資産として保持されます）。互換性維持のため `package.json` 内のパッケージ名は `@agegr/pi-web` のままですが、Agent Web Plus は [`koxircom/agent-web-plus` GitHub Releases](https://github.com/koxircom/agent-web-plus/releases) の `.tgz` アセットからのみ配布されます。外部の旧アップストリーム版が誤ってインストールされるのを防ぐため、**公開 npm レジストリからは `@agegr/pi-web` を取得・インストールしないでください**。

サーバーの準備が整うと、CLI はブラウザーを自動的に開こうとします。開かない場合は [http://127.0.0.1:30141](http://127.0.0.1:30141) にアクセスしてください。Agent Web Plus はデフォルトで `127.0.0.1` のみをリッスンします。

モデル Provider が未設定の場合は、**Models** パネルを開いてログインするか API Key を追加してください。

上記のコマンドは `v1.30.13` のアセット（`agent-web-plus-1.30.13.tgz`）を例にしています。利用可能なパッケージは Releases で確認してください。特定バージョンのインストールやアップグレードを行う場合は、実行中のプロセスを `Ctrl+C` で停止し、URL 内のバージョンを [GitHub Releases](https://github.com/koxircom/agent-web-plus/releases) 上の対象バージョン `<version>` に置き換えて再実行してください：

```bash
npm install -g https://github.com/koxircom/agent-web-plus/releases/download/v<version>/agent-web-plus-<version>.tgz
```

アンインストールするには `npm uninstall -g @agegr/pi-web` を実行します。

## 設定

ポートとホスト名では、コマンドラインオプションが対応する環境変数より優先されます。`--no-open` と `PI_WEB_NO_OPEN=1` は、どちらを指定してもブラウザーの自動起動が無効になります。`pi-web --help`（または `-h`）で起動オプションを表示して終了します。未知のオプションはエラーで終了します。

| オプションまたは環境変数 | 用途 | デフォルト |
| --- | --- | --- |
| `--help`、`-h` | 起動オプションを表示して終了 | — |
| `--port <port>`、`-p <port>`、または `PORT` | サーバーポート | `30141` |
| `--hostname <host>`、`-H <host>`、または `PI_WEB_HOSTNAME` | バインドするホスト名 | `127.0.0.1` |
| `--no-open` または `PI_WEB_NO_OPEN=1` | ブラウザーを自動的に開かない | 自動的に開く |
| `PI_WEB_ALLOWED_HOSTS` | 追加で許可するプロキシまたはカスタムホスト名。複数指定はカンマ区切りで完全一致 | 未設定 |
| `PI_WEB_PASSWORD` | ブラウザーのパスワードログインを有効化。API はユーザー名 `pi` の Basic Auth も利用可能 | 認証なし |

例：

```bash
pi-web --help
pi-web -p 8080 -H 0.0.0.0 --no-open
```

### リモートアクセス

ループバック以外のアドレスにバインドすると、高い権限の操作を実行できるエージェントがネットワークに公開されます。信頼できる LAN で使用する場合も、十分に長いランダムなパスワードを設定してください：

```bash
PI_WEB_PASSWORD='十分に長いランダムなパスワード' agent-web --hostname 0.0.0.0
```

パスワード認証は接続を暗号化しません。平文 HTTP で Agent Web Plus をインターネットに公開せず、信頼できるリバースプロキシによる HTTPS または信頼できる VPN を使用してください。リバースプロキシが外部ホスト名を転送する場合は、その名前を完全一致で `PI_WEB_ALLOWED_HOSTS` に追加します。この許可リストは Agent Web Plus のバインド先を変更しません。

### HTTP プロキシ

サーバー側のモデルリクエストと API リクエストは、標準の `HTTP_PROXY`、`HTTPS_PROXY`、`NO_PROXY` 環境変数を使用します。

macOS または Linux（[GitHub Release の `.tgz` パッケージ](https://github.com/koxircom/agent-web-plus/releases/download/v1.30.13/agent-web-plus-1.30.13.tgz)からインストールして起動）：

```bash
npm install -g https://github.com/koxircom/agent-web-plus/releases/download/v1.30.13/agent-web-plus-1.30.13.tgz
HTTP_PROXY=http://127.0.0.1:7890 \
HTTPS_PROXY=http://127.0.0.1:7890 \
NO_PROXY=localhost,127.0.0.1 \
agent-web
```

Windows PowerShell：

```powershell
npm install -g https://github.com/koxircom/agent-web-plus/releases/download/v1.30.13/agent-web-plus-1.30.13.tgz
$env:HTTP_PROXY = "http://127.0.0.1:7890"
$env:HTTPS_PROXY = "http://127.0.0.1:7890"
$env:NO_PROXY = "localhost,127.0.0.1"
agent-web
```

## 注意事項

- **エージェントデータ**：Pi Web はデフォルトで `~/.pi/agent` の pi データを読み込みます。セッションファイルは `sessions/<encoded-cwd>/<timestamp>_<uuid>.jsonl` にあります。別の pi エージェントディレクトリを使用するには `PI_CODING_AGENT_DIR` を設定してください。
- **ファイルシステムへのアクセス**：Pi Web はエージェントデータディレクトリと、セッションに記録された作業ディレクトリを読み取れる必要があります。既存の pi セッションを共有する場合は、pi と同じファイルシステム環境で Pi Web を実行してください。
- **共有設定**：Models パネルは pi のモデル、設定、認証情報ストレージを使用するため、変更は両方のインターフェースに反映されます。
- **ファイルアクセスの範囲**：ファイルブラウザーは、Pi Web で選択した作業ディレクトリと、既知のプロジェクトまたはセッションルートに限定されます。汎用のファイルシステムブラウザーではありません。
- **Git worktree**：スイッチャーの表示条件、worktree の作成、削除時の動作については [Worktrees in Pi Web](./docs/worktrees.md) を参照してください。

## 開発

```bash
npm install
npm run dev
```

開発サーバーは [http://127.0.0.1:30141](http://127.0.0.1:30141) で動作します。一般的なチェックは次のコマンドで実行します：

```bash
npm test
node_modules/.bin/tsc --noEmit
npm run lint
```

通常の開発中は `next build` または `npm run build` を実行しないでください。`.next/` に書き込まれ、開発サーバーに影響する可能性があります。ビルドはリリース作業時にのみ実行してください。

コントリビューター向けガイド：[Internationalization](./docs/i18n.md) と [Release process](./docs/release.md)。

## リポジトリ構成

```text
app/             Next.js UI と API ルート
components/      React UI コンポーネント
hooks/           クライアントの状態と操作に関する hooks
lib/             セッション、エージェント、モデル、ファイル、Git、セキュリティのロジック
public/          静的アセットと PWA ファイル
bin/             npm CLI エントリポイントと起動オプションの解析
docs/            ユーザーおよびコントリビューター向けの個別ガイド
demo/            GitHub Pages で公開する静的デモ（demo/README.md を参照）
```

アーキテクチャの説明と詳細なファイルマップについては [AGENTS.md](./AGENTS.md) を参照してください。

## ライセンス

[MIT](./LICENSE)
