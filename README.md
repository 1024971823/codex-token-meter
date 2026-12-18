# Agent Token Meter / Codex Token Meter

实时查看 AI 编程助手主 agent 和每个子 agent 的 token 用量和费用估算：输入、缓存输入、输出、推理 token、所用模型、每次请求增量和趋势。支持 Codex、Claude Code、Antigravity、Devin 和 omp（Devin 云端显示 ACU）。

- **独立桌面软件 Agent Token Meter**：自动识别本机的各个工具，见下一节。

Codex 插件另外提供五种界面：

- **桌面版内嵌面板**（原型）：Codex 桌面版和 **ChatGPT 桌面版**（Work 模式 / 桌面版里的 Codex）里的一个小窗口——会话旁边的面板或侧边栏入口，自动显示当前对话，数据来自本地 MCP 服务，不走浏览器。见「桌面版内嵌面板」和「在 ChatGPT 桌面版里使用」。
- **悬浮小窗**：约 360×480 的小页面，可置顶浮在 Codex 桌面版 / IDE / 终端上方，**自动跟随你正在使用的 Codex 会话**。
- **Codex CLI 状态栏**：直接显示在 Codex 终端底部，跟随当前线程（Codex 0.171+ 实验功能）。
- **终端 TUI**：在另一个终端里运行，按 agent 树实时刷新。
- **网页仪表盘**：`http://127.0.0.1:4399`，通过 SSE 实时推送。

## 独立桌面软件：Agent Token Meter（0.6.0）

不依赖 Codex 或 ChatGPT 的独立桌面应用（Windows / macOS / Linux），**自动识别**本机装了哪些 AI 编程工具，连上有数据的工具后实时显示每个会话的主 agent / 子 agent、模型、输入 / 缓存 / 输出 / 推理 token、费用估算：

| 来源 | 覆盖的产品 | 数据来自 | 显示内容 |
|---|---|---|---|
| Codex | CLI、Codex 桌面版、IDE 扩展 | `~/.codex/sessions/**/rollout-*.jsonl` | token、模型、子 agent 树、费用 |
| Claude Code | CLI、Claude 桌面版里的 Claude Code、IDE 扩展 | `~/.claude/projects/**.jsonl`、`~/.config/claude/projects`（或 `$CLAUDE_CONFIG_DIR`），子 agent 在 `<会话>/subagents/` | token（含缓存读写）、模型、子 agent、费用 |
| Antigravity | IDE、CLI、ACP | `~/.gemini/antigravity*/conversations/*.db`、`~/.config/antigravity/conversations`（或 `$ANTIGRAVITY_DATA_DIR`），只读 | token、模型（Gemini / Claude / GPT-OSS）、费用 |
| Devin 本地 | Devin for Terminal、Devin 桌面版的本地 agent | `~/.local/share/devin`、`%APPDATA%\devin`（或 `$DEVIN_DATA_DIR`） | 实验性：格式未公开，尽量读取会话、token 和 ACU |
| Devin 云端 | 网页版、Slack、Devin 桌面版、API 发起的会话 | Devin API v3（需要服务用户 API 密钥 `cog_…`） | 每个会话的 ACU、状态、子会话、模型档位，可点开会话链接 |
| omp | CLI（omp 命令行 agent） | `~/.omp/agent/sessions/<项目>/*.jsonl`（或 `$OMP_DATA_DIR`） | token（含缓存读写）、模型、spawn 出来的子 agent、费用 |

<img src="docs/desktop-app.png" width="720" alt="Agent Token Meter 总览页：Token 总量、构成、吞吐时间线、模型排行">

每个来源有一个状态：**活跃**（有最近会话）、**已连接**（找到数据目录）、**已安装**（找到命令或正在运行的桌面应用，但还没有数据）、**未发现**、**需要 API 密钥**、**错误**。同时检测正在运行的 Codex / Claude / Antigravity / Devin 桌面应用和 Codex / Claude / Antigravity / Devin / omp 命令行进程。

