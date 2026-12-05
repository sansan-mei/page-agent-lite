# 测试

本文只写怎么测、覆盖什么、还没验证什么。每次实际执行的命令和数字写在提交信息或 PR 描述里。

## 三个层级

| 层级 | 工具 | 能证明 | 不能证明 |
|---|---|---|---|
| Node 模拟 | `npm test`：Node VM + linkedom + Chrome API 替身 | 运行器、存储、协议、条件、侧栏逻辑 | 真实浏览器事件、扩展生命周期 |
| 浏览器 + stub 模型 | Playwright 加载真实 MV3 扩展或真实 DOM，模型用本机确定性 stub | 注入、isolated world 消息、真实 DOM 事件、worker 终止、session/IndexedDB | 线上模型的决策质量 |
| 真实模型 | 人工在真实网站执行 | 端到端效果 | — |

三层结果分开报告，下层通过不能替代上层。

## 命令

```sh
npm ci --ignore-scripts --no-audit --no-fund
for f in extension/*.js scripts/*.cjs; do node --check "$f"; done
npm test
git diff --check
```

浏览器脚本需要 Playwright 和 Chromium/Edge，只访问 Playwright 路由的合成页面：

| 脚本 | 覆盖 |
|---|---|
| `scripts/browser-smoke.cjs` | 完整扩展链路：内部页对话与目标授权、任务、填写/点击、翻页、导航与跨来源、宫格图块只改 class 时回报 `TARGET_VISUAL_CHANGED` 且不重复点击、等待阶段 worker 终止、丢回执不重发、记忆与浏览器重启、历史、范围、成员关闭、诊断 |
| `scripts/history-tools-smoke.cjs` | 真实 IndexedDB 的结束摘要正文/索引持久化、旧记录兼容、分页、脱敏和来源隔离；模型回复用本机替身 |
| `scripts/page-read-smoke.cjs` | 分页/查找、区域读取与核对、敏感字段排除、离屏点击 |
| `scripts/upload-file-smoke.cjs` | 真实 DOM + 消息 stub：原生 File/DataTransfer 与文件字节、input/change、可见/关联隐藏/包装上传控件、同源 iframe、旧快照、accept/multiple 与目标变化；不证明线上网站接收成功 |
| `scripts/upload-extension-smoke.cjs` | 临时 profile 加载真实 MV3 扩展与本机模型/上传 stub：侧栏选文件、元数据模型输入、上传前批准、拒绝不上传、重新批准、executing 检查点、一次 multipart 请求与二进制校验、窄侧栏无横向溢出 |
| `scripts/form-input-smoke.cjs` | 原生 setter、beforeinput 取消、回滚、节点替换、值清洗、敏感字段授权与旧快照拒绝 |
| `scripts/aria-select-smoke.cjs` | listbox 分组、同名选项、ARIA 状态核对 |
| `scripts/editable-smoke.cjs` | 纯文本 contenteditable |
| `scripts/hover-controls-smoke.cjs` | 可点击行内的悬浮操作（a、aria-haspopup）、visibility 覆盖与继承隐藏、真实点击 |
| `scripts/overlay-smoke.cjs` | 部分遮挡改点可见点、完全遮挡回报遮挡层控件 key 且不派发、按 key 关闭浮层后重试、固定底栏居中后点击 |
| `scripts/cross-origin-extension-smoke.cjs` | 加载真实 MV3 扩展，真实框架发现、权限范围、isolated world 注入、敏感授权、填写、核对、旧快照拒绝、真实运行器权限暂停不重试及加入范围后继续、重复/失败核对不移动指针、记住授权跨浏览器重启、其他顶层来源隔离与忘记授权；不点付款，模型决策为本机函数 stub |
| `scripts/cross-origin-frame-smoke.cjs` | 真实跨源 DOM + Chrome API 替身：任务范围、敏感字段授权、填写与核对、过期快照、取消、遮挡、权限撤销与框架导航；不点付款 |
| `scripts/iframe-smoke.cjs` | 同源 iframe 读取与 frame 标注、跨源/嵌套标注未读、框架内敏感字段排除、填写/勾选/选择/按键/点击、区域核对、框架内滚入视野、顶层遮挡、移除框架后过期 |
| `scripts/input-smoke.cjs`、`wheel-smoke.cjs`、`svg-click-smoke.cjs`、`page-pointer-smoke.cjs` | 按键/双击/右键、滚轮、SVG 命中点击、虚拟指针常驻、移动途中换目标/重复定位、到达后点击反馈、滚动/缩放/清理与减少动态效果 |
| `scripts/ui-preview.cjs` | 用合成数据生成 README 预览图，检查 320/390/480px 侧栏无横向溢出；`PAGE_AGENT_LOCALE=en` 渲染英文界面到 `tests/browser-output/en/`，不覆盖 `docs/assets` |

