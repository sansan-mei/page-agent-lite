# 任务运行器

`runtime.js` 通过依赖注入使用 store、tools、siteMemory、model、summarize、identity、preferences、scheduler、scriptAccess（每轮 run_script 是否可用），不访问 DOM。`taskId` 标识任务；`token` 是运行代次，停止/替换/接管/记忆变更时轮换，旧请求的迟到结果一律丢弃。

## 状态

| status | 含义 |
|---|---|
| running | 可继续推进 |
| waiting_page | 等待页面就绪，由事件或 alarm 重试 |
| waiting_confirmation | 旧版兼容；继续时丢弃待确认动作并重新规划 |
| paused | 带 `reason` 暂停，如预算耗尽、无进展、结果不确定、`user_takeover`、`scope_changed`、`permission_denied`、`scope_reconciled`、`input`、`script_approval`（待批准脚本）、`real_input_approval`（待批准截图/真实输入）、`tab_access`（待确认读取其他标签页）、`file_approval`（待批准上传）、`file_stale`（上传请求已过期）、`script_stale` / `input_stale`（待批准请求因页面变化作废） |
| stopped | 用户停止 |
| failed | 未恢复的错误 |
| completed | 模型返回 done（有完成条件时已核实）；回复记入结果，发送即在同一任务继续 |
| ended | 用户结束或成员关闭（`reason=member_closed`）；下次发送新建任务 |

`phase`：observe、thinking、compacting、confirm、approved、executing、verifying、idle，用于中断恢复。verifying 阶段不调用模型、不重复动作。

## 浏览器对话

内部页以 `origin=browser` 和空 `allowedOrigins` 新建任务，不读取 DOM 或网站记忆，允许回答、提问、标签管理、HTTP/HTTPS 导航、技能/全局记忆/任务历史读取及纯延时；observe 只刷新浏览器上下文，不注入或读取内部页 DOM。已有浏览器主机权限时直接导航；缺少时暂停为 `browser_target`，明确说明尚未打开、任务未完成，侧栏授权后继续。内部页工具列表排除网页控件、脚本和页面截图；误用返回 INVALID_PLAN 重新规划，连续无效计划沿用上限，不误报缺少网址。导航仍先写 executing 和 URL 核对检查点，按原 deadline 核对，不重发。进入网站后沿用任务身份与预算，并走跨来源隔离。浏览器对话的回答保留为结果，后续发送沿用对话。

## 一次 tick

