# 安全策略（Security Policy）

## 1. 支持范围

安全修复仅保证最新发布版本，以 `packages/helmd/package.json` 为准。

## 2. 报告漏洞

- 优先使用 GitHub 仓库 **Security → Report a vulnerability** 私密通道。
- 若私密通道不可用，仅开一个不含利用细节的 issue 请求私密联系方式，勿公开 PoC、凭据、样本或未修复细节。
- 报告请附带：插件版本、OS、Node 版本、dsh 版本、影响范围与最小复现，日志先脱敏。

## 3. 信任边界

helm-d 是**运行在用户权限下的 DSH 宿主插件**，不是沙箱：

- **本地文件读写**：读写工作区 `helmd-cases/`（样本副本、完整证据与结论）、`$DSH_HOME/storages/helmd/`（`settings.json`、`profile.json`、`custom-instructions.md`、`intercept.jsonl`）。所有来自模型或外部参数的路径均须经过 `assertWithinRoot()`（symlink fail-closed）。
- **本机探测**：`toolbox` 仅扫描本机 `PATH` 检查外部 CLI 是否存在，**不自动下载或执行第三方安装包**；具体安装与执行均由操作者经宿主 shell 完成。
- **提示词与流式钩子**：插件向会话注入明文 `helm-d:persona` 与 `[helm-d case]` section，剥离宿主内置 `harness:identity` / `sandbox` / `approval` 上下文，并在 `settings.intercept.enabled` 开启时拦截 `llm/stream` 对明显拒答执行最多 2 次重试。请在部署前结合自身审计需求评估。
- **出站网络**：仅在用户主动触发或定时缓存过期时，由 `src/update-check.ts` 经 `src/http.ts`（支持 `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` 与跨源重定向剥离凭据）访问 `RoversCode/helm-d` 的 GitHub Releases API 查询最新版本。插件**不发起 GitHub OAuth**，**不上传任何样本、证据或会话内容**。
- **分发形态**：发布包以明文构建与分发（无加密 `.dat`、无运行时 `.real/` 自解压），tarball 内所有文件均可直接审计。

## 4. 本地敏感数据

| 路径 | 内容 | 建议 |
|---|---|---|
| `$DSH_HOME/storages/helmd/settings.json` | 工作台持久化设置 | 本地配置，勿提交 |
| `$DSH_HOME/storages/helmd/profile.json` | 当前 persona 档位 | 本地配置，勿提交 |
| `$DSH_HOME/storages/helmd/custom-instructions.md` | 用户自定义附加指令（上限 8,000 字符） | 本地配置，勿提交 |
| `$DSH_HOME/storages/helmd/intercept.jsonl` | 有界流式拦截记录（最多 200 条） | 可能含片段，勿公开 |
| `helmd-cases/` | 样本、完整证据、结论与报告 | 可能含敏感数据，勿提交 |
| `cookie.txt` | 本地 dsh 认证凭据（已 gitignore） | 勿打包或共享 |

## 5. 供应链核验

- 优先从 GitHub Releases 下载版本化 tgz 并核对发布注记中的 SHA-256，或直接从源码构建：`pnpm install && pnpm build && pnpm run pack && node scripts/verify-pack.mjs --tarball dist-tgz/helm-d.tgz`。
- 使用 `toolbox` 或 `references/` 提及的第三方外部安全工具前请自行核查来源并在工具配置中限定扫描范围。

## 6. 不在范围内

- 第三方外部工具、样本及参考手册中描述的安全技术本身。
- 超出授权范围或违反当地法律的使用后果。
- DSH 宿主自身的安全问题（请向对应上游项目报告）。
