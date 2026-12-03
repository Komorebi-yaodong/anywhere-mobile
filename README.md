# Anywhere Mobile

> Anywhere Desktop 的移动端伴侣。把你已配对的 Anywhere 工作空间带到 Android 或 iPhone / iPad：查看和继续会话、使用智能体（Agent）、管理常用配置，并在需要时明确接管或交还 Desktop 会话。

<p align="center">
  <a href="https://github.com/Komorebi-yaodong/anywhere-mobile">
    <img src="https://img.shields.io/badge/GitHub-anywhere--mobile-black?style=flat-square&logo=github" alt="Anywhere Mobile repository">
  </a>
  <a href="https://github.com/Komorebi-yaodong/anywheredesktop">
    <img src="https://img.shields.io/badge/Desktop-Anywhere%20Desktop-2F7D63?style=flat-square" alt="Anywhere Desktop repository">
  </a>
  <a href="https://github.com/Komorebi-yaodong/anywhere_doc">
    <img src="https://img.shields.io/badge/Docs-anywhere__doc-blue?style=flat-square&logo=readme" alt="Anywhere documentation">
  </a>
</p>

## 概览

Anywhere Mobile 不是独立的云端聊天服务。它与用户主动开启并明确配对的 Anywhere Desktop 协作：Desktop 保持本地会话、工具与数据的权威控制，Mobile 通过经过验证的加密连接进行查看、操作和继续工作。

适合以下场景：

- 在外出时查看 Desktop 已保存或已打开的会话；
- 继续已授权接管的对话，或把控制权交还给 Desktop；
- 使用智能体（Agent）、新建聊天、管理项目与常用业务配置；
- 在手机上发送文本、图片、文件或语音附件，并追踪生成、工具交互和任务状态。

## 核心体验

### 会话与工作区

- 项目分组、会话搜索、历史分页与已打开会话入口；
- 点击“已打开会话”中的会话标题可直接在 Mobile 查看对应聊天；**查看不会自动接管**。已看过的会话先显示手机私有缓存中的近期正文，联网后自动补齐最新消息与媒体；
- 短暂重连不占用聊天布局。连接恢复期间可以写消息，并把纯文本加入当前 App 的待发队列；回到该会话、Desktop 重新确认这台手机有写权限后按顺序发送。附件、录音仍需在线；
- 右侧消息导航只在手动滚动时短暂显示。聊天标题左侧用电脑／手机图标显示控制端，点击确认后交接；
- 接管和交还是明确的独立操作：支持在生成／工具执行中交接，当前请求及已受理的待发消息继续运行，不重启、不重复执行工具；接管后 Desktop 只读，交还后 Mobile 只读，由新控制端继续操作；
- 支持流式回复、思考内容、工具调用卡、交互式选择、任务面板、会话配置、重答、编辑和删除；编辑右侧 Fork 可复制截至该消息的上下文，并在完成后进入新会话（需要新版 Desktop）；
- Desktop Renderer 仍是唯一 SQLite 写入者，Mobile 不直接读写 Desktop 数据库或本地文件系统。

### 数据统计

- 工作区首页依次提供“数据统计／新的聊天／已打开的会话”三个标签，支持点击和左右滑动；默认仍按已有会话状态进入聊天入口。
- 查看已配对 Desktop 的全部模型调用统计：请求数、成功率、输入／输出／缓存 Token、趋势图、年度活跃热力图和分桶明细。
- 支持最近24小时、今天、昨天、最近7天、最近30天及服务商、智能体、模型筛选；日期与 Desktop 时区保持一致。
- 需要支持统计读取的新 Desktop；仅在统计页可见、手机前台且连接在线时刷新，不接管会话，不下载原始调用日志。


### 智能体（Agent）与配置

