---
title: "IDOR, BOLA & Broken Access Control Testing"
domain: web
tags: [idor, bola, bfla, access-control, authorization, privilege-escalation, horizontal, vertical, 越权, 水平越权, 垂直越权, 权限绕过]
summary: "Methodology for testing horizontal/vertical IDOR, BOLA, BFLA, indirect object chains, mass assignment, and bypass techniques."
---

# IDOR 不安全直接对象引用方法论
> 融合来源：wgpsec/AboutSecurity（方法论主体 + 高级模式深度）+ yaklang/hack-skills（BOLA/BFLA 实战手册，见文末附录）。重复段已去重。
> 本文件自包含：绕过技巧（参数包装/编码/HPP/方法切换，原 idor-bypass-techniques.md）、高级模式（多步链/文件IDOR/批量操作/间接引用/框架特征/证据规范，原 idor-advanced-patterns.md）、批量检测脚本与标识符可预测性（原 idor-techniques.md）全部内联。
>
> IDOR 是最常见的 API 漏洞之一——开发者检查了"你是否登录"但没检查"你是否有权访问这条数据"。改一个数字就能拿到别人的数据，改一个 role 就能变成管理员。

---

## Phase 1: 发现 IDOR 入口

任何带有对象标识符的位置都是 IDOR 候选：

| 位置 | 示例 | 优先级 |
|------|------|--------|
| URL 路径 | `/api/users/1001` | 🔴 高 |
| Query 参数 | `?user_id=1001&order_id=5003` | 🔴 高 |
| POST/PUT Body | `{"user_id": 1001}` | 🔴 高 |
| Cookie/Header | `uid=1001` / `X-User-Id: 1001` | 🟡 中 |
| 文件路径 | `/uploads/user_1001/avatar.jpg` | 🟡 中 |
| GraphQL 变量 | `query { user(id: 1001) {...} }` | 🔴 高 |
| WebSocket 消息 | `{"action":"getProfile","uid":1001}` | 🟡 中 |

**关键识别信号**：自增整数、短序列号（ORD-001）、Base64 编码的 ID、URL 中的文件名/路径。

## Phase 2: 水平越权测试（读操作）

需要至少两个账户（注册两个，或已知自己的 ID）。

```
账户 A (uid=1001) 的 Token:
GET /api/users/1001/profile → 200（自己的数据，记录作为基线）
GET /api/users/1002/profile → 200 + 不同数据？→ IDOR！
GET /api/users/1/profile    → 管理员数据？→ 垂直越权！
GET /api/users/0/profile    → 500 错误泄露内部信息？
```

**响应对比分析**（不能只看状态码）：
| 响应 | 判断 | 下一步 |
|------|------|--------|
| 200 + 不同用户数据 | ✅ IDOR 确认 | 保存证据，测写操作 |
| 200 + 相同数据 | 后端忽略了 ID 参数 | 换其他端点 |
| 200 + 空数据 | 用户不存在或数据为空 | 换 ID 范围 |
| 403/401 | 有权限检查 | 尝试绕过 → Phase 5 |
| 404 | ID 不存在 | 换 ID 范围或枚举 |
| 500 | 后端报错 | 分析错误信息 |

→ 批量检测脚本 → 下文对应 REF 章节

## Phase 3: 写操作越权

确认读越权后，写操作的危害大 10 倍——能改密码就能接管账户：

```
PUT    /api/users/1002         {"email":"evil@x.com"}    → 接管账户
PATCH  /api/users/1002         {"password":"hacked"}     → 改密码
DELETE /api/orders/5003                                   → 删除他人订单
POST   /api/users/1/reset-pwd                             → 重置管理员密码
PUT    /api/users/1002/role    {"role":"admin"}           → 提权
```

**重要**：很多应用 GET 有权限检查但 POST/PUT/DELETE 忘了——所有 HTTP 方法都要测。

## Phase 4: 垂直越权

用普通用户身份访问管理功能：

```
GET  /api/admin/users          → 管理员用户列表？
POST /api/admin/create-user    → 能创建用户？
GET  /api/admin/config         → 系统配置泄露？
GET  /api/internal/dashboard   → 内部面板？
```

### 审批/Workflow 系统越权

OA、合同审批、工单系统中，"审批"操作是最典型的垂直越权目标——用员工身份调用管理员的审批接口：

