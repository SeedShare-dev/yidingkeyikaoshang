# 项目结构说明（2026-12-14 整理）

## 一、核心运行文件（不要动）

| 路径 | 作用 |
|---|---|
| `server.mjs` | 零依赖 Node 后端（端口 3000），所有 `/api/*` |
| `public/` | 原生 SPA 前端（`app.js` 单文件 ~11k 行）+ 离线资源 |
| `public/lib/` | 共享模块：`local-queries.js`（离线查询）、`ai-prompts.mjs`、`figure-gen.js`、`dataclass.js`、`fsrs.js` |
| `public/app-assets/` | 打包进 APK 的离线数据（题库/图片/公式） |
| `app/` | Capacitor Android 工程（`app/android/`） |
| `lib/` | 服务端模块（`ai-agents.mjs`、`ai-config.db`） |
| `tools/` | 导入与构建工具（见下） |

## 二、数据库（不要提交到 git，已在 .gitignore）

| 文件 | 大小 | 内容 |
|---|---|---|
| `tiku.db` | 318 MB | 题库：101,648 题 / 2,975 套卷 / 5 学科 |
| `practice.db` | 127 MB | 用户数据：做题记录、错题、收藏、笔记、自定义题库、标签、疑点、AI 用量、蒸馏结果 |
| `materials.db` | 27 MB | 申论/综应材料分块（7,733 块） |
| `tiku-index.db` | 15 MB | 章节索引（构建产物） |

## 三、分类目录

```
dist/           最终 APK（v2.37 等，gitignore）
backups/        旧 APK、tiku.db 分卷（gitignore）
docs/           设计与使用文档（BUILD_MANUAL、部署、路线图、手机安装说明…）
scripts/        运维脚本（watchdog、check-ports、backfill-chapters）
  diag/         一次性诊断脚本（diag-*.mjs）
  icons/        图标生成脚本（make-icons*.mjs）
ref-skills/     参考技能包（花生十三体系等，265 文件）
skills/         蒸馏出的技能包（169 文件）
icon-preview/   图标预览图（gitignore）
.build-env/     构建环境与临时产物（2.3 GB，gitignore）
```

## 四、根目录脚本约定

- `build-*.mjs`：构建产物（app-assets、ai-agents、graphics、skill-bundle）
- `test-*.mjs`：单测/契约/e2e（`npm test`、`npm run test:e2e`）
- `import-pdf.bat` / `启动.bat`：Windows 快捷入口

## 五、常用命令

```bash
npm start                 # 起服务（:3000）
npm test                  # 239 项单测
npm run test:e2e          # 29 项 e2e（需 Edge）
node build-app-assets.mjs app-assets --skip-download   # 重打离线题库
node tools/build-tags.mjs --all                        # 重建考点标签
node tools/distill-batch.mjs --groups 600 --chunk 10  # 考点蒸馏（全量，按 ≤10 题/批）
node tools/build-distill-stats.mjs                      # 蒸馏后生成考点热力图快照
node tools/import-gongkao-tiku.mjs --apply             # 导入公开题库
```

## 六、APK 构建

```powershell
$env:JAVA_HOME="C:\Program Files\Eclipse Adoptium\jdk-17.0.15.6-hotspot"
.\app\android\gradlew.bat assembleRelease --offline --no-daemon
# 产物：app/android/app/build/outputs/apk/release/app-release.apk
```
构建后务必用 `aapt2 dump badging` 校验 versionCode 再分发。