<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/helm-d-dark.svg">
  <img src="assets/helm-d-light.svg" width="104" alt="helm-d icon">
</picture>

# helm-d

**DeepSeek Harness 的安全分析工作流插件。**

8 个零摩擦核心工具 · 52 篇精选实战手册 · 可恢复 Case 与完整证据链 · 三档 persona 热切换

[![Release](https://img.shields.io/github/v/release/ADWMC/helm-d?style=flat-square&label=release)](https://github.com/ADWMC/helm-d/releases)
[![Stars](https://img.shields.io/github/stars/ADWMC/helm-d?style=flat-square&logo=github&label=stars)](https://github.com/ADWMC/helm-d/stargazers)
[![CI](https://github.com/ADWMC/helm-d/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/ADWMC/helm-d/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-AGPL--3.0-blue?style=flat-square)](LICENSE)
[![Telegram](https://img.shields.io/badge/Telegram-%40helm__xD-26A5E4?style=flat-square&logo=telegram&logoColor=white)](https://t.me/helm_xD)

[安装](#安装) · [快速上手](#快速上手) · [工作台](#工作台) · [工具](#工具) · [文档](#文档) · [English](README.en.md)

</div>

> **仅用于自有资产或已获授权的安全评估。** 完整法律条款见 [DISCLAIMER.md](DISCLAIMER.md)。

## 它是什么

helm-d 是 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的插件，不修改宿主二进制，通过 Cordis 钩子提供四项聚焦能力：

- **8 个开箱即用的编排工具**：首轮直接暴露全部工具（无首轮门禁墙），覆盖知识检索、Case 生命周期、完整证据保存、结论记录与本地专业工具探测。
- **可恢复 Case 与防跑偏证据链**：通过外部专业工具在宿主 shell 执行分析，用 `save_evidence` 完整落盘原文与 SHA-256（大输出自动引导文件重定向直存），动态上下文持续锚定当前目标、证据与结论清单，并导出原始 Markdown 报告与 SARIF 2.1.0。
- **零门禁智能提示与 52 篇精选实战手册**：覆盖 `core` / `native` / `mobile` / `web` / `protocol` / `malware` / `ai-security`；会话自动异步探测本机已装 CLI，命中高置信安全场景时仅提示 1–2 行手册索引（非安全对话零噪声），按需读取，不塞进 system prompt。
- **双锚点三档 persona + 最高优先级自定义指令 + 软拒答重试**：`ds4.1f` / `stealth` / `redteam-max` 前后双锚点热切换，工作台支持持久化「自定义附加指令」实时生效；流式钩子支持 220 字符延迟/软拒答捕获与技术输出零延迟放行。

## 安装

**前提**：Node >= 22.19，已安装 [`dsh`](https://github.com/deepseek-ai/deepseek-harness) CLI。

```bash
dsh plugin --profile web add https://github.com/ADWMC/helm-d/releases/download/v0.7.2/helm-d.tgz
dsh web
```

> 安装与更新请始终使用带 `vX.Y.Z` 的版本化 URL。`releases/latest/download/*` 是滚动地址，发版后会导致 pnpm lockfile sha512 失配（`ERR_PNPM_TARBALL_INTEGRITY`）。排障见 [安装故障排查](docs/install-troubleshooting.md)。

## 快速上手

1. 新建 DSH 会话，将 Agent 预设切换为 **helmd**。
2. 直接下达安全分析任务即可（发送 `helmd` 仍可用于快速连通性确认）。
3. 典型分析闭环：

```text
search_references(query) / read_reference(path)
  → begin_case(goal, samples)
  → 宿主 shell 运行专业工具（可用 toolbox 探测本机已装工具与安装命令）
  → save_evidence(label, content/file, cmd)   # 完整落盘 evidence/（E-001…）
  → record_finding(title, severity, detail, evidence_ids, repro_cmd)
  → end_case(summary, outcome)
```

- `record_finding` 会校验所有引用的 `E-xxx` 编号在磁盘上真实存在，并要求提供可复现的 `repro_cmd`。
- 传入已有 `id`（如 `F-001`）可直接更新既有结论；上下文压缩或重连后，用 `case_status` 即可从磁盘恢复。

## 工作台

点击 DSH 会话顶部 `helmd 工作台` 打开侧边栏（四个高频 Tab，按当前页按需拉取，无后台高频轮询风暴）：

- **Case（默认首页）**：展示当前会话绑定的案件；未绑定时支持**一键绑定**磁盘上的历史 Case；已绑定时支持严重度/状态筛选、结论分诊（`verified` / `false_positive` / `candidate` / `fixed`）、**点击 `E-xxx` 在线预览证据原文**，以及一键下载原始 `.md` 报告与 `.sarif.json`。
- **破甲（Profile）**：`ds4.1f`（默认）/ `stealth`（轻量只读优先）/ `redteam-max`（全链路交付）三档热切换，内置**自定义附加指令（最高优先级）**编辑器与一键偏好标签，保存后零重启生效。
- **工具（Tools）**：36 款主流跨平台安全 CLI 目录，探测本机 PATH 安装状态，按当前系统（macOS / Linux / Windows）显示对应安装命令并支持一键复制。
- **设置（Settings）**：流式拒答自动重试开关（单一持久配置，重启不丢失）、拦截统计与近期日志、版本信息与按需更新检查（自动生成目标最新版本的卸载+安装命令）。

<details>
<summary>三档 persona 说明</summary>

| Profile | 定位 | 源文件 |
|---|---|---|
| **ds4.1f** | 默认通用安全分析主档 | `packages/helmd/presets/profiles/ds4.1f.md` |
| **stealth** | 轻量 / 只读优先 / 单目标收敛 | `packages/helmd/presets/profiles/stealth.md` |
| **redteam-max** | 全链路验证 / 成套交付 | `packages/helmd/presets/profiles/redteam-max.md` |

三档均为仓库内明文 Markdown，切换时原地 dispose 旧 section 并重注册，无需重启宿主。

</details>

## 工具

共注册 **8 个工具**，首轮即全部可用：

| 分类 | 工具 | 作用 |
|---|---|---|
| **知识检索** | `search_references` | 按中英文关键词/领域检索 52 篇实战手册 |
| **知识阅读** | `read_reference` | 读取指定手册正文（默认单次 400 行，无分页回执门禁） |
| **Case 管理** | `begin_case` | 创建并绑定案件工作区，计算样本哈希 |
| **Case 恢复** | `case_status` | 查看当前案件或按名称绑定/恢复磁盘历史案件 |
| **证据入链** | `save_evidence` | 完整保存原始工具输出或文件到 `evidence/` 并记录命令与 SHA-256 |
| **结论记录** | `record_finding` | 新增或按 `id` 更新结论，强制校验 `evidence_ids` 存在性与 `repro_cmd` |
| **案件收尾** | `end_case` | 以结构化 `outcome` 结案并生成 `report.md` |
| **工具探测** | `toolbox` | 检索安全工具目录、探测本机已装 CLI 并提供跨平台安装提示 |

## 兼容性、更新与卸载

| 项 | 要求 |
|---|---|
| DSH | 兼容 `0.2.0-rc.1` – `0.2.2-rc.5`、`0.2.3-alpha.1` – `.4`、`0.3.0-alpha.1`、`0.3.0-rc.1` / **`0.3.0-rc.2`**（及 `0.3.0`）；内置 preset 基线为 `0.3.0-rc.2`（`dsh-tool-document`），已在隔离环境实测 `0.3.0-rc.2` 安装、冷启动、HTTP API、8 工具执行与 24/24 检查（真实浏览器渲染与真实模型会话未验证） |
| Node | 插件 `>= 22.19.0`；DSH `0.3.0-rc.2` 声明 `^24.22.3 \|\| >= 26.13.1` |
| 平台 | macOS / Linux（`bash`）、Windows（`pwsh`） |

```bash
# 更新：先卸载旧版，再安装目标版本（请替换为目标 Release tag）
dsh plugin --profile web remove @adwmc/helm-d
dsh plugin --profile web add https://github.com/ADWMC/helm-d/releases/download/v0.7.2/helm-d.tgz

# 卸载
dsh plugin --profile web remove @adwmc/helm-d
```

## 文档

- [安装故障排查（ERR_PNPM_TARBALL_INTEGRITY）](docs/install-troubleshooting.md)
- [开发与发布指南](docs/development.md)
- [贡献指南](CONTRIBUTING.md)
- [安全策略与信任边界](SECURITY.md)
- [更新日志](CHANGELOG.md)
- [实战案例：BoosterX .NET 许可绕过](docs/case-studies/boosterx-dotnet-license-bypass.md)

## 社区与赞助

- 问题反馈：[GitHub Issues](https://github.com/ADWMC/helm-d/issues)
- 社区收录：[dshfind](https://dshfind.com/zh/plugins/ADWMC/helm-d) · [DeepSeek Harness Plugin](https://deepseek-harness-plugin.com/plugins/helm-d/) · [awesome-dsh-plugin](https://awesome-dsh-plugin.com/p/ADWMC/helm-d--packages-helmd/)

<details>
<summary>赞助商与致谢（展开）</summary>
<br/>

<table>
<tr>
<td width="180" align="center" valign="middle"><a href="https://github.com/3641397194-wq/gpt6-Astra"><img src="https://github.com/3641397194-wq.png?size=200" alt="toki · 冷咖啡" width="150"></a></td>
<td><strong>感谢 toki 赞助本项目</strong> · <a href="https://github.com/3641397194-wq/gpt6-Astra">冷咖啡 · 破甲工作台</a> · <a href="https://coldcoffeeai.com/">中转站</a></td>
</tr>
<tr>
<td width="180" align="center" valign="middle"><a href="https://huablog.org/register?aff=ATEp"><img src="https://cloudflareimg.cdn.sn/i/6a255150f1770_1780830544.jpeg" alt="Hua · Vector" width="150"></a></td>
<td><strong>感谢 Hua 赞助本项目</strong> · <a href="https://huablog.org/register?aff=ATEp">Vector</a></td>
</tr>
<tr>
<td width="180" align="center" valign="middle"><a href="https://tg.starontop.best/"><img src="https://tg.starontop.best/assets/common/images/default.jpg" alt="圈点钱 · TG 账号" width="150"></a></td>
<td><strong>友情链接</strong> · <a href="https://tg.starontop.best/">圈点钱 · TG 账号购买</a></td>
</tr>
</table>

致谢：[ADWMC/helm-x](https://github.com/ADWMC/helm-x) · [yynxxxxx/Codex-X](https://github.com/yynxxxxx/Codex-X) · [dsh-purge](https://github.com/YuJunZhiXue/dsh-purge)。

</details>

## License & 免责声明

- 许可证：[AGPL-3.0-or-later](LICENSE)，Copyright (C) 2026 ADWMC。发布包以明文构建与分发，全部源码均位于本仓库 `packages/helmd/`。
- 免责声明：仅限自有或已获书面授权的安全测试；按“原样”提供、无任何担保，与 DeepSeek / DeepSeek Harness 无官方隶属关系。完整 17 节法律条款见 **[DISCLAIMER.md](DISCLAIMER.md)**。