```
# 例如
POST   /contracts/1/approve
PATCH  /contracts/1  {"status":"approved"}
POST   /api/admin/approval  {"id":1,"action":"approve"}
```

**关键**：审批端点经常不是独立文件，而是内嵌在 dashboard 的 `$_POST['action']` 处理中。如果有 LFI/源码，直接从源码里搜 `approve`/`审批`/`action` 找到准确端点，不要盲猜路径。

**JWT Claims 篡改**：解码 JWT → 改 `"role":"user"` 为 `"role":"admin"` → 如果 `alg:none` 或弱密钥可伪造

**Mass Assignment**：注册/更新时注入 `{"role":"admin","is_admin":true}`

## Phase 5: IDOR 绕过技巧

当基础测试返回 403 时，不要放弃——很多权限检查可以绕过：

| 绕过手法 | 示例 |
|----------|------|
| ID 参数包装 | `id=1002` → `id[]=1002`、`id={"$eq":1002}` |
| HTTP 方法切换 | GET 403 → PUT/PATCH/DELETE 200？ |
| 路径变体 | `/api/v1/` → `/api/v2/`、`/api/internal/` |
| 编码绕过 | Base64、Hex、双重 URL 编码 |
| 参数污染 HPP | `?id=mine&id=victim`（后端可能取最后一个） |
| Content-Type 切换 | JSON→XML→form-urlencoded（不同解析器不同过滤） |
| 请求走私/分块 | 绕过前端代理的权限检查 |

→ 完整绕过 payload 和脚本 → 下文对应 REF 章节

## Phase 6: 多步 IDOR 链

很多 IDOR 不是单步的——需要从 A 接口获取信息，然后在 B 接口利用：

```
1. GET /api/comments → 评论中泄露 user_id: 1002
2. GET /api/users/1002/profile → 用泄露的 ID 读取个人资料
3. GET /api/users/1002/orders → 进一步读取订单数据

1. GET /api/invites?code=ABC → 响应含 group_id: 77
2. GET /api/groups/77/members → 用泄露的 group_id 获取成员列表
```

**ID 泄露狩猎清单**：评论、消息、日志、邀请链接、分享链接、导出文件、API 错误响应、GraphQL Introspection、JS 前端代码。

→ 详细猎杀流程 → 下文对应 REF 章节

## Phase 7: 文件/媒体资源 IDOR

上传的文件往往比 API 数据更缺乏权限检查：

```
/uploads/user_1001/avatar.jpg   → 改 1001 为 1002
/attachments/report-001.pdf     → 遍历编号
/export/data-20260101.csv       → 改日期遍历
/media/a1b2c3d4.jpg             → 可预测哈希？
```

**S3/OSS 直链**：如果文件 URL 是 `https://bucket.s3.amazonaws.com/users/1001/doc.pdf`，直接改路径可能绕过应用层权限。

## Phase 8: 批量操作与间接引用

### 批量操作 IDOR
```json
// 批量端点可能完全跳过单条权限检查
POST /api/users/bulk {"ids": [1001, 1002, 1003, 1004]}
POST /api/orders/export {"order_ids": [5001, 5002, 5003]}

// GraphQL batch
[
  {"query": "{ user(id:1) { email } }"},
  {"query": "{ user(id:2) { email } }"}
]
```

### 间接引用 IDOR
不用数字 ID，用 email/phone/username：
```
GET /api/users?email=victim@test.com     → 用邮箱查别人
POST /api/password-reset {"phone":"13800138001"}  → 用手机号重置
GET /api/profile/john_doe                → 用户名即标识符
```

→ 详细模式 → 下文对应 REF 章节

## Phase 9: 框架特征 IDOR

不同后端框架有不同的 IDOR 高发模式：

| 框架 | 高发点 | 原因 |
|------|--------|------|
| Spring Data REST | `/{entity}/{id}` 全暴露 | 自动生成 CRUD 端点，默认无权限 |
| Django REST Framework | `/api/{model}/{pk}/` | ViewSet 默认开放，忘加 permission_classes |
| Express + Mongoose | `/api/users/:id` | 中间件顺序错误导致鉴权被跳过 |
| Laravel | `/api/{model}/{id}` | Route Model Binding 自动查询，忘加 Policy |
| GraphQL (任何) | `query { node(id:"...") }` | Relay Global ID 可能暴露任意对象 |

