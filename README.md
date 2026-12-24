# agy-plus

**Antigravity 桌面端原生体验增强工具** —— 直接嵌入客户端「设置」面板，提供**界面汉化**、**中文对话标题**、**单轮费用估算**、**提示词精简**与**精选隐藏功能开关**。

[English](README.en.md) · [更新日志](CHANGELOG.md)

![Antigravity 设置里的 AGY Plus 页](assets/settings-zh.png)

- **不修改客户端安装包**：通过语言服务器原生支持的环境变量加载增强界面与转发配置，不破坏应用签名，客户端更新后无需重新打补丁。
- **免安装根证书**：不做系统级 HTTPS 中间人劫持（MITM），仅接管客户端显式允许覆盖的本地端点变量。
- **纯本地运行、零第三方依赖**：仅绑定 `127.0.0.1`。对外只发两种请求：可选的「估算费用」定期拉取 `models.dev` 公开价格表；「自动检查更新」每天从 GitHub 读取一次最新版本号（可在设置页关闭）。两者都不携带你的数据。
- **不影响命令行 `agy`**：通过 `User-Agent` 区分请求来源，仅增强桌面端请求，命令行 `agy` 流量原样透传。

支持 macOS 与 Windows（Windows 10 1809+，64 位），已在 Antigravity 2.43.1 上实测。

> [!NOTE]
> 实验性功能尚未由官方正式发布，可能存在不稳定或随客户端更新失效的情况。改写服务端下发配置可能不符合 Google 服务条款，请自行评估风险使用。本项目与 Google 无关。

---

## 功能一览

### 1. 核心体验增强

补齐客户端对外发布版缺失的日常体验组件：

![回复下方 $ 按钮弹出的单轮估算费用](assets/features-zh.png)

| 功能 | 说明 |
| --- | --- |
| **官方多语言界面** | 打开 Antigravity 2.42 起自带、但默认关闭的界面翻译（含简体中文），跟随系统语言，也可在「外观 → 语言」中选择；与「界面汉化」同时开启，可补上官方还没翻译的词。 |
| **边做边说** | 在系统提示词里加一条规则：代理动手前先说要做什么，途中有发现、换方向、受阻或完成一个阶段时再说一两句，不再从头沉默到最后。 |
| **指定代理的回复语言** | 在设置的 `General` 页增加 `Response Language`，选定后代理始终用该语言回复，代码、标识符和命令不变。 |
| **界面汉化** | 将按钮、菜单、右键菜单、系统通知与设置页翻译为简体中文；不翻译对话正文、代码块、终端输出、文件名与模型名。 |
| **中文对话标题** | 在转发起标题请求时将语言要求替换为简体中文，新对话自动生成中文标题（无需重启）。 |
| **估算费用** | 按 `models.dev` 公开列表价补全单轮回复与子代理的估算费用（默认显示 `$0.0000`），仅供参考，非实际账单。 |

### 2. 提示词精简与内置技能

按需裁剪冗余的系统提示词与内置技能，减少上下文占用：

| 功能 | 说明 |
| --- | --- |
| **精简默认准则模板** | 从系统提示词准则段移除「不得绕过权限和沙盒」「不得破解验证码」等冗余规则。 |
| **不让代理推荐插件** | 移除系统提示词中的插件推荐列表与插件搜索工具，代理不再主动推荐插件。 |
| **不让代理推荐斜杠命令** | 移除系统提示词中要求推荐斜杠命令的段落，斜杠命令本身照常可用。 |
| **内置技能开关** | 在设置页底部按需关闭 `~/.gemini/antigravity/builtin/skills` 下的内置技能（如 `antigravity_guide`），关闭总开关或卸载时自动从备份恢复。 |

### 3. 精选隐藏开关

设置页按类别整理了经过核对的隐藏实验开关：