1. 读取任务，核对运行代次、当前 URL 来源属于 `allowedOrigins` 且有主机权限、页面就绪。来源变化走 [跨来源切换](#跨来源切换)。
2. `executing` 恢复：有条件则只读核对，无条件则暂停（目标模式下改为记一条 `INTERRUPTED` unknown 结果并重新观察，由模型按页面核对，与 `TARGET_CHANGED` 共用重新核对上限）；`approved` 页面已变则重新规划（已批准的 run_script 记 `STALE`，不执行）。
3. 普通路径：读取快照（`nextObservation` 指定的范围只用一次）；超过上下文预算先压缩（phase=compacting），否则计一轮并调用模型（phase=thinking）。本轮 `scriptAccess()` 与看图能力（`images.mode()` 不是 unsupported）作为 `capabilities {scripts, vision}` 传给模型请求和上下文估算。
4. 模型返回后再次核对代次、URL、记忆版本，任一变化则丢弃。
5. 严格解析动作（`backend.parseChatResponse` + 动作校验）。done 有 expected 或已保存的完成条件必须核实，否则标为“模型报告完成”；pause 表示受阻未完成。
6. 网页动作前保存 `executing` 检查点（click/hover 的[真实输入](browser-tools.md#真实输入)——到不了时的回退或 `trusted:true`——在同一检查点内完成，policy 附 taskId 以绑定调试会话、`inputApproval` 表示[侧栏批准](#侧栏批准)状态）；跨源框架动作另保存可信 `frameRoute`（框架、文档与一次性快照身份），不发给模型。执行后保存结果并调度下一 tick。记忆、history_read 等由后台处理，不发网页。

同一任务的 tick 串行；运行锁、去重 jobs、请求控制器、timer 和 alarm（`task-id:<taskId>`）都以 taskId 为身份。tabId 入口通过标签发布队列防替换竞态；`tick(tabId, expectedTaskId)` 中的过期调度不会操作同一标签上的新任务。

## 预算

- 默认 100 轮，0 不限；每次模型请求（含失败重试、摘要请求、复盘请求）计一轮。翻页、跨来源、worker 恢复都保留累计轮数。
- 预算耗尽或已完成后「继续」开启新预算，已完成后发送补充指令同样开启新预算；停止/一般失败后继续保留剩余预算。其他补充指令不重置预算。
- 条件等待每 tick 只读检查一次，不消耗模型轮数。`metrics` 分别统计观察、核对、动作次数。

## 目标模式

任务字段 `goalMode`（缺省 false）。侧栏「目标模式」开关是持久偏好（local `goalMode`），新建任务和补充指令都经 `task:submit` 的 `goalMode` 带入；补充指令带布尔值时同步；进行中用 `task:goal-mode {taskId, enabled}`（仅可信侧栏，已结束拒绝）切换，不自动继续。跨来源切换保留。

| 项 | 默认 | 目标模式 |
|---|---|---|
| 核对未通过后重新规划（`verificationRecoveries`） | 动作 2 次 | 动作、wait、完成条件共 5 次 |
| 目标过期/遮挡重新定位（`recoveryCount`） | 2 次 | 5 次 |
| 普通阻碍重新规划（`helpAttempts`） | 3 次 | 3 次 |
| 同动作同目标连续 `NO_CHANGE` 暂停 | 3 条 | 6 条 |
| 连续切换标签页而无网页动作（`tabHops`）暂停 | 6 次 | 10 次 |
| 只读结果重复而无网页动作暂停 | 6 次 | 8 次 |
| `uncertainClicks` | 运行时拦截同文档同目标 | 不拦截，只作为提示交给模型 |

模型输入带 `goalMode=true`，提示模型优先重新规划、只在页面显示效果缺失时重做，且不重复可能已发生的提交/删除/支付/发送。目标模式下 run_script 与真实输入不暂停批准，见[侧栏批准](#侧栏批准)。不变的边界：轮数预算、`executing` 中断只读核对、重新观察或暂停（运行时从不重放）、上传与附件批准、浏览器权限、敏感字段授权、`pauseReason=user` 的提问。

## 等待与核对

- `check` 保存 operationId、expected、deadline、kind、dispatch 和完成说明。deadline 是绝对时间，恢复后不延长；停止、补充指令、清空记忆会作废旧检查。
- 字段动作（fill/check/select）自动添加值/勾选条件。`field_equals` 与 `text_present` 先精确比较，不符时再忽略编辑器改写的空白（NBSP、CRLF、连续空格、空行）比较。
- 纯延时：kind=delay、expected 为空；到期记 `DELAY_ELAPSED` 后必须重新观察，不检查网页条件。
- `check.dispatch` 在执行前为 unknown，拿到回执后更新；只读核对不覆盖它。旧检查点缺省按 unknown。

## 错误与恢复

模型暂停且当前快照含 `permission_required` 框架时，直接暂停为 `frame_access`，不消耗普通阻碍恢复次数。`frameAccessRequest` 只保存当前页身份和快照内的 HTTP/HTTPS 框架来源；侧栏按来源申请主机权限，再经带任务 ID/范围版本及 `rememberFrame:true` 的 `task:scope-change` 复核当前 URL、文档和框架后保存授权关系并继续；这条关系仅对当前顶层来源的嵌入框架生效，不把 B 加入可跨顶层来源继承的任务 `allowedOrigins`。普通范围修改仍只改当前任务。拒绝或任务变化不继续；继续后重新观察，不重放旧动作。

| 情况 | 处理 |
|---|---|
| 网络错误、60 秒超时、429/5xx | 最多额外重试 2 次，每次计轮数 |
| `MODEL_PROTOCOL_FALLBACK`（auto 下接口不支持原生工具调用，未执行任何动作） | 与上行共用 2 次重试额度，下一轮改用 JSON 协议，记 `dispatch=not_sent`，计轮数 |
| `MODEL_VISION_FALLBACK`（带图请求被以图片类 400 拒绝，未执行任何动作） | 共用同一重试额度，下一轮先用识别模型把附图转成文字，见[附图](context-and-skills.md#附图) |
| 模型响应异常（`MODEL_OUTPUT_TRUNCATED`、`MODEL_OUTPUT_REFUSED`、`MODEL_TOOL_CALL_UNSUPPORTED`、`MODEL_TOOL_CALL_MULTIPLE`、`MODEL_TOOL_CALL_INVALID`、`MODEL_TOOL_ARGUMENTS_INVALID`、`MODEL_TOOL_CALL_MISSING`（native 模式）、`MODEL_TOOLS_UNSUPPORTED`、`MODEL_FINISH_UNSUPPORTED`、`MODEL_CONTENT_UNSUPPORTED`、`MODEL_OUTPUT_EMPTY`、`MODEL_OUTPUT_TOO_LARGE`、`MODEL_RESPONSE_INVALID`） | 停止本轮，不修补、不自动重试，记 `dispatch=not_sent` |
| 工具参数无效（`INVALID_PLAN`：操作格式、目标 ID、expected/checks 结构或目标不在快照中，未执行任何动作） | 作为结果退回模型（`dispatch=not_sent`、`recovery=replan`），消息含原因和收到的 expected，计轮数；连续第 3 次暂停为 `model`，不判失败。被拒的计划存在该结果的 `request` 里供排查 |
| 目标过期（STALE） | 最多两次重新观察规划，然后暂停 |
| 操作期间目标变化（`TARGET_CHANGED`，`dispatch=unknown`，`recovery=observe`） | 最多两次（目标模式五次）重新观察，由模型按新页面核对结果；运行时不重放该动作，超过上限暂停为 recovery |
| 动作回执 dispatch=not_sent（如 `SYNTHETIC_UNREACHABLE` 且真实输入不可用） | 不等待 expected，清除检查点回到 observe，交回模型 |
| 点击被遮挡（`TARGET_BLOCKED`，未派发） | 最多两次重新观察规划；模型按回执中的遮挡层 `key` 先关闭或完成遮挡层 |
| 动作核对到期仍未核实（not_satisfied 或 unknown） | 最多两次回到 observe（`recovery=replan`，`CONDITION_TIMEOUT`），结果照实记录，运行时不重发；成功核对后计数清零，继续/补充指令/选择也清零。unknown 或非字段动作记入 `uncertainClicks`；字段值明确不符时模型可重写 |
| 完成条件或 wait 条件未核实 | 暂停；目标模式下按上一行重新规划 |
| 页面加载/忙碌 | 最多等 30 秒或沿用更早 deadline；地址一致、无 pendingUrl、readyState 为 interactive/complete 即可只读核对 |
| 最近 3 条结果同动作、同目标 label 且 code 均为 `NO_CHANGE` | 暂停（目标模式 6 条）；`TARGET_VISUAL_CHANGED` 不计入并打断连续计数（同名图块逐个选中是正常进展） |
| 只读结果重复：自上次网页动作（dispatch 不是 not_sent）或继续/补充指令/回答选择（`readsFrom`）以来，observe、view_image、run_script、history_read、记忆/技能读取的结果与本段内更早一条相同（同动作、同 id/value（run_script 不比代码）、同 code 与 observed/result） | 每轮模型请求前计数；达 3 次时追加一条 `NO_NEW_INFORMATION`（action=replan，本段只一次）提示换方法；达 6 次（目标模式 8 次）暂停为 `no_progress` |
| `INPUT_CANCELLED`、`INVALID_FIELD_VALUE`、`UNSUPPORTED_EDITABLE` | 暂停（reason=input），不重放 |
| 权限不足、受保护页面 | 暂停；其他错误标 failed |
| run_script | 本轮不可用则暂停为 access；否则（无本任务授权且不在目标模式时）暂停为 script_approval，见 [侧栏批准](#侧栏批准) |
| 页面截图、`click_point`、`trusted:true` | 开关开启、本任务无授权且不在目标模式时暂停为 real_input_approval，见 [侧栏批准](#侧栏批准) |
| request_sensitive_access | 暂停为 sensitive_access，等待可信侧栏确认；确认后轮换代次，重新观察；拒绝保留屏蔽并暂停，不占自主恢复次数 |
| 普通阻碍导致模型请求暂停 | 最多追加 3 次重新规划 |

以上次数在 [目标模式](#目标模式) 下放宽。

未确定动作按原文档 + 节点 key（缺失时用语义描述）记入 `uncertainClicks`（最多 2 条），覆盖点击、键鼠输入和 fill/check/select，防止重新规划后重复执行；目标模式下不拦截。

## 用户命令

- **发送**：只有无任务或 ended（「新对话」、结束、执行标签关闭）时新建；否则追加补充指令（单条 ≤ `inputChars`，总长 ≤ max(12000, inputChars × 6)，超限拒绝），取消旧请求、轮换 token、清除 pending/check 并重新观察。未完成任务要求当前页来源等于任务当前来源；completed 任务没有未确定检查点，换站点发送后下一 tick 走 [跨来源切换](#跨来源切换)，只带目标与补充指令；`scope_changed`/`permission_denied` 下仍有未确定操作时，须先点继续核对。
- **停止**：AbortSignal 传到后台 fetch；已发出的 DOM 事件不能撤销。停止不等于结束。
- **接管**（`task:takeover`）：取消请求、轮换 token、暂停为 `user_takeover`，清除 pending/check/读取范围；正在执行或核对的目标先记入 `uncertainClicks`。继续时重新观察，保留 taskId 和剩余预算。
- **结束/清空**：结束后不能用继续复活；清空删除当前任务及其来源分区。
- **侧栏批准**（`task:script-approval`、`task:script-revoke`、`task:input-approval`、`task:input-revoke`，仅可信侧栏）：见下节。待批准期间「继续」被拒绝，须先批准或拒绝。

## 侧栏批准

两类动作先暂停、由用户在侧栏决定，共用一套状态机（`runtime.js` 的 `APPROVALS`、`gate`、`decide`、`revoke`）：

| 类别 | 触发 | 暂停 reason / 请求字段 | 本任务授权 | 消息 | 拒绝 / 作废 code |
|---|---|---|---|---|---|
| 脚本 | run_script | `script_approval` / `scriptRequest {id, code, world, url, origin, documentId, snapshotId, reply, time, pending}` | `scriptApproval` | `task:script-approval`、`task:script-revoke` | `SCRIPT_REJECTED` / `SCRIPT_DISCARDED` |
| 真实输入 | 页面截图（view_image 的 viewport/元素/区域）、`click_point`、`trusted:true` 的 click/hover，且[开关](browser-tools.md#真实输入)开启 | `real_input_approval` / `inputRequest {id, kind, label?, x?, y?, url, origin, documentId, time, pending}`，kind 为 `shot`/`point`/`click`/`hover` | `inputApproval` | `task:input-approval`、`task:input-revoke` | `REAL_INPUT_DENIED` / `REAL_INPUT_DISCARDED` |

pending 是执行所需的完整待执行记录（真实输入的带 `inputKind`），暂停时不写入 `task.pending`，也不 attach 调试器。

- 消息：`{taskId, requestId, allow, scope}`，scope 为 `once`（缺省）或 `task`，`task` 只能与 allow=true 同用；后台先校验字段类型与枚举（否则「脚本/真实输入确认无效」），只接受可信侧栏发送者。
- 校验：taskId、requestId 匹配，任务仍为 paused 且 reason 对应，allow 为布尔值，否则「…确认已过期」。通过后取消旧请求、轮换 token、清除请求字段。待批准期间「继续」被拒绝。
- 拒绝：结果记拒绝 code（dispatch=not_sent、recovery=replan），任务回到 running 并重新观察，模型改用其他方法。
- 批准：当前标签、URL 与来源须与请求一致，否则记 `STALE` 不执行（scope=task 也不授予）；一致则 phase=approved。下一 tick 再核对标签和 URL 后执行这一次：脚本与点击写 executing 检查点后派发（脚本另核对文档 ID），截图直接截取。worker 在 approved 阶段重启会执行这一次；进入 executing 后中断按结果不确定暂停，不重放。
- 本任务内允许（scope=task）：另写 `{scope:'task', origin, tabId, grantedAt}`。之后同类动作在存储写入的同一步核对授权仍在且 `tabId`、`origin` 与当前执行标签和快照来源一致，一致则不暂停、直接执行（脚本完整代码仍记入结果）；不一致则丢弃授权并照常暂停。同来源的新文档保留授权。真实输入授权还让到不了的目标自动改用真实输入（policy `inputApproval='task'`，见[真实输入](browser-tools.md#真实输入)），没有授权时该回退返回 `REAL_INPUT_APPROVAL_REQUIRED`。
- 目标模式：`gate` 在同一步存储写入中见到 `goalMode===true`、执行标签与快照来源一致时，脚本与真实输入都不暂停、直接执行（事件记「目标模式：…」，脚本完整代码仍记入结果），不写 `scriptApproval`/`inputApproval`；到不了的目标也按 `inputApproval='task'` 回退。关闭目标模式后下一次同类动作照常暂停。前提不变：脚本须本轮可用，真实输入须[开关](browser-tools.md#真实输入)开启。上传与附件批准不受影响。
- 授权清除：侧栏「撤销」、结束任务、清空、新建任务、切换来源（`switchOrigin` 重建记录）、切换执行标签（`switchTab` 置空）；脚本另在 `userScripts` 权限移除时，真实输入另在开关关闭时（设置变更 → `reviewApprovals`，以及每轮检测到关闭时）。停止、接管、补充指令不清除。撤销不影响已写入 pending 的这一次执行。开关关闭时即使已批准也不 attach（`REAL_INPUT_DISABLED`）。
- 作废：停止、接管、补充指令、结束、导航（暂停中导航记 `script_stale` / `input_stale`）、页面加载、执行标签关闭都会丢弃待批准请求或未派发的已批准动作，结果记作废 code（not_sent）。

## 模型附件读取批准

执行模型请求前，`fileModelTarget` 提供配置中不含密钥的接收目标及身份指纹，`prepareAttachments` 为支持的文件等待 `attachmentRequest`。可信侧栏通过 `task:attachment-approval` 选择 once / task / 拒绝；批准后才准备内容，拒绝则保留元数据。`task:attachment-revoke` 取消在途模型请求、轮换代次、暂停并清除待批准动作；不重放不确定操作。授权与失效规则见[上下文](context-and-skills.md#上传文件上下文)。

## 文件上传批准

`upload_file` 校验文件属于本任务且目标不在跨源框架后，有效任务会话授权可直接执行；否则暂停为 `file_approval`，保存 `fileRequest`。只有可信侧栏的 `task:file-approval` 能按 requestId 批准或拒绝；侧栏显示文件名、接收网址与目标标签。支持一次或本任务会话批准，拒绝仅针对此次上传。任务授权 `fileApproval={scope:'task',origin,tabId,grantedAt}` 覆盖后续添加的文件，不绑定文件 ID；结束任务或切换执行标签页/来源时清除，无跨任务的始终允许。撤销授权会轮换代次、暂停任务并作废未派发上传；已经 executing 的动作保留检查点，晚到的文件读取不得派发。其他脚本/调试授权不替代上传批准。

批准后再核对任务、运行代次、标签页、URL、来源、文档和快照目标；写入 `executing` 检查点后才从文件存储读取已批准 ID 的载荷并派发。拒绝记 `FILE_UPLOAD_DENIED`，不得重复请求同一上传。停止、接管、补充指令、导航或页面变化丢弃待批准/未派发的批准请求（`FILE_UPLOAD_DISCARDED` 或过期结果），旧请求不得执行。进入 executing 后中断只读核对或暂停，结果不确定绝不重放。

`task:file-remove` 撤销单个文件，轮换代次、暂停并作废相关请求，删除其原始载荷；不能收回网站已经收到的副本。跨来源保留任务文件元数据作为用户数据，上传批准不随之保留。结束或清空任务清理文件；模型报告 completed 不等于用户结束任务。

## 批量填写

模型返回 `fill_fields` 时，运行器校验每项目标都有稳定 `key`（否则记 `BATCH_UNSUPPORTED`，not_sent，交回模型），把第 1 项转成普通 fill/check/select 执行，其余写入 `task.batch`（`{token, documentId, url, total, index, reply, current, queue:[{action, value, key, label}]}`）。

- 继续：下一轮照常重新观察，不请求模型、不计轮数、不受轮数上限阻挡；只有在代次未变、上一项结果的 operationId 等于 `batch.current` 且 status=success、URL 与文档未变、下一项 key 在新快照中唯一时，才按新快照 ID 执行下一项。每项照常写 executing 检查点、自动核对字段值，回执丢失按原规则只读核对或暂停。
- 停止：任一条件不满足即清空 `batch`，记一条 `fill_fields` 结果（全部完成为 `BATCH_DONE`；否则 `BATCH_STOPPED`、not_sent、recovery=replan，写明停在第几步、原因和未执行的字段），同一轮交回模型。补充指令、停止、接管、范围或记忆变更轮换代次，下一轮即停止；不重放未执行项。
- 只允许字段写入（幂等、自动核对）；点击、提交、导航仍一轮一个动作。

## 进度笔记

任何动作都可附 `progress`（≤ 3000 字符，整段替换），运行器存为 `task.progress={text,url,time}`，每轮以 `progress {text,url}` 返回给模型。结果里不保留旧页面正文，跨页/跨视图收集数据（翻页汇总、对比）时，模型须在离开页面的同一轮把已收集内容和未读页写进去；已记录的页面不再回去复核。同源翻页、补充指令、压缩都保留；跨来源切换也保留（与 `handoffs` 同类，是模型自己的不可信笔记）。不进入复盘输入。依据：豆瓣 Top250、HN、博客园翻页汇总在第 1/2 页之间来回点击，因为翻页后上一页的读取结果对模型不可见。

## 子目标

模型普通响应可附 `subgoals`，在同一轮更新 `taskPlan`，不额外请求模型：

- 每项 `{id, title, status, checks?}`；status 为 pending/active/completed/blocked；id 为 1–40 位字母数字或 `_`/`-`，title ≤ 120 字符；每次最多 8 项更新、最多存 8 项；同 ID 替换，`[]` 清空。拒绝额外字段，不保存私有思维链。
- completed 必须带 1–5 个条件，按本轮规划快照核对；不满足则降为 active。核对的是规划时的页面，不是后续动作效果，也不能替代 done 的完成条件。
- 记忆变更时 `taskPlan` 清空，并删除结果/归档/检查点请求中的 `subgoals` 元数据（不删除动作、expected、deadline、dispatch）。

## 导航与任务范围

- `navigate`：复用动作检查点，自动绑定 `url_equals`；后台只派发一次，回执不明则只读等 URL，worker 恢复不重发。
- 范围修改（`changeOrigins`，仅可信侧栏）：核对 taskId/scopeRevision，新增来源须已有主机权限；成功后 abort、取消调度、轮换 token、暂停为 `scope_changed`，清空读取范围、摘要、usage 锚点、计划和问题，保留结果与未确定检查点。
- 浏览器 `permissions.onRemoved` 触发复核，只暂停缺少当前主机权限的任务（`permission_denied`），不改范围。
- 上述暂停保留 executing/check；继续时按原条件和 deadline 只读核对，不重放。

## 跨来源切换

每次 turn 先读浏览器 URL。来源变化时 `adoptOrigin` 校验主机权限；通过核对后自动记录目标来源，不要求预先加入任务：

- 原操作只有 URL 条件且实际 URL 满足：只读核对后切换。`navigate` 的 `url_equals` 未命中但实际 URL 与目标同来源（站内重定向）：记 `NAVIGATION_REDIRECTED` 后切换，不重发导航。无条件的 executing、旧 DOM 条件或重定向到其他来源：暂停并保留 check/deadline/dispatch，不在新站点评估旧字段；继续前须回到原站点。
- URL 变化或主文档开始加载触发 `navigationChanged`：取消旧模型/摘要请求并轮换 token。此时若无条件的动作仍在 executing 且未跨源（含同一 URL 的表单提交，加载事件不带新 URL），记为 `DOCUMENT_CHANGED` unknown 结果并回到 observe，不暂停、不重放。
- 切换由 `task-store.switchOrigin` 单独发布：新根只保留用户目标与补充、taskId、预算与累计统计、授权目录；结果、摘要、归档、计划、完成条件、笔记读取全部重新开始；只有 `tabTrail`、`handoffs`、`progress`、`tabHops` 原样保留（见 [多标签执行](#多标签执行)）。旧来源内容存入只读来源分区，模型看不到；返回旧来源也不恢复，只恢复该来源的未确定点击约束。

## 记忆版本

- 每次观察读取当前 origin 的网站笔记目录和全局目录及版本；版本变化则清理旧摘要和读取缓存，模型返回后再核对一次，变化即丢弃计划。
- 用户修改网站笔记：取消同站请求，暂停同站运行任务。修改全局笔记：取消所有站点请求，暂停各活动任务。两者都保留等待期限和 executing 检查点，继续时先只读核对。
- 补充指令设置 `memoryReview` 提醒，成功写入笔记或用户手动修改记忆后清除。

## 任务复盘

复盘只在两个时机触发，条件相同：注入了 `review`，且任务做过网页动作、有补充指令或已有摘要；纯问答不复盘。轮数用完的任务也复盘（实际用量比上限多 1 轮）。复盘不读页面、不发网页动作。

- 完成：任务进入 completed 时（模型报告或完成条件核实）记 `reviewState='pending'`，tick 收尾时发出一次复盘请求（`reviewState='running'`，计一轮）。
- 新对话（清空）：任务未复盘（`reviewState` 不是 done，含运行中、暂停、停止、失败、结束，以及已完成但复盘尚未发出）时，先停止任务，再用清空前的状态与原因发一次脱离任务的复盘（`detachedReviews`），随后删除记录；「结束」本身不触发。

- 写入：按返回顺序以 `source:'model'` 先写网站/全局笔记、再写技能（附 sites 与写入时来源 from），版本用请求前读取的值（CAS），冲突即停止，已写入的保留并在时间线说明；写全局笔记与普通全局写入一样使其他在途请求失效。
- 取消：请求控制器登记在任务上，补充指令、停止、结束、用户编辑全局记忆都会中止；返回后再核对 taskId、token 和 completed 状态，不符即丢弃。补充指令把 `reviewState` 清空，下次完成重新判断。
- 脱离任务：清空时已在请求中的复盘不中止，与清空触发的复盘一样脱离任务继续，任务记录照常删除，同一标签页可立即开始新任务，新任务不会取消它；写入仍按 CAS 版本，结果不再记到时间线（记录已删），可在设置「管理记忆」查看；用户编辑全局记忆仍会中止。
- 结果：有写入时时间线记一行「任务复盘：…」；无内容不显示；失败记「任务复盘未完成」，任务状态与结果不变。worker 在复盘中重启则本次复盘丢失，不重试。

## 多标签执行

任务同一时间只有一个执行标签页（`tabId` = `activeTabId`，即 binding 所在标签）；观察、动作、核对、指针都只作用于它，其他成员不读取、不注入。

- 模型输入：成员多于 1 个时附 `tabs`（仅本任务仍打开的成员：tabRef、kind、active、origin、≤ 80 字符标题），放在 page 前；标题按不可信网页数据处理。
- 其他标签：每轮附 `otherTabs`（`listTabs` 中不属于任何任务的 HTTP/HTTPS 标签，≤ 20：`open1`…、origin、≤ 80 字符标题），不含 tabId、URL 和正文；映射写入 `tabCandidates` 后才请求模型。
- 侧栏新建或补充任务带 `browserWide=true`：候选标签通过下述检查且已有主机权限时，自动 join 并切换，无须侧栏逐标签批准；缺少权限及旧任务仍走批准流程。来源切换保留此字段；其他任务占用与串行执行边界不变。
- `tab_switch` 到 `openN`：核对映射存在、标签仍打开且 URL 未变、为 HTTP/HTTPS、未被占用、成员未满 8 个（`TAB_NOT_LISTED` / `TAB_CLOSED` / `TAB_CHANGED` / `UNSUPPORTED_PAGE` / `TAB_OWNED` / `TAB_LIMIT`），需要批准时暂停为 `tab_access`（`tabRequest`），不读取目标。侧栏 `task:tab-access` → `runtime.tabAccess`：允许时重新核对，`changeMembers` join（user_joined）后 `switchTo`；拒绝记 `TAB_ACCESS_DENIED` 并重新规划。`resume` 在待确认时拒绝；停止、接管、补充指令使请求失效。
- `tab_switch`：tabRef 必须在目录中、不是当前执行标签、浏览器确认仍打开且为 HTTP/HTTPS，否则返回 not_sent 错误结果（`TAB_NOT_MEMBER` / `TAB_ALREADY_ACTIVE` / `TAB_CLOSED` / `UNSUPPORTED_PAGE`）交给模型重新规划。通过后在队列内 abort 旧请求，`store.switchTab` 轮换 token 与 scopeRevision，清 pending/check/读取范围，不重置轮数，不激活浏览器前台。迟到回复因 token 与 binding 均已变化而丢弃。
- 切换轨迹与交接：`switchTo`（tab_switch、侧栏允许后的切换、tab_open）在任务记录追加 `tabTrail`（≤ 12 条 `{action, from, fromOrigin, to, time}`），计划带 `handoff`（≤ 2000 字符，只允许 tab_switch/tab_open）时追加到 `handoffs`（最近 3 条 `{from, origin, text, time}`）。两者经 switchTab/switchOrigin 保留并作为模型输入，交接笔记是模型自己写的不可信数据。
- 防循环：`tabHops` 每次切换 +1，网页动作结果写回、继续、补充指令、回答选择时清零；达到上限（6，目标模式 10）时 tab_switch 到成员或 tab_open 不执行，暂停为 `no_progress`。请求读取 `openN` 由用户确认，不受限。
- 目标标签来源不同：下一轮照常走 [跨来源切换](#跨来源切换)（主机权限、来源分区、上下文清空）；缺少权限则暂停为 `permission_denied`，不读取目标页。
- `tab_open`：先查目标主机权限（缺少则暂停为 `browser_target`，不创建），成员已满 8 个则拒绝；写 executing 创建意图后调用一次 `tabs.create`（后台、opener 所在窗口）。用浏览器返回的 tabId 登记为 task_created 成员（停止后仍登记，避免无主标签），再切换执行目标到新标签。新标签首次提交前 `url` 为空（带 `pendingUrl` 或 `status=loading`），`tab()` 返回 `NAVIGATION`，按页面加载等待，不判为权限或关闭。`tabs.create` 失败或回执不明 → 暂停 `uncertain`；worker 在执行中重启 → 按现有 executing 规则暂停。从不重试、不按 URL 或标题认领。
- `tab_close`：只接受非执行中的 task_created 成员，且其当前来源仍在 `allowedOrigins`（被用户导航到别处的不关）；写 executing 后调用一次 `tabs.remove`，再向浏览器确认已不存在才移出目录，仍存在则返回 `TAB_STILL_OPEN`，不重试。

## 成员关闭

`tabs.onRemoved` → `runtime.memberClosed(tabId)`：

- 执行标签页、仍有其他打开的成员：立即 abort，取消调度，把绑定移到第一个仍打开的成员（目录顺序）并暂停为 `active_tab_closed`；进行中的动作检查点记为 unknown 结果（`TAB_CLOSED`）并加入 `uncertainClicks`，不在新标签核对旧条件，不重放。completed/stopped/failed 保持原状态。
- 执行标签页且无其他打开成员：`store.closeMember` 归档为 ended/`member_closed`，保留 pending/check 作为未知证据，释放所有成员；迟到回执不能回写或重新派发。
- 非执行成员：只从目录移除（`changeMembers` closed），任务状态、token 与预算不变。
- 启动 recover 先取浏览器标签 ID 清单，缺失的执行标签页和成员走同一路径；清单查询失败则不推断关闭。

## 成员目录

- `members(tabId, taskId)`（仅可信侧栏）：返回成员目录（tabRef、类型、是否执行中、是否打开、当前 origin、≤ 80 字符标题、是否在任务范围）和可加入的 HTTP/HTTPS 标签页（≤ 50，标记是否被占用）。
- `changeMembers`：核对 taskId 与 membersRevision；加入前向浏览器确认标签仍打开且为 HTTP/HTTPS；可移出除执行标签页外的任意成员，移出不关闭网页。
- 侧栏命令（get/stop/takeover/resume/finish/choose/approve/成员/范围/诊断/清空）从非执行成员标签发出时，后台经 `runtime.resolve` 作用于其任务的执行标签页；记忆仍按发出标签，历史为全局列表。发送：所属任务未 ended 时作为补充指令；已 ended 时先释放该标签（`release`），再在此标签新建任务。

## 诊断

- 模型、摘要、工具派发统一计时：`metrics.timings.{model,summary,tool}` = attempts/completed/failed/totalMs/lastMs。completed 只表示调用返回，不代表业务成功；attempts−completed−failed 为中断未回报次数。停止后的迟到结果不补写。
- `task:diagnostics` 需 tabId/taskId 且当前页来源与任务一致；按固定字段重建 `page-agent-diagnostics` v1 报告：状态/阶段、轮数、metrics、timings、保留结果的工具与 V2 状态分布。不含任何标识、URL、目标、正文、笔记、错误文本；未知工具名不输出。读取不修改存储。