## 证据收集规范

有效的 IDOR PoC 必须证明**看到了别人的数据**，不是自己的：

1. **请求/响应对**：完整的 HTTP 请求（含认证头）+ 完整响应
2. **两账号对比**：A 账号访问 B 的数据，B 账号访问同一端点确认数据属于 B
3. **关键字段标注**：高亮返回数据中的敏感字段（姓名、邮箱、手机号）
4. **证明 ID 差异**：明确标注请求中的 ID 与当前登录用户 ID 不同

```
✅ 好的证据:
"用 A 账号(uid=1001) 的 token 请求 /api/users/1002/profile，
返回了 B 账号的姓名(张三)、邮箱(zhangsan@test.com)、手机号"

❌ 差的证据:
"请求 /api/users/1002 返回了 200"
（没有证明返回的是别人的数据）
```

**每确认一个 IDOR 立即 `evidence_save` + `report_vuln`**，包含：请求 URL、请求头、响应状态码、响应中的敏感数据摘要。

## IDOR vs BOLA vs BFLA

| 术语 | 含义 | 影响 |
|---|---|---|
| IDOR | 不安全的直接对象引用 | 读/改他人数据 |
| BOLA | 对象级授权失效（OWASP API Top 10 A1） | 同 IDOR，API 语境 |
| BFLA | 函数级授权失效 | 低权限用户调用高权限**功能**（管理端点） |

区分：BOLA = 访问不属于你的**对象**；BFLA = 调用不该有权调用的**功能**（admin CRUD、批量操作、用户管理）。

## 对象 ID 的全部藏身处（别只盯 URL）

```text
URL path:     GET /api/v1/users/1234/profile
URL query:    GET /orders?order_id=982
请求体:       {"userId": 1234, "action": "view"}
JSON 嵌套:    {"resource": {"id": 5678, "type": "invoice"}}
请求头:       X-User-ID: 1234 / X-Account-ID: 9999
Cookie:       user_id=1234; account=org_5678
GraphQL:      query { user(id: "1234") { ... } }
表单字段:     <input name="documentId" value="5678">
WebSocket:    {"event":"subscribe","channel_id":9999}
```

## A-B 测试法（最系统化）

```text
1. 注册两个测试账号 UserA / UserB
2. 以 UserA 执行全部操作并抓包（改资料/看订单/改密码/取文件…）
3. 记录 UserA 创建或访问的每个对象 ID
4. 换 UserB 登录
5. 用 UserB 的会话重放 UserA 的请求
6. UserB 能读/改 UserA 的数据 = BOLA 实锤
```

报漏洞时用真实用户数据更有说服力；证据要同时证明「A 拥有该资源」和「B 访问到了它」。

## ID 类型与可预测性

| ID 模式 | 示例 | 说明 |
|---|---|---|
| 顺序整数 | `id=1001` → `id=1002` | 易预测，命中率高 |
| UUID v4 | `550e8400-...` | 需从其他端点收集 |
| UUID v1 | 时间基 | **可预测**！从时间戳/MAC 推算 |
| 自有数据里的 GUID | 响应中可见 | 先收集自己账号的全部 UUID |
| 哈希 ID | `md5(user_id)` | 试哈希顺序整数 |
| 编码 ID | base64(`{"id":1001}`) | 解码 → 改 → 再编码 |
| 复合 ID | `/api/users/1/orders/5` | 两个 ID 可独立验证 |

## HTTP 方法升级

`GET /resource/1234` 有防护时，把所有动词都试一遍 —— 授权逻辑常按方法分别实现，边缘方法最容易被忘掉：

```http
PUT /api/v1/users/UserA_ID     ← 改他人数据
PATCH /api/v1/users/UserA_ID   ← 部分更新（授权检查最常漏）
DELETE /api/v1/users/UserA_ID  ← 删他人账号
```

## 参数污染与类型混淆

```
id[]=1234&id[]=5678           ← 数组：应用可能取第一个或最后一个
id=5678&id=1234               ← 重复参数
{"id": "1234"} vs {"id": 1234} ← 字符串 vs 整数可能走不同代码路径
{"id": [1234]}                 ← JSON 数组
{"userId": 1234, "id": 5678}   ← 两个 ID 字段：授权用哪个？
```
