# Umi-OCR 已部署（Paddle 版 v2.1.5）

## 位置
- 程序：`<你的 Umi-OCR 安装目录>\Umi-OCR.exe`
- 自动启动：OCR 脚本优先读取环境变量 `UMI_OCR_EXE`，未设置时默认 `C:\Program Files\Umi-OCR\Umi-OCR.exe`
- 桌面快捷方式：`Umi-OCR`
- 占用：431 MB（离线运行，不联网、不上传文件）

## 题本批量 OCR 流程（一次搞定几百页）
1. 打开 Umi-OCR → 左侧选 **「批量图片/PDF」**
2. 把整个 PDF 拖进去（支持 PDF 直接读，无需先拆图）
3. 右侧输出格式选 **纯文本（.txt）**，输出目录选桌面新建的文件夹
4. 识别语言选 **简体中文**；「段落合并」打开（题本一行一题更好切）
5. 点「开始任务」，等进度完成

## 接着转成题库（0 token）
`powershell
cd <项目目录>
node tools/tiku-convert.mjs "桌面\识别结果.txt" --name "四海数量关系" --answers 答案.txt
# 想按章节拆成多本：
node tools/tiku-convert.mjs "桌面\识别结果.txt" --name "四海数量关系" --split-chapter
`
生成的 `.json` 传到手机 → App「自定义题库 → 导入题目」→ 选 JSON（不调 AI、秒级）。

## 小技巧
- 题本里的**数学公式**：Umi-OCR 会按普通字符识别，`2/3` 一般没问题，复杂的根号/上下标可能丢；公式多的章节可以用 Mathpix 单独补几页。
- 先拿 **2-3 页**试跑，看切题效果满意再跑整本。
- 输出 txt 里的页眉页脚（书名、页码）可以在转换前用编辑器的「查找替换」批量删掉。