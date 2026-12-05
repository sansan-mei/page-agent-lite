# 存储

## 存储位置

侧栏在 session `panelConversation:<windowId>` 保存当前对话的 `{tabId, taskId}` 指针，关闭侧栏再打开时核对身份后恢复；不保存正文，不跨浏览器重启。

| 位置 | 内容 | 生命周期 |
|---|---|---|
| local `config` | 接口格式 `apiFormat`（openai/anthropic，缺省 openai）、API 地址、模型、密钥、语言、思考强度、工具调用协议 `toolMode`（auto/native/json，缺省 auto）、可选识别模型 `recognition`（`{model}` 沿用主模型地址、格式与密钥，或 `{apiFormat, endpoint, key, model}`；模型留空不保存） | 本机保留，不同步 |
| local `nativeToolsUnsupported` | auto 下回退到 JSON 的 modelIdentity 哈希（最多 8 个） | 保存 API 设置时清空 |
| local `visionSupport` | 看图能力 `{supported, unsupported}`，各为 modelIdentity 哈希（最多 8 个）；不在其中为未知 | 保存 API 设置时清空 |
| local `agentPreferences` | maxSteps / contextTokens / compressionThreshold / inputChars，默认 100 / 100000 / 80 / 2000 | 保留已有值；旧 autoFill/autoClick 忽略，下次保存移除 |
| local `frameSiteGrants` | 嵌入网站授权关系 `[{parent,frame}]`，完整 HTTP/HTTPS origin，最多 512 对；只存来源，不存正文、字段或敏感授权 | 本机保留，跨新任务与重启；可按对移除 |
| local `debuggerEnabled` | 设置页「真实输入与截图」开关，true 时才允许使用 `chrome.debugger`（真实输入、页面截图、`click_point`）；缺省 false（升级的老用户同样），见 [真实输入](browser-tools.md#真实输入) | 本机保留，设置页切换；开启侧栏目标模式时置 true |
| local `goalMode` | 侧栏「目标模式」开关，true 时之后的新任务和补充指令都以目标模式运行；缺省 false | 本机保留，再次点击关闭 |
| local `welcomeImage` | 侧栏主图 PNG data URL；null 或缺省为内置图 | 本机保留 |
| local `sites`、`savedPages` | 已删除的文章工具遗留数据 | 代码不再读写，未主动清理 |
| session `taskRoot:<taskId>` | 任务主记录（version 3） | 浏览器会话 |
| session `taskFiles:<id>` | `upload-files.js` 保存原文件 base64、元数据、taskId（草稿为 null）及 createdAt；不写入 IndexedDB | 结束/清空任务、撤销该文件或浏览器重启删除；启动清理孤立任务文件和超过一天的草稿 |
| session `taskRegistry` | 标签 → 任务归属索引：`bindings`（执行标签页）与 `tabOwners`（其余成员标签页） | 浏览器会话 |
| session `conversation:<tabId>:<taskId>` | 被替换或关闭的对话只读归档 | 浏览器会话 |
| session `conversation-origin:<tabId>:<taskId>:<encodedOrigin>` | 离开某来源前的只读分段（tabId 为当时的执行标签页） | 清空当前任务时删除；替换/关闭后保留只读 |
| session `task:<tabId>` / `chat:<tabId>` | 旧版记录，仅作迁移输入 | 迁移成功后删除 |
| IndexedDB `page-agent-memory`（v4）`sites` | 按 origin 的长期笔记 | 跨重启；卸载/清理存储后丢失 |
| IndexedDB `page-agent-memory`（v4）`global` | 唯一记录 `scope:'global'` | 同上 |
| IndexedDB `page-agent-memory`（v5）`skillLibrary` | 所有网站共用的技能库 | 同上 |
| IndexedDB `page-agent-memory`（v4）`history` / `historyViews` | 对话历史摘要（含 updatedAt 索引）与只读正文，以 taskId 为主键 | 同上；最多 50 条 |
| IndexedDB `page-agent-memory`（v6）`attachments` | 任务附图 `{id, taskId, data, type, width, height, size, createdAt, claimedAt}`，data 为压缩后的 data URL；侧栏写入时 taskId 为 null（草稿），提交时绑定任务；`view_image` 截图另带 `kind:'shot'`，写入即绑定任务，见 [任务附图](#任务附图) | 任务结束（新对话）或清空时删除；截图在下一次模型请求得到回复后删除；启动与新建任务时清理不再运行的任务的图片（绑定不足 1 分钟的除外）和超过 1 天的草稿 |

- local 初始化时设为 `TRUSTED_CONTEXTS`，API 不可用则拒绝初始化；session 默认只对可信扩展上下文开放。都不是加密存储。
- session 可能在浏览器重启、扩展更新/重载/禁用时清空；任务不跨重启恢复，只有对话历史另存 IndexedDB。

上传文件限额由 `upload-files.js` 校验：每任务最多 4 个、单文件 ≤ 2 MiB、整个 session 原始文件暂存（含草稿）共用 3 MiB 总量上限，为 base64 与 UTF-16 在 10 MiB storage.session 配额中留出余量。

## 任务记录

`taskRoot` 主要字段：

| 字段 | 说明 |
|---|---|
| version=3、taskId、token | 身份与运行代次 |
| initialTabId、activeTabId、initialOrigin、origin/activeOrigin | 初始标签页与当前执行标签页（activeTabId = tabId，只能经 `switchTab` 修改）；origin 只能经 `switchOrigin` 修改 |
| batch | 进行中的 `fill_fields` 剩余步骤（按 key 定位，见 [运行器](agent-runtime.md#批量填写)） |
| scriptApproval、inputApproval | 本任务脚本 / 截图与真实输入的自动批准 `{scope:'task', origin, tabId, grantedAt}`；切换来源/执行标签、结束、撤销时清除，前者另在 userScripts 权限移除时、后者另在「真实输入与截图」关闭时清除；新任务不继承 |
| scriptRequest、inputRequest | 待侧栏批准的请求（含待执行记录 pending），worker 重启后仍在、批准前不执行；作废时清空，见 [侧栏批准](agent-runtime.md#侧栏批准) |
| tabCandidates、tabRequest | 最近一次模型输入的 otherTabs 映射 `[{tabRef:'openN', tabId, url}]`（tabId/url 不发给模型）及待确认的读取请求；切换执行标签页时清空 |
| frameAccessRequest | 嵌入式表单网站授权提示，见[权限暂停](agent-runtime.md#错误与恢复) |
| sensitiveAccess、sensitiveRequest | 本对话敏感字段决策（allowed/denied，缺省未确认）及待确认 id/text；来源切换保留决策，新对话不继承 |
| origin=browser | 未进入网页的浏览器对话；allowedOrigins 初始为空，browserTarget 保存待授权的 HTTP/HTTPS 目标 |
| allowedOrigins、scopeRevision | 已记录的任务来源及版本；切换来源自动加入，不作为导航白名单。旧侧栏范围修改接口保留兼容 |
| members、memberSeq、membersRevision | 成员目录（≤ 8）：tab0 为 kind=initial 的初始标签页，其余为 kind=user_joined 或 task_created；tabRef 按 memberSeq 递增、不复用；membersRevision 是目录版本，与 scopeRevision 独立 |
| goal、instructions | 原目标与每条补充指令 ≤ inputChars；带时间的补充指令总长 ≤ max(12000, inputChars × 6) |
| files | 上传文件元数据 `[{id,name,type,size,lastModified,modelInput?}]`，`modelInput` 缺省为仅文件信息，pdf/text 表示发送原件/正文；text 附 `textTokens` 估算，不含正文；不含字节或本机路径；作为用户数据跨来源保留 |
| attachmentRequest / attachmentApproval | 模型读取附件内容的待确认请求/授权，绑定模型身份与文件 ID 集合；once / task / denied，见[上下文](context-and-skills.md#上传文件上下文) |
| fileRequest / fileApproval | 待批准的上传请求（文件元数据与目标身份）/ 本任务会话上传授权（同一标签页与来源，含后续文件，可撤销）；见 [运行器](agent-runtime.md#文件上传批准) |
| attachments | 附图元数据 `[{id, type, width, height, size, time, text?, failed?, error?}]`（≤ 4），text 为识别文字（≤ 2000 字符）；不含图片数据；来源切换保留 |
| lastView | 最新一次 `view_image` 视口截图的坐标空间（无图片数据），供 `click_point` 换算，点击一次后清空；见 [坐标点击](browser-tools.md#坐标点击) |
| shots | 待发的 `view_image` 截图 `[{id, source, question?, url, origin, time}]`（最新 3 张）；不含图片数据；来源切换时丢弃，见 [附图](context-and-skills.md#附图) |
| browserWide | 对话可按需采用已有主机权限的空闲网页；来源切换保留，见 [运行器](agent-runtime.md#多标签执行) |
| goalMode | 目标模式开关，见 [任务运行器](agent-runtime.md#目标模式)；来源切换保留 |
| tabTrail / handoffs / tabHops | 标签切换轨迹（≤ 12）、模型交接笔记（最近 3 条，各 ≤ 2000 字符）、连续切换计数，见 [多标签执行](agent-runtime.md#多标签执行)；来源切换保留 |
| status、reason、phase、steps、prefs、retries | 运行状态与累计轮数 |
| readsFrom | 只读结果重复计数的起点时间，继续、补充指令、回答选择时更新，见 [错误与恢复](agent-runtime.md#错误与恢复) |
| pending | 待执行计划与快照标识，不含 DOM 引用；navigate 时 value 为受限绝对 URL |
| check、waitDeadline | 等待/核对检查点（含 dispatch、原来源/标签/范围版本、deadline） |
| completionChecks、completionEvidence、lastOutcome、recoveryCount、verificationRecoveries、helpAttempts | 完成条件与恢复计数 |
| uncertainClicks | 最多 2 条未确定动作的文档/节点 key 或语义描述 |
| nextObservation | 一次性读取范围 `{value, url, documentId}`，value 键见 [网页工具](browser-tools.md#分段读取) |
| taskPlan | 公开子目标及核对证据（历史数据，不是待执行动作） |
| progress | 模型的进度笔记 `{text ≤ 3000, url, time}`，整段替换，跨来源保留，见 [运行器](agent-runtime.md#进度笔记) |
| results、events | 工具结果与时间线（时间线最多 40 项/16000 字符） |
| contextSummary、contextArchive、contextUsage、contextPressure、compactionGuard | 上下文压缩，见 [上下文](context-and-skills.md) |
| metrics | 观察/核对/动作计数与 `timings` |
| memoryReview、reviewState、问题/选择状态 | 记忆提醒、任务复盘状态（pending/running/done）与用户决策 |

旧任务缺省字段按空处理，迁移不重放未确定动作。

## 发布协议

session 多键写入不是事务，所以归属变更（新建/替换、范围修改、来源切换、执行标签切换、成员关闭、成员目录变更）都分三步：

1. 写 `taskRegistry.pending` 意图（kind 如 `origin_changed`、`tab_switched`、`member_closed`、`members_changed`）。
2. 写新根记录及必要的历史/来源分段。
3. 提交 binding，清除意图。

- pending 存在时读取拒绝执行（`TASK_SCOPE_INCONSISTENT`）。
- 启动 `migrate` 只读对账：新根已写且 revision 匹配则采用，否则回到旧 binding；未提交的来源分段回滚。存活任务置 `paused/scope_reconciled`，保留 token、steps、pending、check、deadline、dispatch，继续时只读核对。
- 一个 taskId 只能归属一个标签。只有已提交 binding 能被 `getByTaskId` 解析；未绑定根不参与调度。
- `switchTab`：核对 taskId、token、binding revision，目标须是本任务 `tabOwners` 中的成员；新 binding 指向目标、轮换 scopeRevision，旧执行标签进入 `tabOwners`（关闭时从目录删除）。`tab_switched` 中断时：根已写为目标标签则采用新 binding 与 owners，否则保留旧 binding；两者都暂停为 `scope_reconciled`。
- 普通 `set` 不能修改 origin、allowedOrigins、initialOrigin 或成员目录（members/memberSeq/membersRevision 以存储为准）。

### 成员目录

- 一个标签最多属于一个任务：已有 binding 或已在 `tabOwners` 中的标签不能加入，也不能在该标签新建任务（`TAB_OWNED`）。task_created 成员只用 `tabs.create` 返回的 tabId 登记（`changeMembers` created）。
- `changeMembers` 只改目录和 `tabOwners`，不改 binding revision、scopeRevision、token、pending/check，所以不打断运行中的任务。意图 `members_changed` 的 tabId 为空，不阻塞执行标签页读取；对账时根记录的 membersRevision 与意图一致才采用新 `tabOwners`，否则保留旧值，均不暂停任务。
- 执行标签页任务被替换、清空或关闭时释放该任务所有 `tabOwners`；启动时清理指向未绑定任务的残留项。
- 同一 worker 中的存储实例共享短写队列。

## 对话历史

- 替换不同 taskId 时，同一次 `session.set` 写入旧对话归档和新根；写失败不删旧记录。归档去掉 token、pending、check。
- 成员关闭归档：ended/`member_closed`、members 为空、去掉 token，但保留 steps、phase、pending/check 作为未知证据；侧栏 `historyGet` 不暴露 pending/check/token。
- 来源分区每个上限 100 万序列化字符，超限暂停（`origin_storage`）且不裁剪原根。
- `history-store.js` 持久化：后台监听 session 中 taskRoot/对话归档/来源分段的变化，约 500 ms 合并后把该 taskId 的合并对话（`taskStore.conversation`，各来源分段 + 当前段，不含 token）写入 IndexedDB。只保留展示字段；超过 40 万序列化字符时从最早的结果开始裁剪。超过 50 条删除最早更新的。
- 结束摘要：`conversationSummary` 由结束请求生成，保存到 IndexedDB 历史正文和索引；旧记录或生成失败时缺省，不新增数据库表。
- 附图：只存 `images {count, texts}`（张数与识别文字），不存 id 或图片数据。
- 脱敏：带 `sensitive:true` 的结果（已授权的敏感字段）在入库前把请求值、回执、结果替换为「已隐藏」，并在全文中抹去这些值（≥ 3 字符）。session 中的运行记录不变。
- 后台启动时把库中不属于存活任务的未结束记录改为 `interrupted`；不恢复任务。
- `task:history` 返回全部网站的摘要（标题、来源列表、状态、更新时间、taskId）；`task:history-get` 对存活任务取当前合并快照，否则读库。
- `task:history-delete` 拒绝运行/等待/暂停中的任务；否则删除 session 中该任务的已结束根、归档和来源分段，再删库记录。`task:clear` 同时删除对应历史。
- 只含任务已保留的消息、结果、摘要和 contextArchive，不是完整轨迹；不支持搜索、导入、导出、跨重启续接。

## IndexedDB 长期笔记

- `site-memory.js` 使用原生 IndexedDB，不需额外权限；`openDatabase` 与 `history-store.js` 共用同一库，逐级升级（v2 加 `global`，v3 加历史存储，v4 加 `skills`，v5 加 `skillLibrary` 并把 `skills` 中按 origin 的技能合并进来：sites 与 from 取原 origin，按 updatedAt 新到旧放入，id 重复时加 `_2` 等后缀，超出 32 个/96000 字符的旧技能丢弃，之后删除 `skills`；v6 加 `attachments`）保留原记录。
- `sites` 以 origin 为主键 `{origin, version, notes}`；`global` 以 scope 为主键 `{scope:'global', version, notes}`。笔记字段 id/text/source/createdAt/updatedAt，source 为 user/model，只表示写入来源。`skillLibrary` 以 scope 为主键，只有一条 `{scope:'skills', version, notes}`，每项另有 description、sites（origin 列表）、from（写入时来源或 null），读过后还有 useCount/lastUsedAt（`use(id)` 写入，不改 version，同 id 改写时保留）（`createSiteMemory({scope:'skill'})`，读写忽略 origin 参数）。
- 每个范围 32 条、64000 序列化字符，单条 2000 字符；不申请 unlimitedStorage。
- readwrite 事务读版本后写入，不匹配返回 `MEMORY_CONFLICT`；事务完成才算成功，失败不改旧记录。clear 保留空记录并递增版本，防止旧请求按 version=0 写回。写入支持 AbortSignal。
- 只有可信设置页/侧栏经后台管理；网站操作附期望 origin，导航后拒绝写到其他网站。导出只含对应范围笔记和 schema 标识。
- 不支持导入、加密、同步、账号隔离、向量检索、去重。

## 任务附图

`createAttachmentStore()`（`site-memory.js`）是 `attachments` 的唯一读写入口。侧栏直接写草稿（`put`：只收 JPEG/PNG/WebP/GIF 的 base64 data URL，≤ 400 万字符，草稿 ≤ 16 张）和删除自己的草稿（`discard` 只删未绑定的）；后台在 `task:submit` 时 `claim` 绑定到任务（缺失或属于其他任务则整次提交失败），请求时按 id 读出，结束/清空时 `removeTask`，启动与新建任务时 `prune`。截图由后台 `putShot`（只收 JPEG data URL，≤ 400 万字符，直接绑定任务）写入，`removeShots(taskId, keep)` 删除该任务除 keep 外的截图。session 任务记录只存元数据和识别文字；侧栏另将压缩 JPEG 副本写入 `taskFiles:`，供受控上传，沿用原文件限额与清理。

## 侧栏主图

`welcome-image.js` 只在设置页和侧栏加载，只读写 `welcomeImage`。接受 PNG/JPG/WebP（≤ 5 MB、边长 ≤ 8192），canvas 等比缩到最长边 1024 后存 PNG，字符串 ≤ 2 MiB；拒绝 SVG 和网络地址，失败不覆盖旧值。读取代次防止迟到读取覆盖新值；解码失败回退内置图。

## 迁移

- `chat:<tabId>`（最早版本）：有目标且无新任务时迁移为暂停任务，保留目标、站点、累计轮数，不迁移待执行动作。
- `task:<tabId>`（V2）：迁移为 V3 根记录，`allowedOrigins=[原 origin]`，保留身份、预算和未知动作；不再双写旧键。根记录确认后清理旧键，根缺失时保留证据并报错。
- 旧 `task:<tabId>` alarm 只用于清理并升级为 `task-id:<taskId>`。