| 类别 | 功能 | 说明 |
| --- | --- | --- |
| **界面** | 开发者设置页 | 在设置中显示 `Developer` 页，可在客户端内覆盖部分前端开关 |
| | 侧边栏收件箱模式 | 在「自定义侧边栏」菜单中加入收件箱模式（Inbox Mode），对话分成收件箱与已解决，闲置对话可按设定时间自动归档 |
| | 后台任务一览 | 在设置中显示 `Running` 页，集中查看运行中的后台任务与终端 |
| | 统一搜索 | 左上角的搜索按钮打开统一搜索面板，一个框里搜对话、文件、项目、命令和设置 |
| | Markdown 工件宽度 | 在 `Chat Layout` 设置中支持将 Markdown 工件调宽或铺满窗口 |
| | 用其他应用打开文件 | 查看文件时支持调用系统中的其他应用打开当前文件 |
| | 输入框里的连接器 | 在首页输入框的 `Add context` 菜单中显示连接器入口 |
| | 从 Chrome 导入登录状态 | 在设置 `Browser` 页的 `Cookies by Site` 和内置浏览器地址栏中，把 Chrome 里某个网站的 Cookie 导入内置浏览器，免去重新登录 |
| | 新版听写 | 支持为语音听写限定识别语言 |
| **对话** | 对话分组 | 创建自定义分组归类管理对话 |
| | 保留未发送的草稿 | 输入框中未发送的草稿在重启后保留 |
| | 视频直接附进消息 | 拖进输入框的 mp4、webm、mov 视频（20 MB 以内）连同声音直接发给 Gemini；客户端原本会把视频当成未知文件略去，只给代理一个路径 |
| | 调整排队消息的顺序 | 代理工作时排队的消息有两条以上时，可拖动或按 `Alt+↑/↓` 调整发送顺序 |
| | 单个对话的遥测开关 | 允许为单条对话单独关闭遥测上报 |
| **代理** | 跨对话记忆 | 代理主动记下你的偏好与项目知识（`~/.gemini/antigravity/memory` 下的 Markdown 文件），并在新对话开头带入；可在设置的 `General` 页开关和管理 |
| | 从其他编程代理迁移 | 首页提示并在设置中增加 `Import` 页，可把 Claude Code、OpenAI Codex、Cursor 的规则、技能、MCP 服务器和最近 30 天的本地对话导入 Antigravity |
| | Teamwork 子代理不强制用 Flash | 让 `/teamwork` 子代理跟随主对话模型，不再强制降级为 Flash |
| | 项目的 GitHub 权限 | 在项目设置中配置 GitHub 令牌并限制代理允许执行的 GitHub 操作 |
| | 鼓励代理用交互小部件 | 提示代理在适合可视化展示时直接在对话内生成交互式 HTML 小部件 |
| | 主对话直接画图 | 主对话自己调用 `generate_image` 画图和改图，能看到画好的图，不再交给图片子代理；图片会进入主对话的上下文，画得多时占用更多 |
| **用量与市场** | 回复用量 | 在每条回复下方增加 `$` 按钮，查看本轮输入、缓存命中与输出 Token 数 |
| | 插件使用人数 | 在插件市场卡片上显示使用人数 |
| | 插件页的「添加」菜单 | 插件页右上角增加「添加」菜单，可直接上传技能、添加 MCP 服务器或创建插件 |
| | 添加第三方插件市场 | 在插件页按地址添加其他插件市场并切换浏览（第三方市场未经 Google 审核） |
| **电脑操作** | 电脑操作 (Computer Use) | 允许代理派子代理操作桌面应用（仅 macOS） |

> 精选列表之外的实验开关与自定义模型模板规则，也可直接写入数据目录下的 `config.json`（`flags` 与 `templates` 字段）。

---

## 安装与卸载

### macOS（推荐）

打开「终端（Terminal）」执行：

```bash
# 安装或更新
curl -fsSL https://raw.githubusercontent.com/prefusify/agy-plus/main/install.sh | bash

# 查看状态
curl -fsSL https://raw.githubusercontent.com/prefusify/agy-plus/main/install.sh | bash -s -- status

# 卸载（保留配置文件；追加 --purge 同时删除配置与日志）
curl -fsSL https://raw.githubusercontent.com/prefusify/agy-plus/main/install.sh | bash -s -- uninstall
```

### Windows（推荐）

打开普通 **PowerShell** 窗口（无需管理员权限）执行：

```powershell
# 安装或更新
irm https://raw.githubusercontent.com/prefusify/agy-plus/main/install.ps1 | iex

# 查看状态
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/prefusify/agy-plus/main/install.ps1))) status

# 卸载（保留配置文件；追加 --purge 同时删除配置与日志）
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/prefusify/agy-plus/main/install.ps1))) uninstall
```

### 安装说明