**界面**：明日方舟「莱茵生命」风格：白/金属底色 + 绿/青/橙点缀、蜂巢动态背景、扫描线。桌面版在同一个主窗口里工作。顶部切换「Token 仪表盘」「任务中心」「模型与新会话」「设置」，明暗主题共用。切换页面时会保留仪表盘当前视图、任务筛选和未提交的退回意见。仪表盘左侧还有五个用量页面：

| 页面 | 内容 |
|---|---|
| 总览 | Token 总量和子代理占比环、Token 构成（新输入 / 缓存 / 输出 / 推理）、15 分钟吞吐时间线、模型排行、来源分布、运行中的代理 |
| 会话与代理 | 会话列表（带趋势线）、会话合计 / 费用 / 子代理 / 请求数、代理拓扑图（圆点大小 = token，运行中的连线会流动）、每个代理的分段用量条 |
| 模型 | 模型份额环、费用对比、每个模型的 token 构成和使用它的代理数 |
| 数据来源 | 各来源的连接状态卡片（点一下只看这个来源）、Token 来源占比、会话数量 |
| 历史 | 今日 / 近 7 天 / 本月的 token 和费用、每日用量柱状图（按来源堆叠，叠加每日费用线，可切换 7 / 30 / 90 天）、来源占比、模型排行、日均和峰值日；数据来自本机历史文件，重启后不丢失 |

- 顶部可以按来源筛选、选择会话时间范围（最近 30 分钟 ~ 全部会话）；所选页面、来源、会话和主题会记住。
- 开场有仿「访问验证」动画，每个标签页只播一次，点击或按任意键跳过；网址加 `?noboot` 可直接跳过。
- 数字滚动、token 变化时卡片闪烁；系统开启「减少动态效果」时自动关闭所有动画。
- 桌面版点右上角切换明暗主题，网页版在仪表盘左下角。窗口宽度 ≤ 860px 时，用量页面的左侧导航变成顶部导航栏。
- 会话卡片可以用 Tab 键聚焦、Enter / 空格选择。
- 关掉主窗口会缩到托盘。托盘菜单里的功能也会切换到同一个主窗口。需要独立显示用量时，点右上角「悬浮窗」或托盘菜单里的「悬浮小窗」，可设置置顶。

**Agent Hub · 任务中心（仅桌面版）**

点顶部「任务中心」，或从托盘打开。开发环境可用 `npm --prefix desktop run tasks`。一个主会话对应一项任务，子代理活跃情况和用量合并展示。按智能体、项目路径或关键词筛选；按 `/` 搜索、`↑` / `↓` 切换任务。点「活动记录」看会话与本机操作，右上角时钟可看全部动态。

- **等我处理**：来源明确报告等待、报错、中止，或你手动标记需要处理。并非所有工具都报告等待状态；输入和批准仍需回到原工具。
- **工作中**：主会话或子代理报告运行且近 5 分钟有更新。**最近会话**包含普通回合结束、空闲或运行信号过期的会话。来源状态是线索，不代表任务已交付。
- **待验收**：手动点「标为待验收」，在原工具或项目核对结果。验收通过会自动归档；「退回修改」必填意见，保存后移入「等我处理」，**不会自动给 AI 发消息**。
- **已归档**：也可以不验收直接归档。手动状态优先，选择「恢复跟随会话」后按来源重新分类。可从任务详情逐步撤销本机操作，撤销本身也会留在活动记录中。

仅操作过的任务会在桌面用户数据目录的 `workbench-tasks.json` 中保存会话摘要（含标题、项目路径、模型、用量）、操作和意见。标题可能包含首条消息的片段，请勿在意见中填写敏感信息。超出监测范围后仍可查看已保存快照。任务记录不写入用量账本、项目文件或工具配置，不通过网页 API 提供。

**Agent Hub · 模型与新会话（仅桌面版）**