- 除 `browser-smoke.cjs`、`cross-origin-extension-smoke.cjs` 和 `upload-extension-smoke.cjs` 外，组件脚本用真实 DOM + Chrome 消息 stub，不是完整扩展。
- `browser-smoke.cjs`：CI 中用 xvfb 运行；本机加 `--local` 无窗口运行并允许未提交源码。只在临时复制的 manifest 里注入 loopback 权限，fixture 预置主机权限。
- 环境变量：`PAGE_AGENT_CHROMIUM` 指定浏览器；`PAGE_AGENT_SMOKE_OUTPUT` 指定输出目录（默认 `tests/browser-output/`，不提交）。使用临时 profile，不碰用户配置。
- 侧栏文档在测试标签页打开，不是原生侧栏。
- 界面翻译：`tests/i18n.test.js` 校验两份 `messages.json` 键与占位符一致、页面与脚本引用的键都存在、英文界面下侧栏/设置页无中文静态文案、默认回复语言跟随界面语言且不覆盖已保存值；其余 UI 测试用 `tests/i18n-helper.js` 以 zh_CN 文案运行。

附件输入：`tests/attachment-consent.test.js` 覆盖批准前不请求模型、一次/任务/拒绝、撤销、目标变化、停止/接管、后台恢复与迟到准备；`tests/text-input.test.js` 覆盖格式、编码、限额、任务文件方式原子切换、纯文本内容块、仅信息不发正文与 token 预算；`tests/pdf-input.test.js` 覆盖任务归属、原件标记、请求格式、拒绝不降级、停止/迟到读取与删除；浏览器专项在 `scripts/pdf-input-smoke.cjs` 用真实 MV3 和本机模型 stub 核对授权卡拒绝后的仅信息、一次/任务允许后的 PDF 与 JSON/MD/TXT 内容、撤销后重问、表单填写及网页上传仍需批准。

上传专项 Node 用例：`tests/upload-files.test.js` 检查暂存校验、限额与任务归属；`tests/file-upload-runtime.test.js` 检查批准前不读字节、一次/任务会话批准（含后续文件）、撤销、拒绝/过期/外任务文件、停止/接管/导航/补充指令/撤销、迟到读取不派发、worker 恢复不重放与跨来源重新批准。实际执行结果另行报告。

## CI

`.github/workflows/ci.yml`：`test` job 跑 `node --check extension/*.js` 和 `npm test`；`smoke` job 安装 Playwright Chromium 跑 `browser-smoke.cjs`、`history-tools-smoke.cjs`、`upload-file-smoke.cjs`、`upload-extension-smoke.cjs` 和 `pdf-input-smoke.cjs`，上传 `tests/browser-output/`。`.github/workflows/pages.yml` 只部署 `site/` 宣传页，不跑测试。`.github/workflows/release.yml` 在推送 `v*` tag 时用 `scripts/release-check.cjs` 核对版本与 CHANGELOG，再跑 `npm test` 后打包发布。

## 尚未验证

- 附件内容：真实服务商/第三方中转接受情况、真实模型的识别质量（扫描件、加密、复杂排版）、费用与页数/token 上限；浏览器 stub 只验证数据传递，不证明模型读懂正文。

- 受控上传：原生侧栏位置与系统文件选择器、结束/清空后的真实存储清理、跨源框架拒绝、线上网站接收及真实模型端到端尚未验证。上传事件为合成事件（`isTrusted=false`）；只接受真实用户事件或原生选择器交互的网站需手动上传，合成站点 smoke 不证明这些网站兼容。

- 跨源 iframe：原生权限弹窗、线上支付组件、重定向/嵌套框架与真实模型端到端；合成站点 smoke 不替代真实支付页验收。