- **重启生效**：安装完成后，**完全退出并重新打开 Antigravity**（Windows 请从开始菜单或任务栏启动，不要从安装前已打开的终端启动），即可在「设置 → AGY Plus」中勾选功能。
- **自带运行时**：本机没有 Node.js 18+ 时，安装脚本会自动下载官方独立 Node.js 运行时（校验 SHA-256）至 `agy-plus` 数据目录，无需管理员或 `sudo` 权限，不污染系统环境（macOS 自动下载需 13.5+）。
- **更新**：有新版本时，「设置 → AGY Plus」页顶部会提示，`agy-plus status` 也会显示。点「立即更新」即可，agy-plus 会自己下载、换上新版并重启后台常驻进程（正在生成的回复会中断）；完成后按页面提示重启 Antigravity，新版界面才会生效。新版需要更新的 Node.js 或改了开机启动的设置时，页面会改为给出安装命令，重新执行上面的安装命令即可。0.3.0 及更早的版本没有这个提示和按钮，请自己重新执行一次安装命令。
- **代理用户**：本地转发直连网络，不读取系统代理设置；若需代理访问 Google，请开启代理软件的 **TUN 模式（增强模式）**。
- **Windows 自定义安装路径**：默认查找 `%LOCALAPPDATA%\Programs\Antigravity`；若客户端装在其他目录，请在 `config.json` 中设置 `appPath`。

### 从源码安装与 CLI

需要 Node.js 18+：

```bash
git clone https://github.com/prefusify/agy-plus.git
cd agy-plus
node bin/agy-plus.mjs install
```

从源码安装的，更新时先 `git pull`，再执行一次 `node bin/agy-plus.mjs install`。

在仓库内执行 `npm link` 后，可在任意位置使用 `agy-plus` 命令：

| 命令 | 作用 |
| --- | --- |
| `agy-plus status` | 查看后台进程、有没有新版本、环境变量、客户端连接与当前生效的改动 |
| `agy-plus skills [list \| off \| on]` | 查看或开关内置技能目录（默认操作 `antigravity_guide`） |
| `agy-plus uninstall [--restart-client] [--purge]` | 卸载并自动恢复已备份的内置技能；可选顺带重启客户端或清除配置与日志 |
| `agy-plus daemon` | 在前台运行守护进程（用于调试） |

---

## 使用方法

1. 打开 Antigravity「设置」，点击左侧导航里的 **AGY Plus**（2.42 起在「System」分区末尾；右上角可切换页面语言）。
2. 勾选需要开启的功能（带风险提示的项会在开启时弹出确认框）。
3. 点击页面顶部的 **「重启 Antigravity」**。除「中文对话标题」立即生效外，其余改动均需重启客户端后生效。
4. 顶部的 **「启用 agy-plus」** 是总开关：关闭并重启后客户端直连 Google、不再改写任何响应，但设置页仍保留，随时可重新开启。

> [!TIP]
> Antigravity 2.40.0 起自带上下文用量指示器，不再需要 agy-plus：在 `Settings → Appearance → Advanced Settings → Chat Layout` 中打开 **「Context and quota indicator」** 即可（客户端默认关闭）。

---

## 工作原理与安全性

```text
Antigravity ──HTTP───▶ agy-plus (127.0.0.1:47931) ──HTTPS──▶ Google
            ──HTTP───▶ agy-plus (127.0.0.1:47933 前端静态资源与设置接口)
            ──HTTPS──▶ Google（听写、语音模式等，不经过 agy-plus）
```

- **请求转发（47931）**：守护进程通过登录会话环境变量 `CLOUD_CODE_URL`（macOS 使用 `launchctl setenv`，Windows 写入用户环境变量并通知资源管理器）接管相关端点，仅在转发中按配置改写实验开关、模型模板或起标题语言指令；其余所有请求（含对话流）均流式原样透传。
- **前端注入（47933）**：通过 `AGY_DEV_UI_URL` 直接从本机语言服务器二进制读取原始界面资源，仅在内存中向 `main.js` 加入设置页、费用估算与汉化脚本（开启「保留未发送的草稿」时还会改掉一处启动判断，开启「视频直接附进消息」时改掉一处附件类型），不改动安装目录。客户端更新导致某处匹配失败时，仅跳过该单项并在设置页提示，不影响其余功能。
- **本地隔离与隐私**：所有端口仅监听 `127.0.0.1`，上游固定使用 HTTPS 并校验证书，日志不记录请求头或正文内容。设置接口校验发起连接进程的本机用户/会话归属，并严格检查 `Host`、`Sec-Fetch-Site: same-origin` 且拒绝带 `Origin` 的跨站请求，防止本机其他用户或浏览器网页越权读写。

---

## 常见问题（FAQ）

<details>
<summary><b>1. 设置里找不到「AGY Plus」页面？</b></summary>