1. 在主窗口顶部或托盘菜单选择「模型与新会话」。也可以从「会话与代理」的会话详情点「选择下次会话模型」，直接定位到对应工具。
2. 选择本机 CLI（Codex、Claude Code、Antigravity `agy`、Devin 本地或 `omp`），搜索名称或 ID，点选即保存。列表来自该 CLI，不是历史用量或计价表。账号或配置变动后可刷新。
3. 点「新建会话」，选择可信的项目目录。工作台会在该目录复查所选模型，再在系统终端打开 CLI；若模型不可用，请改选或「恢复默认」。取消选目录不会启动会话，也不会清除偏好。

工作台按工具将模型 ID 保存在桌面应用用户数据目录的 `workbench-models.json`。重启后仍生效，直到改选或恢复默认。只对从工作台发起的**新会话**传 `--model`，不切换当前会话、不改 CLI 全局配置；直接在其他终端或 IDE 新建会话仍由它们自己决定模型。别名的实际映射、登录、权限及配额由 CLI 决定。

需安装相应 CLI 并确保桌面应用可以找到它。Linux 需可用的图形终端，macOS 使用 Terminal，Windows 需 Windows Terminal (`wt.exe`) 和可直接执行的 `.exe`（不运行 `.cmd` 脚本）。支持 `--no-daemon` 的 Codex 会独立运行；`omp` 每次使用新的会话 ID，避免自动恢复旧会话。网页版、Devin 云端仅提供监测，不能启动本机 CLI。

| 会话与代理 | 模型 |
|---|---|
| <img src="docs/screenshots/sessions.png" alt="会话与代理页"> | <img src="docs/screenshots/models.png" alt="模型页"> |
| **数据来源** | **暗色主题** |
| <img src="docs/screenshots/sources.png" alt="数据来源页"> | <img src="docs/screenshots/sessions-dark.png" alt="暗色主题的会话与代理页"> |
| **开场动画** | **窄窗口（顶部导航）** |
| <img src="docs/screenshots/boot.png" alt="访问验证开场动画"> | <img src="docs/screenshots/narrow.png" alt="窄窗口布局" width="380"> |

