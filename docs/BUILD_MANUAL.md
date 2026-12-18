# 打包构建手册（Web 版 / Android App）

> 涵盖两种构建路线：**① Web 版**（本地运行 / 服务器部署，零构建）和 **② Android App 打包**（Capacitor 套壳）
> 适用读者：想自行构建或二次开发的开发者

> ⚠️ **数据与密钥说明（先读）**
> - 题库数据（`tiku.db` / `practice.db` / `materials.db`）与数据采集工具**不在本仓库**（版权考虑）。构建 Android 包前需自备数据；没有数据也可以打"空壳包"，安装后用 App 内的「自定义题库导入」功能添加题目
> - AI 功能需在设置页自行配置 OpenAI 兼容网关（base_url + api_key）
> - Release 签名需**自备 keystore**，仓库不含任何签名文件与密码

---

## 目录

1. [前置依赖](#1-前置依赖)
2. [路线 A：Web 版（本地运行 / 服务器部署）](#2-路线-aweb-版本地运行--服务器部署)
3. [路线 B：Android App（Capacitor 套壳打包）](#3-路线-bandroid-appcapacitor-套壳打包)
   - [B1：题库离线化打包](#b1-阶段-1--题库离线化打包-build-app-assetsmjs)
   - [B2：Skill 打包（可选）](#b2-阶段-2--skill-打包可选build-skill-bundlemjs)
   - [B3：复制资产到 Android 项目](#b3-阶段-3--复制资产到-android-项目)
   - [B4：构建 APK](#b4-阶段-4--构建-apk)
   - [B5：首次构建（Capacitor 初始化）](#b5-首次构建capacitor-初始化)
4. [产物清单](#4-产物清单)
5. [版本号管理](#5-版本号管理)
6. [常见问题](#6-常见问题)

---

## 1. 前置依赖

### 全平台通用
| 依赖 | 版本要求 | 用途 |
|------|----------|------|
| Node.js | ≥ 22.13（否则 `node:sqlite` 不可用） | 后端 + 构建脚本 |
| npm | 随 Node 自带 | 依赖安装 |

### Android App 打包（路线 B 额外需要）
| 依赖 | 版本要求 | 用途 |
|------|----------|------|
| JDK | **17**（必须 17，11 不够，21 有兼容问题） | 编译 Android 代码 |
| Android SDK | API 34（build-tools 34） | 编译 Android 代码 |
| Gradle | 8.2.1（wrapper 自带，无需手动装） | 构建系统 |
| 签名 keystore | 自备（仅 Release 需要；Debug 包自动使用调试签名） | Release 签名 |

### 环境变量（Android SDK）
确保 `ANDROID_HOME` 或 `ANDROID_SDK_ROOT` 已设置，指向 SDK 路径（例如 `C:\Users\你的用户名\AppData\Local\Android\Sdk`）。

---

## 2. 路线 A：Web 版（本地运行 / 服务器部署）

这是最简单的运行方式，**不需要任何构建步骤**，源码即运行。

### 2.1 安装依赖

```bash
npm install
```

唯一的外部依赖是 `sharp`（图片处理），`playwright-core` 是 dev 依赖（测试用，非必需）。

### 2.2 启动服务

```bash
node server.mjs 3000
```

或者双击项目根目录的 `启动.bat`（Windows 专用，自动打开浏览器）。

访问 `http://localhost:3000` 即可。题库文件（`tiku.db` 等）需按上一节的说明自行准备；AI 功能在「AI 设置」页（`/?view=ai`）配置网关后可用。

### 2.3 服务器部署（公网）

详见 `deploy-guide.md`，概要是：

1. 买云服务器（Ubuntu 22.04，2C2G 起）
2. 上传 `server.mjs` + `public/` + `lib/` + `tiku.db` + `materials.db` + `ai-config.db`
3. 装 Node.js 22+，运行 `node server.mjs 3000`
4. 用 pm2 做进程守护，Caddy 做反向代理 + HTTPS
5. 防火墙只开放 22/80/443

---

## 3. 路线 B：Android App（Capacitor 套壳打包）

### 整体流程概览

```
                      ┌──────────────────┐
                      │   tiku.db        │
                      │   practice.db    │
                      │   materials.db   │  ← 自备数据
                      └──────┬───────────┘
                             │
                    ┌────────▼───────────┐
                    │  build-app-assets   │  ← 阶段 1
                    │  .mjs              │
                    └────────┬───────────┘
                             │
                    ┌────────▼───────────┐
                    │  app-assets/       │  tiku_app.db + images.db
                    │  (public/ 下)      │  + 压缩包 + report.json
                    └────────┬───────────┘
                             │
                    ┌────────▼───────────┐
                    │  build-skill-      │  ← 阶段 2（可选）
                    │  bundle.mjs        │
                    └────────┬───────────┘
                             │
                    ┌────────▼───────────┐
                    │  复制到 Android    │  ← 阶段 3
                    │  assets/ 目录      │
                    └────────┬───────────┘
                             │
                    ┌────────▼───────────┐
                    │  gradlew assemble  │  ← 阶段 4
                    │  Debug / Release   │
                    └────────┬───────────┘
                             │
                    ┌────────▼───────────┐
                    │  app-*.apk         │  ← 最终产物
                    └────────────────────┘
```

---

### B1：阶段 1 — 题库离线化打包（`build-app-assets.mjs`）

**用途**：把三个数据库（tiku.db / practice.db / materials.db）精简为 App 可用的离线包。

**输入**（只读，不会被修改；**需自备**）：
- `tiku.db` — 题库主库（papers / questions）
- `practice.db` — 辅助表（章节树、题组）
- `materials.db` — 申论材料分块

**输出**（写入 `app-assets/` 目录）：
- `tiku_app.db` — 精简列 + 辅助表合并后的只读 SQLite
- `tiku_app.db.gz` — gzip 压缩包（首启解压用）
- `images.db` — 公式图（img_key → blob）
- `images.db.gz`
- `report.json` — 体积/行数/验证结果

**运行命令**：

```bash
# 基础打包（下载所有公式图）
node build-app-assets.mjs

# 指定输出目录（默认 app-assets/）
node build-app-assets.mjs app-assets

# 跳过公式图下载（已有 images.db 时加快重跑；注意：输出目录必须是第一个参数）
node build-app-assets.mjs app-assets --skip-download

# 限制公式图下载数量（调试用）
node build-app-assets.mjs --max-downloads=50
```

**注意事项**：
- 公式图从题源 CDN 按需下载，并发 20，失败自动重试 2 轮；断点续传，失败记录到 `download-fail.log`
- 输出目录默认在项目根目录 `app-assets/`，但**Capacitor 项目实际读取的是 `public/app-assets/`**，所以打包后还要手动复制（见阶段 3）
- 打包后会自动验证关键查询（随机出题、单题查询、章节树、题组、材料），结果写入 `report.json`

**耗时参考**：
- 公式图全量下载（~1900 张）：约 2-5 分钟（视网络）
- 数据库构建 + 验证：约 10-30 秒

---

### B2：阶段 2 — Skill 打包（可选，`build-skill-bundle.mjs`）

**用途**：把 AI 智能体（skill）的 prompt 打包为 JSON 文件，供离线模式下的 App 自动注入（无需网络加载 skill 文件）。

**运行命令**：

```bash
# 打包全部已配置 skill
node build-skill-bundle.mjs

# 打包指定 skill
node build-skill-bundle.mjs gongkao-huasheng13
```

**输出**：`public/app-assets/skill-<name>.json`

---

### B3：阶段 3 — 复制资产到 Android 项目

Capacitor 在构建 APK 时，会把 `webDir`（即 `public/`）复制到 Android assets 中。但 `public/app-assets/` 下的文件（尤其是 `tiku_app.db`，体积可达数百 MB）很大，最好**手动直接放进 assets**，避免构建时重复拷贝。

**手动复制命令**：

```bash
# 确保目标目录存在
mkdir -p app/android/app/src/main/assets/public/app-assets

# 复制构建产物（注意：.gz 压缩包不需要，Android aapt2 会自动解压 .gz 文件并去掉扩展名）
cp public/app-assets/tiku_app.db     app/android/app/src/main/assets/public/app-assets/
cp public/app-assets/images.db       app/android/app/src/main/assets/public/app-assets/
cp public/app-assets/skill-*.json    app/android/app/src/main/assets/public/app-assets/ 2>/dev/null
```

**关键细节**（来自 `NativeDbBridge.java`）：
- 运行时从 `assets/public/app-assets/tiku_app.db` 路径读取
- 首次启动流式复制到应用私有目录（`context.getFilesDir()/db/`），此后跳过
- `images.db` 也走同样的路径
- 这样做的好处是题库不进入 WebView JS 堆，首启内存显著降低

**注意**：`build-app-assets.mjs` 默认输出到 `app-assets/`（项目根目录），但 `local-bootstrap.js` 里查找的是 `./app-assets/` 和 `../app-assets/` 两个路径。如果直接从 `public/app-assets/` 读取，确保文件在那里。

---

### B4：阶段 4 — 构建 APK

#### Debug 构建（推荐第三方构建者使用，无需 keystore）

```bash
cd app/android
./gradlew assembleDebug        # Windows 用 gradlew.bat assembleDebug
```

产物：`app/android/app/build/outputs/apk/debug/app-debug.apk`（自动使用调试签名，可直接安装到手机）

#### Release 构建（正式分发，需要自备签名）

```bash
cd app/android
./gradlew assembleRelease
```

产物：`app/android/app/build/outputs/apk/release/app-release.apk`

**签名说明**（`app/android/app/build.gradle` 中自动探测）：
- 构建时若 `app/android/kaogong-release.keystore` 存在，会自动读取同目录 `keystore-pass.txt`（纯文本存密码）作为签名密码
- **自备签名**：用 keytool 生成自己的 keystore 放到上述位置即可，例如：
  ```bash
  keytool -genkeypair -v -keystore app/android/kaogong-release.keystore -alias 你的别名 -keyalg RSA -keysize 2048 -validity 10000
  ```
  （别名需与 build.gradle 中一致，或自行修改 build.gradle）
- 未放置 keystore 时，Release 产物为**未签名包**，需自行签名后才能安装

**Windows 上的注意**：
- 用 `gradlew.bat` 而不是 `./gradlew`
- 可能需要以管理员身份运行（如果 Android SDK 路径有权限问题）
- 如果构建报 "Could not find com.android.tools.build:gradle:8.2.1"，检查网络或 Gradle 缓存

---

### B5：首次构建（Capacitor 初始化）

首次构建或缺少 `app/android/capacitor-cordova-android-plugins/cordova.variables.gradle` 时，先在 `app/` 目录安装 Capacitor 依赖并同步 Android 工程：

```bash
cd app
npm install
npx cap sync android
```

Windows PowerShell 下可用 `.cmd` 启动器，避免执行策略拦截 `npm.ps1`：

```powershell
Set-Location "app"
npm.cmd install
npx.cmd cap sync android
```

`npx cap sync android` 会同步 Web 资产、插件配置，并生成 Android 构建所需的 Cordova 兼容 Gradle 文件。只有 `app/android/` 平台目录本身不存在或不完整时，才需要先运行 `npx cap add android`；之后仍需运行 `npx cap sync android`。

---

## 4. 产物清单

### 构建中间产物

| 文件 | 路径 | 大小 | 说明 |
|------|------|------|------|
| tiku_app.db | `app-assets/` 或 `public/app-assets/` | 数百 MB（取决于题库） | 精简题库（只读 SQLite） |
| tiku_app.db.gz | `app-assets/` | 约为原库 1/4 | gzip 压缩包（首启解压用） |
| images.db | `app-assets/` 或 `public/app-assets/` | ~1.5MB | 公式图库 |
| images.db.gz | `app-assets/` | ~0.8MB | 压缩版 |
| report.json | `app-assets/` | ~1KB | 构建报告 |
| skill-*.json | `public/app-assets/` | ~50-280KB | skill 打包 |

### 最终产物

| 文件 | 说明 |
|------|------|
| `app-debug.apk` | 调试版（自动调试签名，可直接安装，logcat 有调试输出） |
| `app-release.apk` | 签名版（需自备 keystore；未放置时为未签名包） |

---

## 5. 版本号管理

版本号在 `app/android/app/build.gradle` 中定义：

```groovy
defaultConfig {
    versionCode 40          // 每次递增，商店用
    versionName "1.38"      // 展示给用户的版本号
}
```

### 版本号递增规则
- `versionCode`：整数，**每次发布递增 +1**（应用商店强制要求递增；侧载覆盖安装同样要求不低于已装版本）
- `versionName`：语义化版本（`主版本.次版本`），用户可见

构建前记得更新这两个值。

---

## 6. 常见问题

### Q1：构建报错 "Could not find com.android.tools.build:gradle:8.2.1"

**原因**：Gradle 缓存中没有这个版本，或网络问题无法下载。

**解决**：
```bash
# 检查网络代理
# 或者手动下载 Gradle 8.2.1 到 C:\Users\用户名\.gradle\wrapper\dists\
# 或者换用本地已有的 Gradle 版本（修改 build.gradle）
```

### Q2：构建报错 "No toolchains found in the NDK"

**原因**：项目用到了 C++ 原生代码，但 NDK 未安装。

**解决**：在 Android Studio 的 SDK Manager 中安装 NDK，或者在 `app/build.gradle` 中配置 `ndkVersion`。

### Q3：打包后 App 白屏 / 题库加载失败

**排查步骤**：
1. 检查 `app/android/app/src/main/assets/public/app-assets/tiku_app.db` 是否存在（空壳包属正常现象，用 App 内「自定义题库导入」加题）
2. 检查 `local-bootstrap.js` 中 `firstExisting` 的路径（`./app-assets/` vs `../app-assets/`）
3. 用 `adb logcat` 查看 WebView 控制台输出：`adb logcat -s Capacitor:V Chrome:V`
4. 在 `MainActivity.onCreate()` 中已开启 `setWebContentsDebuggingEnabled(true)`，可以用 `chrome://inspect` 远程调试

### Q4：公式图不显示

**原因**：`images.db` 缺失或没有正确复制到 assets。

**解决**：重新跑 `node build-app-assets.mjs` 下载公式图，然后复制到 Android assets。

### Q5：想更新 App 但保留用户数据

**直接覆盖安装**同名签名的 APK 即可，做题记录（错题本/收藏/统计）在应用私有目录，卸载才删除。覆盖安装不影响。注意：覆盖安装要求新包签名与已装版本一致，且 versionCode 不低于已装版本。

### Q6：最快打包流程（从零开始）

```bash
# 1. 准备数据（tiku.db / practice.db / materials.db 放到项目根目录）
# 2. 构建题库离线包
node build-app-assets.mjs

# 3. 复制到 public/app-assets（如果 build-app-assets 输出到根目录 app-assets/）
cp -r app-assets/* public/app-assets/

# 4. 打包 skill
node build-skill-bundle.mjs

# 5. 复制到 Android assets
cp public/app-assets/tiku_app.db  app/android/app/src/main/assets/public/app-assets/
cp public/app-assets/images.db    app/android/app/src/main/assets/public/app-assets/
cp public/app-assets/skill-*.json app/android/app/src/main/assets/public/app-assets/

# 6. 构建 APK（第三方推荐 Debug 包，免签名）
cd app/android && ./gradlew assembleDebug
```

---

## 附录：项目构建相关文件索引

| 文件 | 用途 |
|------|------|
| `server.mjs` | 后端服务（Web 版运行入口） |
| `build-app-assets.mjs` | 阶段 1：题库离线化打包 |
| `build-skill-bundle.mjs` | 阶段 2：Skill 打包 |
| `public/local-bootstrap.js` | App 本地模式启动器（加载题库、初始化 API/AI） |
| `public/sqljs-engine.js` | sql.js 引擎（浏览器/WebView 运行 SQLite） |
| `app/android/app/.../NativeDbBridge.java` | 原生 SQLite 桥（替代 sql.js，性能更好） |
| `app/android/app/.../MainActivity.java` | Android 主 Activity（注入 NativeDB 桥） |
| `app/android/app/build.gradle` | Android 构建配置（版本号、签名探测） |
| `app/capacitor.config.json` | Capacitor 配置（webDir、appId） |
| `启动.bat` | Windows 本地启动脚本 |
| `deploy-guide.md` | 公网部署指南 |
| `手机安装使用说明.md` | 给用户的安装说明 |

---

## 7. 本机构建记录（2026-12-11，v1.39 / versionCode 41）

### 7.1 产物

| 文件 | 大小 | 说明 |
|---|---|---|
| `没钱考什么公-v1.39-release.apk`（项目根） | 63.6 MB | 已签名，可直接安装 |
| `app/android/app/build/outputs/apk/release/app-release.apk` | 63.6 MB | 同一文件（Gradle 原始产物） |

APK 内容要点：`assets/public/app-assets/tiku_app.db` 231.4 MB（zip 后 56.4 MB）+ `images.db` 1.5 MB + 全部 Web 资源（27 个文件）。
签名：`app/android/kaogong-release.keystore`（别 `kaogong`，密码见同目录 `keystore-pass.txt`），v1+v2 方案已验证。

### 7.2 构建环境（全部放在工作区内，不污染系统目录）

系统原本**没有** Android SDK 的 platforms/build-tools，且沙箱只允许写工作区，因此建了本地环境目录：

| 路径 | 用途 |
|---|---|
| `.build-env/android-sdk/` | 本地 Android SDK：platform-tools 37.0.4 + `platforms/android-34` + `build-tools/34.0.0` + cmdline-tools 12.0 |
| `.build-env/gradle-home/` | 复制自 `~/.gradle`，含 Gradle 8.2.1 发行版与 AGP 8.2.1 依赖缓存（离线可用） |
| `.build-env/android-user-home/` | 替代 `~/.android`（`ANDROID_USER_HOME`） |
| `fetch-sdk.mjs` | 用 Node 从 Google 官方 manifest 直下 SDK 组件（Java/.NET 的 TLS 在本机不可用，Node 可用） |

### 7.3 复现命令（PowerShell）

```powershell
$root = "C:\path\to\kaogong-shuati"
$env:JAVA_HOME        = "C:\Program Files\Eclipse Adoptium\jdk-17.0.15.6-hotspot"
$env:GRADLE_USER_HOME = "$root\.build-env\gradle-home"
$env:ANDROID_HOME     = "$root\.build-env\android-sdk"
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$env:ANDROID_USER_HOME= "$root\.build-env\android-user-home"   # 只设这个，勿再设 ANDROID_SDK_HOME，否则 AGP 报路径冲突

# 1) 题库离线包（约 10-15 分钟，含 1896 张公式图下载）
node build-app-assets.mjs app-assets

# 2) 同步 Web 资源 + 题库到 Android assets
robocopy public  app\android\app\src\main\assets\public /MIR
robocopy public\.. app\android\app\src\main\assets\public\app-assets  # 或直接拷贝：
#   copy app-assets\tiku_app.db  app\android\app\src\main\assets\public\app-assets\
#   copy app-assets\images.db    app\android\app\src\main\assets\public\app-assets\

# 3) 构建
cd app\android
.\gradlew.bat assembleRelease --offline --no-daemon --console=plain
```

### 7.4 两个关键坑（本次踩过）

1. **不要给 assets 放 `.gz`，只放未压缩的 `.db`**：aapt2 会自动解压 `.gz` 且去掉扩展名，导致 `foo.db` 与 `foo.db.gz` 资源冲突；`NativeDbBridge` 也只认 `public/app-assets/tiku_app.db`。
2. **`public/tarzan-img/` 必须排除出 APK**：该目录 8778 个文件 / 360 MB，是本地图片镜像，**代码里没有任何引用**（App 用粉笔 CDN 的 `/tarzan/images/` 远程路径）。AGP 会为每个 assets 文件单独压缩成 jar，带上它会让构建从 ~2 分钟涨到 25 分钟以上，APK 也会从 63.6 MB 涨到 420 MB。
   - 处理：构建前 `Move-Item app\android\app\src\main\assets\public\tarzan-img .build-env\excluded-tarzan-img`
   - 注意：`npx cap sync android` / `robocopy /MIR` 会把它重新带回 assets，构建前需再次排除

### 7.5 版本号

`app/android/app/build.gradle` → `versionCode 42` / `versionName "1.40"`（v1.39 为 41）。覆盖安装要求 versionCode 不低于已装版本且签名一致。

### 7.6 v1.40 构建补充（学习闭环模组）

1. **技能包必须先打包**：`node build-skill-bundle.mjs` → 生成 `public/app-assets/skill-*.json`（App 端 AI 自动注入技能包，缺失时 `test-local-ai` 会失败）。脚本已支持从 `ref-skills/` 回退取源。
2. **同步资源时不要用 `/MIR` 全量镜像**：会删掉 `assets/public/app-assets/` 里的题库，也会把 360MB 的 `public/tarzan-img/` 带回 APK。正确做法：
   ```powershell
   robocopy public app\android\app\src\main\assets\public /MIR /XD app-assets
   Copy-Item public\app-assets\*.json app\android\app\src\main\assets\public\app-assets\ -Force
   ```
   同步后如果 `tarzan-img` 又出现，构建前务必移走（见 7.4 第 2 条）。
3. **测试**：`npm test`（单元，138 项，串行）+ `npm run test:e2e`（浏览器，需 `npm i -D playwright-core` 且本机有 Edge）。

### 7.7 v1.41 构建补充（时政内容包 / 图形库）

> ⚠️ 2026-12-17 起「时政阅读」模块已删除：`daily-content.json`、`build-daily-content.mjs`、`public/lib/daily-fetch.js`、`public/lib/daily-sources.mjs`、`/api/daily/refresh` 均已移除，以下为历史记录。言语 AI 的素材改从「时政常识库」的 AI 时政条目取。

v1.41 起 `app-assets/` 里多了两个产物，构建前都要先准备好并同步进 Android assets：

| 产物 | 生成命令 | 体积 | 说明 |
|---|---|---|---|
| `daily-content.json` | `node build-daily-content.mjs 14` | ~1.1 MB | 人民日报电子版抓取（要闻版=时政、评论版=人民时评），默认 14 天，带本地缓存 |
| `graphics.db` | `node build-graphics-db.mjs` | ~42 MB | 4,481 张真题图片转 WebP（原始 177.6 MB → 38.7 MB）；表 `graphic_images(key, mime, blob)` |
| `tiku_app.db` / `images.db` | `node build-app-assets.mjs app-assets` | 231 / 1.5 MB | 题库与公式图（见 7.3） |

同步命令（注意：`daily-content.json` 在 `public/app-assets/`，其余在根目录 `app-assets/`）：

```powershell
robocopy public app\android\app\src\main\assets\public /MIR /XD app-assets tarzan-img
Copy-Item app-assets\tiku_app.db, app-assets\images.db, app-assets\graphics.db  app\android\app\src\main\assets\public\app-assets\ -Force
Copy-Item public\app-assets\*  app\android\app\src\main\assets\public\app-assets\ -Force
```

图形库读取链路：`app.js` 图片 error 兜底 → `window.NativeDB.get('SELECT mime, blob FROM graphic_images WHERE key = ?')`
→ `NativeDbBridge.pickDb` 按 SQL 含 `graphic_images` 路由到 `graphics.db`（懒加载，首次复制 42MB，仅一次）
→ 失败自动回退 IndexedDB 缓存/占位图。


### 7.8 v1.42 补充（更名 / 时政刷新 / 数量关系 / AI 命题）

1. **改名要改四处**：`app/android/app/src/main/res/values/strings.xml`、`app/capacitor.config.json`、
   `app/android/app/src/main/assets/capacitor.config.json`（运行时读这份，改完记得覆盖）、`public/index.html` + `public/app.js`。
   包名不变 → 可直接覆盖安装。
2. **新增智能体**：`lib/ai-agents.mjs` 的 `DEFAULT_AGENTS` 加 id 7 role `quantity-generator`，
   然后 `node build-ai-agents.mjs` 重新生成 `public/ai-agents.default.json`（App 端默认配置）。
   已存在的 `ai-config.db` 会在下次启动时按 role 自动补种，不会覆盖用户已填的 key。
3. **新增两条接口**（服务端与本地路由同名同构，双端都要加）：
   `GET /api/daily/refresh?days=N`、`POST /api/ai/generate-quantity` `{count,difficulty}`。
   本地路由的 HTTP 请求需用 `local-bootstrap` 注入的 `request`（CapacitorHttp）以规避 CORS/混合内容。
4. **图谱**：`public/lib/daily-fetch.js`（抓取，Node/浏览器通用）、`public/lib/question-gen.js`（命题提示词 + JSON 解析 + 规范化）。
### 7.9 v1.43 补充（新增技能包 quantity-master）

新增技能的完整步骤（以 `skills/quantity-master/` 为样板）：

1. 建目录 `skills/<name>/SKILL.md`（YAML frontmatter：name / description）+ `references/*.md`
2. `build-skill-bundle.mjs`：`ALL` 数组加名字，`BUNDLED_FALLBACK` 加 `'<name>': ['skills/<name>']`
3. App 端要生效必须改 `public/ai-local.js` 的 `SKILL_BUNDLES`（否则技能名被当纯文本注入）
4. `node build-skill-bundle.mjs && node build-ai-agents.mjs`
5. 服务端解析路径已包含项目内 `skills/`（`lib/ai-agents.mjs` 的 `SKILL_ROOTS` 首位），无需额外配置

验证方式：`resolveSkill('<name>')` 应返回 `{ text, loaded: { name, files, source:'builtin' } }`；
App 端 bundle 与源目录应一致（文件数相同、文本长度接近）。