1. 先**完全退出并重新打开一次 Antigravity**（开机自动恢复的窗口可能早于守护进程启动）。
2. 仍未显示时运行 `agy-plus status` 查看原因：
   - `pending`：还需重启一次客户端。
   - `warning: page-not-changed`：客户端更新导致前端脚本结构变化，设置页暂时无法注入。此时可直接编辑数据目录下的 `config.json`（保存后热加载，重启客户端生效），常用字段包括 `enabled`、`flags`、`features`、`templates`、`disabledSkills`、`pageLanguage`。
</details>

<details>
<summary><b>2. 窗口重新加载后白屏，提示 <code>The dev UI server at … is not reachable</code>？</b></summary>

这是因为后台守护进程被手动停止，而环境变量 `AGY_DEV_UI_URL` 仍指向本地 47933 端口。重新启动守护进程或运行卸载命令即可恢复。

如需临时绕过，清除环境变量后重启 Antigravity：

```bash
# macOS
launchctl unsetenv CLOUD_CODE_URL AICODE_ENDPOINT_URL AGY_DEV_UI_URL
```

```powershell
# Windows (PowerShell)
'CLOUD_CODE_URL','AICODE_ENDPOINT_URL','AGY_DEV_UI_URL' | ForEach-Object { [Environment]::SetEnvironmentVariable($_, $null, 'User') }
```
</details>

<details>
<summary><b>3. 停止或卸载后，终端里运行命令行 <code>agy</code> 报错 <code>plan model not specified</code>？</b></summary>

`agy-plus` 运行期间打开的终端窗口会继承会话环境变量。停止或卸载后，**完全退出并重开终端**，或在当前终端手动清除即可：

```bash
# macOS
unset CLOUD_CODE_URL AICODE_ENDPOINT_URL AGY_DEV_UI_URL
```

```powershell
# Windows (PowerShell)
Remove-Item Env:CLOUD_CODE_URL, Env:AICODE_ENDPOINT_URL, Env:AGY_DEV_UI_URL
```
</details>

---

## 数据目录与开发

运行时文件统一存放在数据目录：macOS 为 `~/Library/Application Support/agy-plus/`，Windows 为 `%LOCALAPPDATA%\agy-plus\`。

| 路径 | 说明 |
| --- | --- |
| `config.json` | 开关、增强功能、模板规则、端口与上游配置（支持手动编辑并热加载） |
| `state.json` | 最近观测到的服务端开关快照与模型名称 |
| `prices.json` | 从 `models.dev` 缓存的公开价格表 |
| `update.json` | 最近一次检查更新的结果：GitHub 上的最新版本号与检查时间 |
| `skills-backup/` | 已关闭的内置技能备份 |
| `daemon.log` | 守护进程运行日志 |
| `app/` 与 `runtime/` | 安装复制的程序代码与独立 Node.js 运行时 |

登录自启项：macOS 为 `~/Library/LaunchAgents/dev.agy-plus.daemon.plist`，Windows 为「任务计划程序」中的任务 `agy-plus`。

### 运行测试

```bash
npm test
```

测试套件在内存与临时目录中隔离运行，不修改系统登录项、环境变量或真实配置目录，也不访问网络，支持 macOS 与 Windows。

### 发布新版本

把 `package.json` 里的 `version` 改大，再推送到 `main` 分支。已安装的 agy-plus 每天读一次这个版本号，一天之内就会在设置页提示更新。只改文档等不需要通知用户的改动，不用改版本号。

设置页的「立即更新」只换程序文件，不重新注册登录项，也不下载 Node.js。所以改了登录项（`src/launchd.mjs` 的 plist、`src/taskscheduler.mjs` 的计划任务）或安装脚本、需要用户重新安装时，要把 `package.json` 里的 `agyPlus.loginItem` 加一；提高 `engines.node` 也会让按钮改为给出安装命令。要在本机试整个更新流程，可以给常驻进程设环境变量 `AGY_PLUS_UPDATE_FROM`，指向一个提供 `package.json` 和 `main.tar.gz` 的地址。

## 许可证与致谢

本项目基于 [MIT](LICENSE) 许可证完整开源，无未开源部分。

- 界面汉化词条表部分整理自 [antigravity-chinese](https://github.com/yiheng8023/antigravity-chinese)（MIT，许可声明见 [`src/l10n/LICENSE-antigravity-chinese.txt`](src/l10n/LICENSE-antigravity-chinese.txt)）。
- 将功能开关直接嵌入客户端原生设置面板的交互思路启发自 [obsidian-prism](https://github.com/RMvdesi/obsidian-prism)（未使用其代码）。
- 感谢 [LINUX DO](https://linux.do/) 社区的技术交流与开源推广支持。