- 智能体（Agent）路由、搜索、标签、启停和受限编辑；
- 服务商、MCP、Skill、定时任务、通用设置与关于页的移动端界面；定时任务可互斥选择智能体或 Desktop 已保存的本地会话，会话目标需开启 Desktop 本地存储；
- Provider、MCP、Skill 等配置采用受限 DTO 和字段级更新：Mobile 不会收到本地路径、进程命令、Remote 根密钥或 TLS 私钥；
- 破坏性操作保留本地确认与版本冲突保护。
- 已获取的工作区、项目/会话列表元信息、配置目录与详情持久保存在手机本地，按配对 Desktop 隔离。进入连接先显示本地数据，后台建立连接并按分项版本/hash与时间标记核对，仅重新读取变化的数据；解除配对时清除对应配置缓存。聊天正文仍读取最新分页，附件沿用原有缓存及清理机制。
- Agent、服务商、MCP、Skill 和任务开关立即反馈，按项保存；保存回执直接更新本地对象与版本，失败回滚提示，不再等待全工作区重读。后台刷新不会覆盖编辑草稿，头像不阻塞首屏；离线缓存不代表已取得会话控制权。
- 新版 Desktop 的流式事件携带稳定 UI 消息 ID 与文本偏移，手机直接更新已知气泡，缺失消息与结束状态再用分页快照核对；发送后先显示待确认预览，不自动重发超时请求。
- Provider 目录在手机默认折叠，展开/折叠立即生效并仅保存在手机本地，不同步电脑的布局偏好；服务商密钥和请求头值不进入设置缓存。
- 定时任务的“模型能力（可选）”只在选择默认智能体时出现，未选择沿用通用档；自定义智能体和已有会话使用自己的模型配置。
- 每日可添加多个时间，每月可添加多个独立“日期＋时间”项；旧任务无需重建，旧版 Desktop 保留原单时间编辑入口。任务仍由 Desktop 按其本地时区执行，当月不存在的日期跳过。
- 配对的 Desktop 支持时，任务编辑页可关闭「在 Desktop 显示新会话窗口」，让新开的窗口在电脑托盘中后台运行；已打开的会话保持原来的显示状态。智能体任务可开启自动保存，再选择保存项目或不分组；会话任务自动写回原会话，不另设保存开关或项目。

### 附件与媒体

- 可选择并加密上传图片、文档和语音附件；
- 附件分片具备大小、顺序和 SHA-256 校验；
- 已渲染媒体通过会话绑定的受限引用访问，避免将 Desktop 本地路径暴露给 Mobile。

## 安全设计

- 配对由 Desktop 主动发起：扫描二维码后仍需人工核对六位验证码；
- 每个连接使用临时密钥协商，业务请求、响应、事件和附件内容均受应用层端到端加密保护；
- 局域网连接固定 Desktop TLS 叶证书，同时保留主机名验证；Tunnel 连接使用系统 TLS 信任链；
- 不使用 Trust-All、明文 Bearer token 或 JavaScript 网络降级；
- Mobile 的设备身份与每台 Desktop 的配对秘密仅保存在系统 Keychain / Keystore，不写入普通 AsyncStorage；
- 已配对设备代表完全信任。请只配对自己控制的设备；测试结束后可在 Desktop 中撤销设备。

> 不要分享二维码、验证码、配对页面、会话内容、附件、API Key、设备秘密或私钥。

## 快速开始

1. 在 Anywhere Desktop 中启用移动端连接功能，并确认 Desktop 正在运行。
2. 在 Android 或 iOS 上安装 Anywhere Mobile。
3. 在 Mobile 中扫描 Desktop 显示的二维码，或粘贴二维码内容。
4. 在两端核对六位验证码后确认配对。
5. 从首页进入智能体（Agent）路由。

如果 Mobile 显示连接错误，请先确认 Desktop 仍在运行、网络可达且未撤销该设备。不要通过关闭证书验证或重新使用旧二维码来绕过安全检查。

## 平台支持与构建

### 开发环境

- Node.js `>= 22.11`
- 包管理器：`pnpm`
- Android：Android SDK、JDK 17、NDK / CMake（依赖 React Native 配置）
- iOS：macOS、Xcode、Ruby / CocoaPods

安装依赖并运行质量检查：

```bash
pnpm install --frozen-lockfile
pnpm exec tsc --noEmit
pnpm lint
pnpm test --runInBand
```

### Android

连接 Android 设备后可运行开发构建：

```bash
pnpm android
```

仅供本地开发隔离使用的 QA APK（不能覆盖正式版）：

```powershell
Set-Location android
.\gradlew.bat :app:assembleQa --no-daemon -PreactNativeArchitectures=arm64-v8a
```

`qa` 变体使用独立包名 `com.anywheremobile.qa` 和调试签名，不通过 GitHub Actions 分发。日常手机安装和升级请使用下方正式签名的 `com.anywheremobile` APK。

### GitHub 自动打包与发布（Android）

各独立作业（包括 publish）均先安装 pnpm，再配置 Node 的 pnpm 缓存；不能依赖上一作业的工具环境。

工作流：**Actions → Build Android Packages**，当前只构建 `arm64-v8a`，不构建或发布 iOS。

