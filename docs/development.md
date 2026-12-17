# 开发与发布指南（helm-d）

> 面向在 `RoversCode/helm-d`（基于上游 [ADWMC/helm-d](https://github.com/ADWMC/helm-d) `v0.7.2` 二次开发）仓库内开发、测试与打发布包的贡献者和维护者。
> 贡献规范见 [CONTRIBUTING.md](../CONTRIBUTING.md)；安全边界见 [SECURITY.md](../SECURITY.md)。

## 环境

| 项 | 要求 |
|---|---|
| Node | `>= 22.19.0`（`.nvmrc` 钉 `22.19.0`） |
| pnpm | `11.7.0`（`package.json#packageManager`） |
| 宿主 | 已安装 `dsh` 才能运行依赖真实宿主的检查（无宿主时对应项 `SKIP`） |

```bash
corepack enable
pnpm install
pnpm build
pnpm typecheck
pnpm test:checks
```

## 仓库结构

仓库采用单发布包结构（保留 `packages/helmd` 子路径以兼容社区商店登记）：

| 路径 | 职责 |
|---|---|
| `packages/helmd/src/` | 插件 TypeScript 源码（20 个模块）：宿主入口 `health.ts`、Agent 入口 `index.ts`、12 路径 `api-routes.ts`、Case 引擎 `case.ts` / `case-context.ts`、知识检索 `router.ts`、智能环境与手册提示 `runtime-context.ts`、工具探测 `toolbox/`、双锚点三档 persona `profile.ts`、用户自定义指令 `custom-instructions.ts`、软拒答流式重试 `llm-stream-hook.ts`、代理 HTTP `http.ts`、SemVer 更新检查 `update-check.ts` |
| `packages/helmd/client.js` | Web 工作台前端（4 个 Tab：Case / 破甲含自定义指令编辑器 / 工具 / 设置，纯 `React.createElement` + DSH `--dsw-*` token） |
| `packages/helmd/presets/profiles/` | 明文三档 persona：`ds4.1f.md`（基线）、`stealth.md` / `redteam-max.md`（`--- extends: ds4.1f ---` 叠加） |
| `packages/helmd/references/` | 52 篇精选明文实战手册（7 域：`core` / `native` / `mobile` / `web` / `protocol` / `malware` / `ai-security`），带 YAML frontmatter，由 `router.ts` 运行时直接建索引并检索 |
| `scripts/` | `gen-preset.mjs`（生成 `preset.generated.patch.yml`）、`pack.mjs`（跨平台隔离 staging 打包）、`verify-pack.mjs`（tarball 校验）、`update.sh` / `update.ps1`、`checks/`（24 项检查集）、`eval/`（15 题离线与真实模型评测套件，不打进发布包） |

## 单一事实源

| 数据 | 唯一编辑点 | 派生 / 消费 |
|---|---|---|
| 运行时 persona | `packages/helmd/presets/profiles/{ds4.1f,stealth,redteam-max}.md` | `src/profile.ts` 直接明文读取；`POST /api/helmd/profile` 原地热切换 |
| preset 平台行 | 宿主 `standard.patch.yml` + `scripts/gen-preset.mjs` | `packages/helmd/preset.generated.patch.yml`（禁止手改） |
| 实战参考手册 | `packages/helmd/references/**/*.md` | `src/router.ts` 运行时按 frontmatter 建索引，支持 `search_references` / `read_reference` |
| 注册工具清单 | `src/router.ts`、`src/tools/caseflow.ts`、`src/tools/toolbox.ts` 的 `defineTool`（共 8 个工具） | `scripts/checks/tool-catalog.check.mjs` |
| 用户设置 | `$DSH_HOME/storages/helmd/settings.json` | `src/settings.ts` 原子读写，启动时不覆写 |
| 版本号 | `packages/helmd/package.json` | README 安装 URL / `CHANGELOG.md` / Git tag |

## 宿主运行时契约

- 当前适配基线为 DeepSeek Harness **`0.3.0-rc.3`**（同步覆盖 `0.2.0-rc.1` – `0.2.3-alpha.4`、`0.3.0-alpha.1` – `0.3.0`）；仓库内 `preset.generated.patch.yml` 与 `0.3.0-rc.3` 的 `standard.patch.yml`（`c218f397bd59`，使用 `dsh-tool-document`）完全一致，并兼容 `0.3.0-rc.3` 新增的 `dsh-tool-registry-native`、`dsh-working-directory-context` 与 `webServer` owner 鉴权模型。
- Cordis 4 生命周期约束：插件静态 `inject` 使用数组（禁止 `{ optional: [...] }` 对象写法，Cordis 4 会把 `optional` 视作必需服务名导致插件永久 pending）；卸载清理统一通过 `onContextDispose(ctx, fn)`（优先 `ctx.effect(() => fn)`，Cordis 4 不触发 `ctx.on('dispose')`）。
- 动态 prompt section 必须经 `literalSection()` 提供有限数值 `order`、`text` 与 `interpolate: false`；撤回时显式传空字符串，防止新版宿主保留旧指令。
- 宿主双入口保持稳定：`.` → `dist/health.js`（宿主面 API 与健康检查），`./agent` → `dist/index.js`（Agent 工具与 Hooks），`./client` → `client.js`。
- 所有模型或用户输入拼出的文件路径必须通过 `assertWithinRoot()`（symlink fail-closed）。
- `packages/helmd/client.js` 仅使用 `scripts/checks/fixtures/dsh-ui-tokens.json` 登记的 `--dsw-*` token（455 项并集，已对照 `0.3.0-rc.3` 前端 CSS 与主题模块 453 项核验零缺失），且组件内所有 React Hooks 必须无条件声明于顶部。

## 打包与发布

打包脚本 `scripts/pack.mjs` 跨平台支持 macOS / Linux / Windows，在独立临时 staging 目录完成组装，**不会破坏或修改开发用的 `packages/helmd/dist/`**，也不再生成或提交加密 `.dat` 二进制文件。

```bash
# 本地验证全流程
pnpm build
pnpm typecheck
pnpm test:checks
node scripts/test-gen-preset.mjs

# 打包并校验 tarball（产出 dist-tgz/ 下的 3 个 tgz 及 SHA-256）
pnpm run pack
node scripts/verify-pack.mjs --tarball dist-tgz/helm-d.tgz
```

### 自动发布（GitHub Actions）

仓库已配置 `.github/workflows/release.yml`：当推送与 `packages/helmd/package.json#version` 一致的 SemVer tag（如 `git tag v0.8.0 && git push origin v0.8.0`）或在 Actions 页面手动触发时，会自动执行全量验证、明文打包，并创建 GitHub Release 上传 3 个 `.tgz` 与 `SHA256SUMS.txt`（已存在同名 tag 的 Release 不会被静默覆盖）。

### 发布门禁

1. `git status` 干净，不含 `dist-tgz/`、`helmd-cases/`、`cookie.txt`、`*.dat`、`probe/`。
2. `pnpm build && pnpm typecheck && pnpm test:checks && node scripts/test-gen-preset.mjs && pnpm run eval` 通过（无 `dsh` 宿主时，宿主依赖项记为 `SKIP`，不记为 `PASS`）。
3. `pnpm run pack && node scripts/verify-pack.mjs --tarball dist-tgz/helm-d.tgz` 通过（校验必选文件齐全、无 `.dat` / `.map` / `.real/` / `eval/`）。
4. 版本号为合法 SemVer，tag 严格等于 `v<version>`；同步 `CHANGELOG.md` 与 README / README.en 版本化下载 URL（禁止使用 `releases/latest/download/*`）。
5. 推送 `main` 与 `v<version>` tag 触发 `.github/workflows/release.yml` 自动上传 3 个 tgz 资产与 `SHA256SUMS.txt`；发布后不覆盖同名已上传 asset。
6. 如本机装有 `dsh`（或 DeepSeek Harness Desktop），安装对应 tarball 核验健康检查与冷启动。