莱茵生命 ∞ 标志取自开源粉丝主题 [Galaxy-2001/Rhine-Lab-Codex-Theme](https://github.com/Galaxy-2001/Rhine-Lab-Codex-Theme)（MIT 许可），见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。「莱茵生命」「明日方舟」及相关标识归鹰角网络（Hypergryph）等权利人所有，本项目是非官方的粉丝风格工具，与其无关。

**设置**：点顶部或托盘菜单中的「设置」。可以开关每个来源；填 Devin API 密钥（app.devin.ai → Settings → Devin API → Service users），密钥用系统钥匙串（safeStorage）加密存在本机，只发给 `api.devin.ai`。切到其他页面会清空尚未保存的密钥输入。也可以用环境变量 `DEVIN_API_KEY` / `DEVIN_ORG_ID`。

**安装**：到 GitHub Actions 的 `desktop` 工作流下载对应系统的安装包（`.exe` / `.dmg` / `.AppImage` / `.deb`），或自己构建：

```bash
cd desktop
npm install
npx install-electron --no      # Electron 43 需要 Node >= 22.12
npm start                      # 开发运行
npm run workbench              # 直接切到 Agent Hub 的模型与新会话页面
npm run dist                   # 打包当前系统的安装包，输出到 desktop/dist/
```

安装包没有代码签名：macOS 首次打开要在「系统设置 → 隐私与安全性」里允许，Windows SmartScreen 选「仍要运行」。

### 发布新版本

在 `package.json`、`desktop/package.json` 和 `plugins/codex-token-meter/.codex-plugin/plugin.json` 中统一更新版本号（测试会检查三者一致），然后推送版本标签：

```bash
git tag v0.6.0 && git push origin v0.6.0
```

CI 会构建 Windows / macOS / Linux 安装包，并将它们附加到 GitHub Release。

**不想装桌面应用**：命令行 `agent-token-meter`（随本包安装）默认连接全部来源，和 `codex-token-meter` 一样有 `tui` / `web` / `summary` / `json` / `mini`：

```bash
agent-token-meter web --open                 # 多来源网页仪表盘
agent-token-meter summary                    # 文本摘要（含各来源连接状态）
codex-token-meter --providers codex,claude,omp   # 原命令也能用 --providers 选来源
```

Codex 插件（MCP 面板、状态栏、hook）保持只看 Codex，用法不变。

<img src="docs/mini-window.png" width="320" alt="悬浮小窗：当前会话的 token 构成环、四项 token 和每个代理的用量">

悬浮小窗：显示当前会话的总 token、最近增量、费用、输入 / 缓存 / 输出 / 推理四项和每个代理的分段用量条。

命令行需要 Node >= 18。除了 Devin 云端需要 API 密钥，其他来源都不需要密钥。唯一的第三方依赖是可选的 `sql.js`，只在读取 Antigravity 时使用。

## 原理

Codex 会把每个线程（包括每个子 agent）写入 `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl`（默认 `~/.codex`）。Token Meter 持续 tail 这些文件：

| 数据 | 来源 |
| --- | --- |
| 父子关系、昵称、角色 | `session_meta.source.subagent.thread_spawn` |
| 模型、推理强度 | `turn_context.model` / `effort` |
| token 用量 | `token_usage_record`（新版），否则 `event_msg.token_count` |
| 状态 | `task_started` / `task_complete` / `turn_aborted` |

fork 出的子 agent 会继承父线程历史，继承部分（`subagent_history_start_ordinal` 之前的记录）不计入子 agent。

## 费用估算

每个 agent、每个模型、每个会话和全部会话都会显示一个**预估费用（USD）**，出现在 TUI 的「费用」列、网页仪表盘和悬浮小窗、CLI 的 `summary` / `json` 输出，以及 MCP `token_usage` 工具和 Codex CLI 状态栏里。

### 怎么算的

按各厂商 API 官方定价（美元 / 每百万 token）换算，定价日期 **2026-11-22**：OpenAI（<https://platform.openai.com/docs/pricing>）、Anthropic Claude（<https://www.anthropic.com/pricing>，含 5 分钟缓存写入价）、Google Gemini（<https://ai.google.dev/gemini-api/docs/pricing>，按 ≤ 200k token 的提示价）。下表是 OpenAI 部分；Claude 和 Gemini 的价格见 `pricing.js`。

| 模型 | 输入 | 缓存输入 | 输出 |
| --- | --- | --- | --- |
| gpt-5 / gpt-5-codex / gpt-5.1 / gpt-5.1-codex / gpt-5.1-codex-max | $1.25 | $0.125 | $10 |
| gpt-5-mini / gpt-5.1-codex-mini | $0.25 | $0.025 | $2 |
| gpt-5-nano | $0.05 | $0.005 | $0.40 |
| gpt-5.2-codex / gpt-5.3-codex | $1.75 | $0.175 | $14 |
| gpt-5.4 / gpt-5.4-mini / gpt-5.4-nano | $2.50 / $0.75 / $0.20 | $0.25 / $0.075 / $0.02 | $15 / $4.50 / $1.25 |
| gpt-5.5 | $5 | $0.50 | $30 |
| gpt-5.6-sol（促销价，至少到 2026-11-30）/ gpt-5.6-terra / gpt-5.6-luna | $4 / $2 / $0.20 | $0.40 / $0.20 / $0.02 | $20 / $12 / $1.20 |
| gpt-4.1 / gpt-4.1-mini / gpt-4.1-nano | $2 / $0.40 / $0.10 | $0.50 / $0.10 / $0.025 | $8 / $1.60 / $0.40 |
| gpt-6.1-sol / gpt-6.2-sol / gpt-6-astra / gpt-6.2-astra | $2 / $2 / $10 / $8 | $0.10 / $0.10 / $1 / $0.40 | $10 / $10 / $50 / $40 |

计费规则（都在 `plugins/codex-token-meter/src/pricing.js` 里，有注释）：

- **缓存输入按缓存价算，未缓存的输入按输入价算**：`input_tokens` 已包含缓存 token，所以未缓存输入 = 输入 − 缓存。
- **推理 token 按输出价算，不另收费**：`output_tokens` 已包含推理 token。
- **写入缓存的 token 不重复收费**：`cache_write_input_tokens` 已包含在 `input_tokens` 里，按输入价包含在输入那一项中，不再单独计费（rollout 里没有缓存有效期，无法按 OpenAI 的缓存写入价单独计费）。
- **未知模型不显示费用，绝不显示 $0**：定价表里没有的模型会显示 `—`，部分模型未定价的合计会带 `~` 前缀（如 `~$0.12`），表示这只是已定价部分的合计。

### 这只是估算，不是账单

- 定价会变，模型会退役：内置定价表是 2026-11-22 的快照，实际账单以各厂商为准。订阅制（ChatGPT / Codex、Claude 订阅等）和 API 按量价是两回事，这里按 API 定价估算。
- 不含批量（Batch）折扣、区域附加费、工具调用等其他费用。

### 自定义定价

内置定价过时或模型不在表里时，可以覆盖，优先级：`--pricing-file` > `CODEX_TOKEN_METER_PRICING` 环境变量 > 内置定价。

```bash
# pricing.json：模型 -> { 输入, 缓存输入, 输出 }（美元 / 每百万 token）
# { "gpt-5": { "input": 1.25, "cached": 0.125, "output": 10 },
#   "my-model": { "input": 1, "cached": 0.1, "output": 5 } }
codex-token-meter summary --pricing-file ./pricing.json
CODEX_TOKEN_METER_PRICING='{"gpt-5":{"input":1.25,"cached":0.125,"output":10}}' codex-token-meter web
```

没提到的模型沿用内置定价；格式写错会直接报错，不会悄悄用旧价格。

## 快速开始

```bash
git clone <this repo> && cd codex-token-meter

node plugins/codex-token-meter/bin/codex-token-meter.js          # 终端 TUI
node plugins/codex-token-meter/bin/codex-token-meter.js web --open  # 网页仪表盘
node plugins/codex-token-meter/bin/codex-token-meter.js both     # 同时启动两者
```

也可以 `npm link` 后直接使用 `codex-token-meter`。

| 命令 | 作用 |
| --- | --- |
| `tui`（默认） | 终端界面。`q` 退出，`a` 切换“只看活跃 / 全部会话” |
| `web` | 网页仪表盘（`/api/state`、`/api/events` SSE、`/api/health`） |
| `both` | TUI + 网页 |
| `summary` | 打印一次文字摘要 |
| `json` | 打印完整 JSON 快照 |
| `mini` | 打开悬浮小窗（Chrome/Edge 无边框小窗口，地址 `http://127.0.0.1:4399/mini`） |
| `ensure-web` | 若网页服务未运行，则在后台启动（供 hook 使用）；`--focus` 时从 stdin 读取 hook 输入并切换悬浮窗跟随的会话 |
| `mcp` | stdio MCP 服务：Codex 状态栏 + `token_usage` 工具 + 桌面版内嵌面板（`token_meter_panel`，插件自动启动） |

选项：`--codex-home <dir>`、`--port <n>`（默认 4399）、`--host <addr>`（默认 127.0.0.1）、`--since <小时>`（默认 24）、`--open`、`--all`、`--pricing-file <文件>`（自定义定价，见「费用估算」）。

### 历史用量

<img src="docs/screenshots/history.png" width="720" alt="历史页：今日 / 近 7 天 / 本月、每日用量和费用趋势、来源占比、模型排行">

`web`、`both`、由 Codex 插件 hook 自动启动的仪表盘和桌面版会按本地日期、数据来源和模型保存 token 用量及 ACU；不会保存提示词或文件内容。命令行默认写入 `~/.agent-token-meter/history.json`（可用 `$AGENT_TOKEN_METER_HISTORY` 或 `--history-file <文件>` 修改），桌面版写入应用 user-data 目录下的 `history.json`。命令行可用 `--no-history` 禁止记录；历史保留 400 天。

运行 `agent-token-meter history` 可查看今天、近 7 天、本月、每日趋势和用量最高的模型；加 `--json` 输出 JSON。首次运行只会回填 `--since` 小时范围内的会话。

## 作为 Codex 插件安装

```bash
codex plugin marketplace add /path/to/codex-token-meter   # 或 Git 地址
codex plugin add codex-token-meter@codex-token-meter
```

插件提供：

- **SessionStart / UserPromptSubmit hook**：启动 Codex 时自动在后台运行仪表盘；每次你在某个会话里发消息，都会把该会话设为悬浮窗的“当前会话”。Codex 要求首次审核插件 hook；在交互式 Codex 启动时的 hook 审核界面里信任它即可（`codex exec` 下未信任的 hook 不会运行）。
- **MCP 服务 `token-meter`**：提供 Codex CLI 状态栏和 `token_usage` 工具（模型可直接查询当前会话的 token）。
- **`token-meter` skill**：在 Codex 里问“子 agent 用了多少 token”时，Codex 会调用 `summary` / `json` 回答并给出仪表盘地址。

### 悬浮小窗

```bash
node plugins/codex-token-meter/bin/codex-token-meter.js mini
```

或在网页仪表盘右上角点“悬浮窗”，或直接打开 `http://127.0.0.1:4399/mini`。

- 下拉框默认“自动跟随当前 Codex 会话”：在哪个 Codex 窗口/会话里发消息，小窗就切到哪个会话；也可以选中某个会话固定显示。
- 点“置顶”会弹出画中画窗口（Document Picture-in-Picture，Chrome / Edge 116+），始终浮在 Codex 等其他窗口上方，可拖动、缩放；关闭画中画后回到普通页面。

在终端 / IDE 里没有桌面版内嵌面板时，置顶悬浮窗仍是首选的“一直可见”方案（见下一节）。

### 桌面版内嵌小组件

`token_usage` 工具带有 `openai/outputTemplate` 元数据（MCP App）。在 ChatGPT 桌面版 / Codex Desktop 里，当模型调用 `token_usage`（比如你问“现在用了多少 token”）时，会在会话中内嵌渲染一个实时面板：随调用所在会话定位、每 1.5 秒从本地仪表盘拉取最新数据、仪表盘不在线时回退为调用时的快照并提示。小组件支持 inline / fullscreen / pip 显示模式。

**自动显示（不需要主动问）**：插件的 `UserPromptSubmit` hook 会向模型上下文注入一条指令，让模型每轮回复时自动调用一次 `token_usage`——每条回复里都带一个实时 token 面板。想关掉这个自动注入，把环境变量 `CODEX_TOKEN_METER_NUDGE=0` 设上即可。

### 桌面版内嵌面板（0.3.0 原型）

和上面那个每条回复自动出现的小组件不同，这个面板是你主动从侧边栏或会话里打开的。这是“把插件做成 Codex 软件内部的小窗口”的第一版，基于 OpenAI 的 Plugin Extensions / MCP Extensions（2026-09-29 DevDay 发布）：

- **这是什么**：MCP 服务新增一个 `token_meter_panel` 工具，带两个入口（entrypoint）——`thread`（会话内的内容页 / 侧边面板，离“内部小窗口”最近）和 `global`（桌面版侧边栏入口）。两个入口打开的是同一个紧凑面板（复用悬浮小窗的界面：每 agent 的 token + 费用、会话切换、刷新）。
- **怎么打开**：在 Codex 桌面版里安装插件后，从侧边栏找到 Token Meter，或在某个会话里打开它的面板（具体入口位置以你那版桌面应用为准；入口由桌面应用按 `_meta["openai/ui"]["entrypoints"]` 渲染）。
- **数据怎么来**：面板在沙箱里运行，**不联网、不读本地文件、不访问 `http://127.0.0.1:4399`**。所有数据都来自 MCP 工具的 `structuredContent`（整份快照：会话、每 agent 用量与费用、定价日期），面板每 5 秒重新调一次 `token_meter_panel` 刷新。下拉框默认“自动：当前对话”，按这个顺序决定显示哪个会话：① 宿主在工具调用里带的会话 ID（`_meta.threadId`）；② 你最近一次发消息的会话（插件 hook 记录在本地仪表盘里）；③ 最新的会话。面板标题下方会写明用的是哪一种；也可以在下拉框里手动选。
- **需要什么**：Codex 桌面版 + 本插件的本地 MCP 服务（插件装好后自动启动）。只读本机 rollout 数据，不上传任何东西。

**诚实的限制（请先读这段）**：

- 这是**原型**，**没有在真实 Codex 桌面版里测试过**——本机没有可装桌面版的环境，只在本地用 `npm test` 验证了入口元数据、UI 资源和工具返回（见 `test/desktop-panel.test.js`）。真实桌面版里入口是否出现、面板是否渲染、刷新是否正常，都需要你在自己的桌面版上手动验证。
- 按 MCP Extensions 规范，**入口打开的应用一律全屏显示**（`ChatGPT uses fullscreen for all entrypoints`），所以它**不是**一个可以置顶、可以拖来拖去的悬浮窗；它是在 Codex 应用内部打开的一页。想要“一直浮在所有窗口上面”时，仍用悬浮小窗。
- 不用装任何新依赖：没引入 `@openai/mcp-extensions` SDK——那个 SDK 是给用 `@modelcontextprotocol/sdk` 写的服务准备的包装，本插件的 MCP 服务是手写 stdio JSON-RPC，直接按 MCP Apps 协议实现就够了。

**手动测试步骤（在你的桌面版上）**：

1. 安装或更新插件到最新版，重启 Codex 桌面版，确认插件已加载。
2. 在 Codex 桌面版里开一个会话，先发一条消息产生 token 用量。
3. 找侧边栏的 Token Meter 入口打开面板；再在会话里找面板入口打开一次。确认两种入口都能打开同一张面板。
4. 面板应显示：总 token、费用估算、输入 / 缓存 / 输出 / 推理四格、主 agent + 子 agent 列表（每个带模型和费用）。
5. 再发一条消息，5 秒内面板数字应变化；点「刷新」应立即更新；在面板下拉框里切到另一个会话应显示那个会话的数据。
6. 如果某个入口没出现或面板空白，请把桌面版版本号和当时的表现告诉我（也可能只是该版本的桌面版还没支持 thread/global 入口）。

### 在 ChatGPT 桌面版里使用（0.4.0）

ChatGPT 桌面版和 Codex 共用同一套插件格式，同一个插件不用改就能装。插件清单里声明了 `requires_local_executor`，因为它要在你电脑上运行本地 MCP 服务、读取本机 Codex 会话文件。

1. 把仓库加成插件来源（二选一）：
   - 命令行：`codex plugin marketplace add /path/to/codex-token-meter`（或 Git 地址）；
   - 或者把仓库放在项目里，ChatGPT 桌面版会读取 `.agents/plugins/marketplace.json`。
2. 重启 ChatGPT 桌面版，打开 Plugins Directory，选择 “Codex Token Meter” 来源，安装插件。
3. 在**本地运行的对话**（Work 模式，或桌面版里的 Codex）里打开 Token Meter 面板：会话旁边的面板入口（`thread`），或侧边栏入口（`global`）。
4. 面板显示当前对话的总 token、输入 / 缓存 / 输出 / 推理 token、每个 agent 的模型和费用估算，以及子 agent 树，每 5 秒刷新一次。

限制：

- 只能用在本地运行的对话里。本地 MCP 插件只能在 ChatGPT 桌面版安装；普通云端聊天不会在本机写会话文件，文档里也没有给插件读取其 token 用量的接口，所以看不到普通聊天的 token。
- ChatGPT 只支持 `inline` / `fullscreen` 显示模式，不支持画中画。想让面板一直浮在窗口上方，用「悬浮小窗」。
- 如果 ChatGPT 打开面板时没有带会话 ID，面板会显示你最近发消息的会话（需要插件 hook 已信任并运行），否则显示最新会话。
- 插件故意没有改用根目录的 `plugin.json`（Agent Plugins 格式）：实测 Codex 0.171 对这种格式的插件不加载 hook，会丢掉自动启动仪表盘和会话跟随。`.codex-plugin/plugin.json` 仍是官方支持的兼容格式。
- 尚未在真实的 ChatGPT 桌面版里验证（需要 macOS / Windows 和登录账号）；协议层用 `npm test` 和真实 Codex 0.171 验证过。

### Codex CLI 状态栏

在 `~/.codex/config.toml` 中开启实验功能并选择本插件作为状态栏：

```toml
features.tui_extensions_statusline = true

[tui]
status_line_provider = { server = "token-meter", tool = "token_usage" }
```

重启 Codex 后底部会显示：当前线程的 total、输入（缓存）、输出（推理）、费用估算、最近一次请求增量、模型，以及子代理数量、子代理合计和会话合计，每秒刷新，切换线程时自动跟随。也可以在 Codex 里用 `/statusline` 选择。

## 开发

```bash
npm test                 # node:test，含真实 Codex rollout 作为 fixture
npm run mock             # 本地 mock Responses API（:18080），用于无 key 生成父子 agent 会话
```

仪表盘是单个文件 `plugins/codex-token-meter/web/index.html`（CSS / HTML / JS 内联，无构建步骤），悬浮小窗是 `web/mini.html`；两者都通过 `/api/events` 接收 SSE 快照。桌面版以 `desktop/shell.html` 为导航，在一个主窗口内按需创建并切换 `WebContentsView`。各页面的 Electron IPC 分别校验来源、主框架和地址，浏览器没有任务记录读写或模型启动接口。

mock 用法：在 `$CODEX_HOME/config.toml` 中配置 `model_provider = "mock"`，`base_url = "http://127.0.0.1:18080/v1"`，然后 `codex exec "SPAWN_TEST"` 会生成一个主 agent 和两个子 agent（explorer / worker），子 agent 会多轮请求，便于观察实时变化。`MOCK_CHILD_DELAY_MS`、`MOCK_CHILD_STEPS` 可调节节奏。

## 限制

- **独立桌面软件**：Antigravity 需要 SQLite（桌面应用自带；命令行需要 Node >= 22.13 或已安装可选依赖 `sql.js`）。Devin 本地会话的文件格式没有公开文档，读取是尽力而为，没有在真实登录的 Devin CLI 上验证过；Devin 云端只有 ACU，没有 token。omp 从本地 JSONL 会话文件读取。macOS / Windows 安装包由 CI 构建，未在真机上测试过。Claude / Gemini 定价按官方 API 价，订阅制不按此计费。

- 费用是按各厂商 API 定价的估算，不是账单；以各厂商官网为准，内置定价表见「费用估算」。
- Codex 用量统计只读取本机 rollout 文件；网页服务默认只监听 127.0.0.1。打开工作台时会调用选中工具的模型查询命令，CLI 自身可能联网刷新目录。
- 桌面版内嵌面板是原型，**未在真实 Codex 桌面版 / ChatGPT 桌面版里验证过**（见「桌面版内嵌面板」的手动测试步骤）；入口打开的应用按规范是全屏页，不是置顶悬浮窗。
