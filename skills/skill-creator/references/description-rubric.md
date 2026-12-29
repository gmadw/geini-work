# Description Rubric — 写好 description 的 4 要素

> `description` 是 LLM 决定打不打开 skill 的主要依据。写不好 → 该用没用（漏触发），或不该用却用了（误触发）。本文档列 4 要素 + 用 geini 现有 skill 风格做正反例。

## 4 要素

每条 description 必须能让另一个 LLM 同时回答这 4 个问题：

1. **What**：这个 skill 能做什么（一句话，能力边界）
2. **When**：用户会怎么说才该触发（含具体短语/关键词）
3. **Near misses**：什么相邻请求**不该**触发它
4. **适度 pushy**：扩大召回的同时给出明确边界，避免"模糊不愿用"

## 例 1：新建 Skill vs 深度调研 vs 改进既有 Skill 的边界

这些请求都和"写东西 / 技能"相邻，但交付物完全不同：

**skill-creator**：
> Create a new geini skill with a short eval-driven loop. Use when the user asks to create a skill, turn a repeated workflow into a skill, or build a new reusable procedure. To improve an existing skill, edit its SKILL.md directly and rerun lint.

**deep-research**（geini 内置技能风格）：
> 深度调研某个主题并给出带可核验来源的研究报告。Use when the user asks for multi-source investigation, comparison of options, or an in-depth report. Do not use for quick single-fact lookups.

**为什么这两条写得清楚**：
- 第一条明确锁定交付物是**新的 skill 包**（SKILL.md + 可选 references/scripts），且排除了"改进已有 skill"和"跑一下已有 skill"
- 第二条锁定交付物是**带来源的调研报告**，排除了单点事实速查
- 关键词、触发场景、相邻排除项互不重叠

## 例 2：docx vs pptx 的近义区分

两个 skill 都处理 Office 文档，但文件类型和交付物不同：

**docx**：
> Create, inspect, edit, repair, and verify Microsoft Word DOCX documents. Use this skill for formal Word deliverables, tracked document structure, WordprocessingML-level edits, rendering DOCX pages for visual QA, extracting text/styles/tables/images/comments, or preserving DOCX layout and section/header/footer behavior.

**pptx**：
> Read, inspect, generate, and edit PowerPoint PPTX presentations. Use this skill for extracting slide text, speaker notes, comments, embedded images, screenshots, metadata audits, creating new decks with PptxGenJS, imitating a reference deck's visual style, or editing an existing PPTX while preserving layout.

**写得好的点**：
- 两条都先声明文件类型（DOCX / PPTX），模型能用扩展名和交付物快速路由
- `docx` 把 Word 特有的 section/header/footer、WordprocessingML、page render QA 写进边界
- `pptx` 把 slide、speaker notes、screenshots、PptxGenJS、reference deck imitation 写进边界
- 两条 description 不再用"Office 文件"这种泛化说法，避免任何 Office 请求都触发同一个 skill

## 反例：什么是写得不好的 description

**反例 A**（太抽象，触发不稳定）：
```text
description: A useful skill for working with files.
```
问题：什么文件？什么操作？模型不知道什么时候该用。

**反例 B**（只堆关键词，没有 when 和边界）：
```text
description: PDF, text, extract, OCR, parse, document, file
```
问题：可能任何提到 PDF 的请求都触发，包括其实该用 `docx` 或其他相邻 skill 的。

**反例 C**（把"什么时候不该用"漏掉）：
```text
description: Use this skill to handle PDF files.
```
问题：用户说"生成 PDF 报告"也会触发它。

## 自检清单

写完 description 后用这 4 个问题自查：

- [ ] 一句话说出做什么了吗？
- [ ] 给了 ≥ 2 个具体触发短语吗（含中英文如果用户混用）？
- [ ] 显式列了"不该触发"的相邻情况吗？
- [ ] 适度 pushy（用 "Use when" / "Load this when" 等明确语气），但没夸大能力？
- [ ] 长度在一句到四句之间、没有堆砌整段教程正文？（lint 要求 description 含 `when` / `trigger` / `use this` / `load this` 或引号短语之一）

## "适度 pushy" 的尺度

**太弱**：`Can be useful for X` → LLM 看了不知道是不是该用
**正确**：`Use this skill when X. Triggers on phrases like Y / Z` → 明确召回意图
**过度**：`MUST always use this skill for any X-related task` → 把模型限死，反而过拟合

参考 geini 内置技能（`skill-creator`、`skill-vetter`、`deep-research`）的写法：能力动词开头 + `Use when ...` + 明确的排除条件。
