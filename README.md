# 考公刷题（行测/申论/事业编）—— Web + Android + AI 解析

[![CI](https://github.com/SeedShare-dev/yidingkeyikaoshang/actions/workflows/ci.yml/badge.svg)](https://github.com/SeedShare-dev/yidingkeyikaoshang/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node.js-%E2%89%A522.5-339933.svg)](https://nodejs.org/)

> 中文名：**你一定可以考上** · 关键词：考公 / 公考 / 刷题 / 行测 / 申论 / 事业单位 / kaogong / gongkao / xingce / shenlun
>
> ⭐ 如果它帮到了你，欢迎点 **Star** / **Watch** —— 这会让更多备考的人在 GitHub 上搜到它。

零依赖 Node.js 后端 + 本地 SQLite 题库的考公刷题全栈应用：模块树刷题、错题本、学习统计，内置可插拔的 AI 智能体（行测方法论解析、申论要点批改、图形推理识图转写、学习建议、题目导入解析）。同一套代码同时服务浏览器端与 Android App（Capacitor）。

> 🧬 本项目基于 [ERRRC/kaogong-shuati](https://github.com/ERRRC/kaogong-shuati)（MIT）修改而来。
>
> 📄 **许可**：本仓库代码以 [MIT](LICENSE) 许可开源；`public/vendor/**`、`skills/**`、`ref-skills/**` 内的第三方组件与技能包副本保留各自上游许可，不在 MIT 授权范围内。
>
> ⚠️ **版权与合规**：题库数据（`tiku.db` / `materials.db` 及题目配图）版权归原来源方（粉笔等）所有，本仓库仅为学习交流用途整理分发，**仅供个人学习备考，请勿商用或二次分发**。如权利人认为本仓库内容不宜转载，请提 issue 联系，我会及时处理。`tiku.db` 因超过 GitHub 单文件 100MB 限制被切成 `tiku.db.part-*` 分卷，克隆后运行 `node tools/reassemble-tiku.mjs` 一次即可还原（脚本自带 MD5 自校验）。

## 界面预览

| 深色首页 | 浅色首页 |
|---|---|
| ![深色首页](docs/screenshots/home-dark.jpg) | ![浅色首页](docs/screenshots/home-light.jpg) |

| 手机端 | 训练页 |
|---|---|
| ![手机端深色](docs/screenshots/home-mobile-dark.jpg) | ![训练页](docs/screenshots/train-dark.jpg) |

> 截图使用自动生成的演示数据，不含任何个人做题记录；深浅两套主题均可在右上角切换。

## 功能特性

**刷题**

- 模块树刷题：行测六大模块（政治理论/常识判断/言语理解/数量关系/判断推理/资料分析）知识点树；申论标准五题型树（归纳概括/综合分析/提出对策/贯彻执行/文章写作）；综应/事业编题型树——各节点题量/已做/正确率实时聚合
- 题型覆盖：单选/多选/判断/不定项 + 申论/综应主观题；Apple 风格界面（iOS 语义色、分组卡片与标准 Tab Bar、连续圆角，深浅双模式、移动端优先 + 桌面适配）
- 做题记录服务端落库（`practice.db`，手机/电脑跨设备同步）：错题本、收藏、单题重做、统计概览、近 7 天趋势
- 自定义题库：导入自有题目（文本粘贴/PDF/Excel/图片 OCR），AI 辅助拆分为结构化题目，支持按科目管理

**复习与数据**

- 错题本（按错次排序、仅 AI 题筛选、AI 题徽章、导出 Word 错题卷）、收藏、笔记、疑点复核
- FSRS 记忆曲线「今日复习」+ 到期提醒；学习周报（本周 vs 上周、薄弱章节、下周建议）
- 能力雷达、学情趋势、错因复盘、弱项突破、每日学习计划 + 打卡 + 考试倒计时
- 今日学习闭环：诊断（错题集中章节 / 主错因 / 到期复习）→ 生成今日 10 题计划 → 一键训练 → 交卷复盘打卡，入口在复习页顶部
- 数据备份 v2：完整 / 轻量备份、每周自动备份、跨端导入修复

**申论**

- 909 套申论整卷模考（整卷材料 + 题目，限时 180 分钟）；线上答题纸（横线底纹 + 字数限制计数）
- 草稿自动保存 / 断点续做；交卷 AI 批改；批改记录与得分率趋势；参考答案要点；要点打分表（可自评）

**时政 · 考点**

- AI 时政 / 常识（内容 + AI 见解 + 3 道刷题）；时政常识库（搜索 / 删除）
- 考点热力图 / 考点一页纸 / 考点蒸馏 6,403 题 / AI 考点新题 / 错因专练 / 同类题 / 变式训练

**AI 能力**（11 个智能体，OpenAI 兼容协议，各自独立 base_url / api_key / model，改完即生效，提示词带版本历史可回滚）

- **行测解析 AI**：注入速算/解题方法论技能库，按【考点/正确项解析/错误项排除/解题技巧】格式讲解
- **申论批改 AI**：按要点采分制评分，自动提取题干分值，可带给定材料对照评分；支持「要点打分表」结构化批改
- **识图转写员**：多模态视觉模型，图形推理/图表/手写作答图片逐字转写；含图题自动走「识图 → 解析」两段式管线
- **题目解析员**：自定义题库导入时把杂乱原文整理为结构化题目
- **行测命题官 / 审题复核官**：按考点、错因、同类题原创行测题，再由独立「审题复核官」逐题验算复核后入统一 AI 题池（`ai_point_questions`）
- **申论命题官**：按真题规律生成申论整卷（材料 + 小题 + 大作文）
- **时政常识编辑**：AI 时政/常识内容 + 3 道配套刷题
- **言语理解命题 AI / 数量关系命题 AI**：时政素材出言语题 / 数量关系命题
- **资料总结员**：把讲义/笔记蒸馏成 SKILL.md 技能包
- **技能库可插拔**：AI 设置页导入技能包（SKILL.md + references），按名称自动注入提示词；内置 `xingce-proposer` / `xingce-verifier` / `shenlun-proposer` / `shizheng-ai` 等
- **AI 用量**：按角色 / 模型 / **功能**（出题、复核、解析、批改…）统计 token 与预估费用
- **流式输出**：行测解析与考后 AI 建议走 SSE 边生成边显示，长解析不用干等整段返回

## 运行

- 环境要求：Node.js ≥ 22.5（使用内置 `node:sqlite`）
- Windows 双击 `启动.bat`（自动打开浏览器），或：

  ```powershell
  node server.mjs 3000
  ```

- **访问范围**：默认只监听 `127.0.0.1`（仅本机可访问，同一 Wi-Fi 下的其他设备无法读取你的记录或调用 AI 接口）。确实需要手机在局域网访问时，用 `KAOGONG_HOST=0.0.0.0 node server.mjs 3000` 启动，此时会自动启用访问令牌，按终端打印的 `http://<本机IP>:3000/?token=...` 链接打开即可（也可自行设置 `KAOGONG_TOKEN` 固定令牌）。

- 首次克隆后先运行 `node tools/reassemble-tiku.mjs` 重组题库（见上方版权说明）；AI 功能需在「AI 设置」页（`http://localhost:3000/?view=ai`）配置 base_url + api_key（DeepSeek/通义/GLM/OpenAI/本地 Ollama 等 OpenAI 兼容网关均可，测试按钮可先试跑）
- 数据文件：`tiku.db`（只读题库，随仓库分卷分发）、`materials.db`（申论材料）；`practice.db`（做题记录）、`ai-config.db`（AI 配置）为本地生成，不入仓库
- Android 打包：`app/` 为 Capacitor 工程，完整构建步骤见 [`BUILD_MANUAL.md`](docs/BUILD_MANUAL.md)（含第三方构建者的 Debug 包路线）

## 目录结构

```
├── server.mjs                 # 零依赖后端（静态服务 + 刷题/记录/AI 接口）
├── public/                    # Web 前端（App 端共享逻辑；vendor/ 为第三方库分发包）
├── lib/
│   ├── ai-agents.mjs          # AI 智能体配置与调用（技能注入/网关调用/热更新）
│   ├── fenbi-tree.mjs         # 行测知识点树 + 申论/综应题型树
│   ├── xingce-chapter-map.mjs # 真题章节 → 树节点映射
│   ├── pdf-ocr.mjs            # 申论材料 PDF 视觉 OCR（可选）
│   └── local-queries.mjs      # App 端本地查询
├── app/                       # Capacitor Android 工程
├── .github/workflows/ci.yml   # GitHub Actions：重组题库并跑单测与接口契约测试
├── ref-skills/                # 开源考公技能上游副本（仅参考，运行时从本地技能库加载）
├── docs/                      # 设计与技术文档（含 技术栈文档.md / BUILD_MANUAL.md 等）
└── 启动.bat                   # Windows 一键启动
```

## 第三方开源组件致谢

本仓库 `ref-skills/` 目录包含以下开源考公技能项目的完整副本（仅作本地学习与 AI 方法论注入参考），版权归原作者所有，各副本遵循其上游许可证，不适用本仓库的 MIT 许可：

| 项目 | 许可证 | 用途 |
|---|---|---|
| [shenlun-review-pro](https://github.com/liuyuexi1987/shenlun-review-pro) | GPL-3.0（副本内附 LICENSE 原文） | 申论批改/复盘方法论 |
| Shenlun.skill | MIT | 申论备考训练 |
| huasheng13-skill（作者 [WangJunqing-coder](https://github.com/WangJunqing-coder)） | MIT | 行测速算与解题方法论 |
| daily-gongkao-skill | 上游未声明许可证，版权归原作者所有 | 公考日常学习参考 |

说明：技能内容运行时从本地技能库加载（`ai-config.db` 的 user_skills 表），`ref-skills/` 仅为上游参考副本，软件功能不依赖该目录存在。`public/vendor/` 为开源库本地分发包：pdf.js（Apache-2.0）、SheetJS（Apache-2.0）、sql.js（MIT）。如上游作者对再分发有异议，请提 issue 联系移除。

## 参考

- 技术栈文档：[docs/技术栈文档.md](docs/技术栈文档.md)
- 申论/综应题库数据（Markdown，4886 题）：https://github.com/2421873411a-rgb/gongkao-tiku
