# 贡献指南（Contributing）

> 架构详情、单一事实源与发布门禁见 [docs/development.md](docs/development.md)；安全边界见 [SECURITY.md](SECURITY.md)。

## 1. 本地验证命令

```bash
corepack enable
pnpm install
pnpm build
pnpm typecheck
pnpm test:checks
node scripts/test-gen-preset.mjs
```

涉及打包或发布清单时追加：

```bash
pnpm run pack
node scripts/verify-pack.mjs --tarball dist-tgz/helm-d.tgz
```

汇报验证结果时如实区分 `PASS` 与 `SKIP`（无 `dsh` 宿主时，真实宿主检查会 `SKIP`，不可记为 `PASS`）。

## 2. 代码与安全约定

- **最小改动**：只修改任务所需代码，不顺手格式化或重构无关文件。
- **严禁手改生成物**：`packages/helmd/preset.generated.patch.yml` 由 `node scripts/gen-preset.mjs` 生成；不向仓库提交 `*.dat`、`dist/`、`dist-tgz/`、`helmd-cases/`、`cookie.txt`、`probe/`。
- **严格类型**：保持 `strict`、`noUnusedLocals`、`noUnusedParameters`、`noImplicitOverride`、`noFallthroughCasesInSwitch` 零报错。
- **错误处理**：不吞掉影响数据一致性的错误（如配置/证据写盘失败必须显式报错）；UI 失败给出可见提示。
- **路径围栏**：任何外部输入路径必须经 `assertWithinRoot()`（symlink fail-closed）。
- **行为测试**：行为变更须附带在错误实现上会变红的检查（`scripts/checks/*.check.mjs`）；runtime hook 改动需覆盖正常路径、失败路径与 dispose 清理。

## 3. 同步清单

| 改动 | 同一变更内同步 |
|---|---|
| 工具增删 / 改名 | `README.md` / `README.en.md`、`AGENTS.md`、`presets/profiles/ds4.1f.md`、`scripts/checks/tool-catalog.check.mjs` |
| persona 档位 | `presets/profiles/*.md`、`src/profile.ts`、`client.js`、`scripts/checks/profile-switch.check.mjs`、README |
| 实战手册增删改 | 保持 YAML frontmatter（`title` / `domain` / `tags` / `summary`），确保 `route-signals.check.mjs` 与 `verify-pack.mjs` 通过 |
| 打包白名单 | `packages/helmd/package.json#files`、`scripts/pack.mjs`、`scripts/verify-pack.mjs` |
| 版本号 | `packages/helmd/package.json`、`README.md` / `README.en.md` 安装 URL、`CHANGELOG.md`、Git tag |
| 出站行为 / 信任边界 | `SECURITY.md` |

## 4. 提交与许可

- 提交信息建议使用 Conventional Commits（`feat:`、`fix:`、`refactor:`、`docs:`、`test:`、`chore:`）。
- 提交 PR 即表示你同意以 `AGPL-3.0-or-later` 授权该贡献，并确认对涉及攻击性参考内容的用途与分发边界符合 [DISCLAIMER.md](DISCLAIMER.md) 与所在地法律。