- **推送到 `main`**：只运行类型检查、lint、测试，不上传安装包、不使用正式签名 Secrets，也不创建 Release。
- **手动 Run workflow，选择 `main`（默认不勾选发布）**：用现有正式签名构建并核验 `com.anywheremobile`，从本次运行的 **Artifacts** 下载 APK 与 SHA-256 文件；不打标签、不创建 Release，同版本可重复构建以验收。
- **手动运行并勾选 `publish_release`**：用同一包名和正式签名构建，额外检查版本与标签，通过后创建 `v版本号` Release，上传 APK、SHA-256 和自动生成的说明。不需要事先创建标签。

首次运行前，在 **Settings → Secrets and variables → Actions → Repository secrets** 配置：

| Secret | 内容 |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | 自己生成并备份的密钥库文件的 Base64 |
| `ANDROID_KEYSTORE_PASSWORD` | 密钥库密码 |
| `ANDROID_KEY_ALIAS` | 密钥别名 |
| `ANDROID_KEY_PASSWORD` | 该别名的私钥密码；PKCS12 通常与密钥库密码一致 |

正式密钥不得使用默认 `androiddebugkey`。缺少或错误的 Secrets 会阻止正式发布，不会退回调试签名。密钥只恢复到 runner 临时目录，任务结束清理；不要将它、密码或 Base64 写进源码、日志、Issue 或聊天。下载自 Artifacts 或 Releases 的 APK 都应沿用现有正式签名，不要重新生成签名密钥；Android 还要求 `versionCode` 不低于已安装版本，才能直接覆盖安装并保留配对与设置。

版本以 `package.json` 为唯一来源：首个正式版 `version: 1.1.0`、`androidVersionCode: 35`。后续发布同时递增版本号和整数 `androidVersionCode`，例如 `1.1.1 / 36`；Android Gradle 自动读取这两个值。已存在的 Release 不会被覆盖，同名标签指向其他提交时也会失败。若上传中断留下草稿，确认内容后在 GitHub 手动处理草稿再重跑，工作流不会自动删除旧版本。

仓库或组织必须允许 Actions 创建 Release；发布任务使用当前仓库的 `GITHUB_TOKEN`，不需要另配个人访问令牌。旧 QA 与正式版互不覆盖，QA 中已有的配对不会自动迁入。可并排安装正式版，在正式版配对一次并确认可用后，再决定是否移除旧 QA；以后直接覆盖同签名的正式包。

### iOS

iOS 原生构建必须在 macOS 上完成：

```bash
cd ios
bundle install
bundle exec pod install
cd ..
pnpm ios
```

将应用安装到自己的设备可使用 Xcode 的开发签名。若要通过 TestFlight 或 App Store 向测试成员分发，需要 Apple Developer Program、有效签名与相应审核流程。

## 测试

项目使用 Jest 覆盖加密会话、连接恢复、配对、会话状态、管理界面和 Android 品牌资源等关键边界：

```bash
pnpm test --runInBand
```

在进行真实设备测试前，请使用专用测试会话、测试服务商与无敏感内容附件。不要将真实聊天、凭据或个人文件用于自动化测试。

## 当前限制

- Mobile 依赖已开启并运行的 Anywhere Desktop，不能作为独立 AI 后端使用；
- iOS 原生构建与面向测试组的签名分发需要 macOS / Xcode；
- 单个加密响应帧受大小上限保护。若提示 Desktop 返回数据过大，连接会保持，但该请求的数据暂未完整加载；分页与受限分块传输正在完善；
- 请在公开发布前确认项目许可证、隐私政策和适用的分发条款。

## 项目结构

```text
Anywhere_mobile/
├── android/                 # Android 原生工程与安全传输模块
├── ios/                     # iOS 原生工程与安全传输模块
├── src/
│   ├── components/          # 页面、会话与设置界面
│   ├── domain/              # 配对与数据模型
│   ├── hooks/               # 连接、会话和附件状态机
│   ├── native/              # Native bridge 类型边界
│   ├── remote/              # 加密、配对、RPC 与协议
│   └── services/            # Keychain / Keystore 与本地缓存
├── __tests__/               # 合成回归测试
├── App.tsx                  # 应用入口
└── package.json
```

## 贡献

欢迎提交 Issue 和 Pull Request。请在提交前：

1. 不要提交密钥、二维码、验证码、设备秘密、真实会话、附件或本地配置；
2. 使用 `pnpm`，不要混用 npm / yarn；
3. 运行 TypeScript、lint 和 Jest；
4. 对安全边界、传输协议或配对逻辑的修改，请同时补充回归测试与说明。

## 相关项目

- [Anywhere Desktop](https://github.com/Komorebi-yaodong/anywheredesktop)
- [Anywhere 文档](https://github.com/Komorebi-yaodong/anywhere_doc)

---

**Anywhere Mobile** 让你的 Anywhere Desktop 工作空间在移动设备上保持可访问、可控且可追溯。