- 线上真实模型：规划、记忆选择、摘要质量、子目标质量、缓存命中与费用。
- 原生工具调用：请求体、tool_call 转换、多调用/坏参数拒绝、auto 回退与记忆只有 Node 假 fetch，浏览器 smoke 的假接口按 tool_calls 应答；真实服务商（OpenAI、DeepSeek、通义、Ollama 等）对 `tools`、`tool_choice:"required"`、`parallel_tool_calls` 的接受情况及 400 正文措辞未验证。
- Claude 格式：请求头与请求体、回复映射、围栏去除、auto 回退由 Node 假 fetch 覆盖，浏览器 smoke 不覆盖。2026-11-27 在 Anthropic 兼容中转（claude-opus-5-5）上实测：`tool_choice` any/tool 返回 400，auto + `disable_parallel_tool_use` 正常返回单个 tool_use，并用 backend.js 真实请求完成一轮；官方 Anthropic API（OAuth 通道）同样拒绝 any/tool、接受 auto；API key 通道与提示缓存命中未验证。
- 看图：探测分类、图片请求体（OpenAI `image_url` 数据 URL / Claude base64 块与最后一张图的缓存标记）、图片类 400 回退、识别模型请求、附图存储（IndexedDB 替身）与运行器的认领/识别/清理只有 Node 模拟；真实服务商对小图探测的回复、400 正文措辞、识别质量与图片缓存命中，以及真实 IndexedDB 升级到 v6 均未验证。侧栏选择/粘贴/拖入、缩略图、数量与类型限制、设置页识别模型只有 linkedom + 替身（canvas 压缩用假 Image/canvas）；真实浏览器中的 canvas 压缩质量、剪贴板与拖放事件、缩略图布局未验证。
- 原生侧栏位置与工具栏手势、原生主机权限弹窗（授权/拒绝/重试）、权限升级后重新启用。
- 动作派发瞬间强杀 worker/浏览器进程（目前只验证了等待阶段的真实 worker 终止；派发中与跨来源恢复仅模拟）。
- 真实 React/Vue 等框架、组件库、视频站点、慢加载页面与多种动态网站。
- IndexedDB 配额耗尽、升级阻塞、隐私模式；扩展卸载/升级后的数据丢失。
- 原生下载对话框；真实用户数据下诊断导出的脱敏效果。
- `run_script`：注册与按可用性暴露、参数校验、结果截断/异常/超时、批准/拒绝/过期/作废、本任务内允许（同来源免暂停、跨来源/撤销/结束/权限移除后恢复暂停）、仅可信侧栏可批准、设置页权限申请与状态只有 Node 模拟（真实 runtime + browser-tools，`userScripts`、`permissions` 为替身）。真实 Chrome 中的 `userScripts.execute`、可选权限弹窗、「允许用户脚本」开关（无头 Chromium 无法打开）、MAIN/USER_SCRIPT 差异、侧栏批准卡片的真实布局，以及真实模型是否在合适场景选用并写出可读脚本均未验证。
- 英文界面只有 Node + linkedom 检查与一次英文侧栏截图；真实 Chrome 中 `__MSG_*__` 名称、`chrome.i18n` 语言切换与设置页英文布局未在浏览器验证。`ui-preview.cjs` 的长对话步骤仍用旧 `task:1` 存储键推送更新，当前会在该步失败。
- 目标模式与核对后重新规划：次数上限、未确定点击放行、完成条件重规划、侧栏开关与后台命令校验只有 Node 模拟；真实模型在目标模式下是否会重复副作用、真实富文本编辑器的空白改写是否都被宽松比较覆盖均未验证。
- `debugger` 真实输入：会话按需 attach/复用/释放、提示条取消、占用、中途断开、代次变化不发送，以及输入选择（只有到不了时自动回退、`trusted:true` 只发真实输入、已发出的合成点击不重发，含延迟 3 秒生效的回归）、内容脚本坐标与框架偏移只有 Node 替身（假 `chrome.debugger` + linkedom）；真实点击是否被网站接受、真实 Chrome 的提示条、取消行为、DevTools 同时打开、worker 终止后会话是否保留、坐标在缩放/高 DPI 下的准确性均未验证。
- 目标模式开启确认：确认卡片、取消不写存储不请求权限、确认按钮内请求 `userScripts`、常驻提示与一键关闭、悬停说明随状态切换只有 Node + linkedom（`tests/goal-mode.test.js`）；真实 Chrome 中的布局未验证。
- 目标模式免批准：脚本、截图、`trusted:true` 不暂停直接执行、普通点击带 `inputApproval='task'`、关闭目标模式后恢复暂停、开关关闭时仍 `REAL_INPUT_DISABLED` 只有 Node 模拟（`tests/goal-mode-approvals.test.js`）；真实 Chrome 中未验证。
- 截图/真实输入批准：三类动作 attach 前暂停、拒绝 `REAL_INPUT_DENIED`、允许一次只执行一次、本任务授权同标签同来源免卡片并在撤销/换来源/关开关后恢复暂停、worker 重启不执行待批准请求、停止/接管/导航作废、到不了目标只在本任务授权下回退、缺少批准的 browser-tools 不量不连、侧栏卡片与后台消息校验只有 Node 替身（`tests/real-input-approval.test.js` 等）；`browser-smoke.cjs` 在真实 Chrome 中覆盖 `trusted:true` 暂停、卡片文字、点「允许一次」后一次真实点击；截图与 `click_point` 的批准、本任务授权和拒绝在真实 Chrome 中未验证。
- 「真实输入与截图」开关：关闭时不 attach、`REAL_INPUT_DISABLED`、提示词与工具里无截图来源/`click_point`/`trusted`、关闭即 detach、设置行与开启目标模式时打开开关只有 Node + linkedom（`tests/real-input-setting.test.js`）；`browser-smoke.cjs` 在真实 Chrome 中点设置行开启开关并核对存储；真实 Chrome 中关闭时提示条消失未验证。
- 目标外观变化（`TARGET_VISUAL_CHANGED`）：class、style、子元素 class、aria-pressed 变化与无变化点击、真实输入 settle、提示文字、不触发无进展暂停只有 Node + linkedom（linkedom 无计算样式）；`browser-smoke.cjs` 在真实 Chrome 中覆盖合成宫格（class 切换背景/边框 → `TARGET_VISUAL_CHANGED`，无效果图块 → `NO_CHANGE`，合成输入）；`:focus` 排除与真实网站（neal.fun 宫格）未验证。
- `view_image`：CDP 截图白名单与 clip 计算（视口/元素、滚动偏移、长边 1568）、遮盖的施加/移除/失败不截图（linkedom 内容脚本，遮盖块位置用替身）、下一轮附带与只发一次、最多 3 张、跨来源不发、worker 重启后从附图库读回或报 `SHOT_EXPIRED`、不能看图时的识别文字（含失败重试 2 次、停止打断重试）与 observed 上限、附图再问、看图 400 后改识别只有 Node 替身（假 `chrome.debugger`、假附图服务）。真实 Chrome 中 `Page.captureScreenshot` 对后台标签页是否出图、clip 在缩放/高 DPI/双指缩放下是否准确、遮盖黑块在真实页面（transform、全屏层、深色模式扩展）上是否盖准、真实 IndexedDB 中的截图读写，以及真实模型是否在合适场景调用 view_image 并把要点记进 progress 均未验证。
- `click_point`：参数校验、只对能看图的模型暴露、截图未看过/换文档/超过 60 秒/越界/非视口截图时不派发、像素到 CSS 像素换算、`executing` 检查点、一张截图只点一次、滚动或窗口变化时 `POINT_STALE`、按下后失败为 unknown 只有 Node 替身（假 `chrome.debugger`、假内容脚本回复）；真实 Chrome 中 `agent:viewport` 的取值、高 DPI/缩放下坐标是否落准、真实模型是否给出准确坐标均未验证。
- 多成员任务：成员加入/移出/关闭、otherTabs 列表与读取授权、tab_switch、tab_open/tab_close、执行标签关闭改绑、切换中断对账只有 Node 模拟（真实 store + 假浏览器）与侧栏 stub 测试；真实浏览器中的 `tabs.create`/`tabs.remove`、后台标签加载与注入、原生侧栏在成员标签上的表现、侧栏读取授权卡片的真实渲染、真实模型是否合理选用标签工具均未验证。
