import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, basename, resolve } from 'node:path';

const FORBIDDEN_FILES = ['README.md', 'CHANGELOG.md', 'INSTALLATION.md', 'INSTALLATION_GUIDE.md', 'QUICK_REFERENCE.md'];
const FORBIDDEN_FRONTMATTER_KEYS = ['allowed-tools', 'license', 'model'];
const MAX_BODY_LINES = 500;
const REDUNDANT_WHEN_TO_USE_HEADINGS = [
  '## When to use',
  '## When to use this skill',
  '## When this skill should be used',
];
const README_SMELLS = [
  '## How it works',
  '## Usage',
  '### Command line',
  '### As a Python module',
  '### As a Node module',
  '## API',
];
// geini 中根本不存在的外部宿主 API / 模板占位符 / 工具名：写进技能正文会让模型照着调用然后报错。
const FOREIGN_HARNESS_PATTERNS = [
  { re: /\btask_query\b/, label: 'task_query（geini 无此工具；后台句柄用 TaskManage 查看或 Wait 等待，默认同步 Task 直接返回结果）' },
  { re: /\btask_output\b/, label: 'task_output（geini 无此工具；同步 Task 结果直接在 tool_result 返回，后台任务完成时自动注入或用 Wait 等待）' },
  { re: /["']?agent_name["']?\s*:/, label: 'agent_name 参数（geini Task 参数为 description + prompt + 可选 role / agent 画像名）' },
  { re: /\bskill\s*\(\s*\{/, label: '小写 skill({...}) 调用写法（geini 技能加载工具名是 Skill）' },
  { re: /\{\{\s*DATA_DIR\s*\}\}/, label: '{{DATA_DIR}} 模板占位符（geini 不做 SKILL.md 模板插值；用 ~/.geini/skills、~/.agents/skills 或 <repo>/skills 真实路径）' },
  { re: /\.minimax\//, label: '.minimax/ 目录（geini 项目技能目录是 <repo>/skills/）' },
  { re: /<agent-context>/, label: '<agent-context> 上下文块（geini 系统提示里是 # Environment 下的 Platform: / Shell: 行）' },
  { re: /<available_skills>/, label: '<available_skills> 标签（geini 用 Extensions 工具 list 查看技能目录，或看系统提示里的技能索引）' },
  { re: /\bskill-refiner\b/, label: 'skill-refiner（geini 未内置此技能；改进既有技能直接 Edit 它的 SKILL.md 并重新跑 lint）' },
  { re: /\bcall\s+mavis\b|\bmavis\s*\(\s*\{/, label: 'mavis 工具调用（geini 无 mavis 工具，按具体能力用 Task / Extensions / CronCreate 等工具）' },
];

function fail(msg) {
  console.error(`[FAIL] ${msg}`);
  return false;
}

function warn(msg) {
  console.error(`[WARN] ${msg}`);
}

function ok(msg) {
  console.log(`[OK]   ${msg}`);
}

function parseFrontmatter(content) {
  const lines = content.split('\n');
  if (lines[0]?.trim() !== '---') return { frontmatter: null, bodyStart: 0 };
  let endIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      endIdx = i;
      break;
    }
  }
  if (endIdx === -1) return { frontmatter: null, bodyStart: 0 };

  const fm = {};
  let currentKey = null;
  let currentValue = [];
  let inBlockScalar = false;
  for (let i = 1; i < endIdx; i++) {
    const line = lines[i];
    if (inBlockScalar) {
      if (/^[a-zA-Z_-]+\s*:/.test(line)) {
        fm[currentKey] = currentValue.join('\n').trim();
        inBlockScalar = false;
        currentKey = null;
        currentValue = [];
      } else {
        currentValue.push(line.replace(/^\s{0,4}/, ''));
        continue;
      }
    }
    const m = line.match(/^([a-zA-Z_-]+)\s*:\s*(.*)$/);
    if (m) {
      const [, k, v] = m;
      if (v === '|' || v === '>' || v === '|-' || v === '>-') {
        currentKey = k;
        currentValue = [];
        inBlockScalar = true;
      } else {
        fm[k] = v.trim();
      }
    }
  }
  if (inBlockScalar && currentKey) {
    fm[currentKey] = currentValue.join('\n').trim();
  }
  return { frontmatter: fm, bodyStart: endIdx + 1 };
}

function lintSkill(skillDir) {
  const dirAbs = resolve(skillDir);
  const dirName = basename(dirAbs);
  const skillMdPath = join(dirAbs, 'SKILL.md');

  console.log(`Linting skill at: ${dirAbs}`);
  console.log('');

  let allOk = true;

  if (!existsSync(skillMdPath)) {
    fail(`SKILL.md not found at ${skillMdPath}`);
    process.exit(1);
  }
  ok('SKILL.md exists');

  const content = readFileSync(skillMdPath, 'utf-8');
  const { frontmatter, bodyStart } = parseFrontmatter(content);

  if (!frontmatter) {
    fail('frontmatter (--- ... ---) missing or unclosed');
    process.exit(1);
  }
  ok('frontmatter parsed');

  const name = frontmatter.name;
  if (!name) {
    allOk = fail('frontmatter.name is missing') && allOk;
  } else if (!/^[a-z][a-z0-9-]*$/.test(name)) {
    allOk = fail(`frontmatter.name "${name}" is not kebab-case (lowercase letters/digits/hyphens, start with letter)`) && allOk;
  } else if (name !== dirName) {
    allOk = fail(`frontmatter.name "${name}" does not match directory name "${dirName}"`) && allOk;
  } else {
    ok(`name "${name}" is valid kebab-case and matches directory`);
  }

  const desc = frontmatter.description;
  if (!desc) {
    allOk = fail('frontmatter.description is missing') && allOk;
  } else {
    const hasTriggerHint = /\b(when|trigger|use this|load this)\b/i.test(desc) || /["'']/.test(desc);
    if (!hasTriggerHint) {
      allOk = fail('frontmatter.description must contain at least one trigger phrase: a quoted phrase, "when", "trigger", "use this", or "load this"') && allOk;
    } else {
      ok('description contains trigger hint');
    }
    if (desc.length < 30) {
      warn(`description is very short (${desc.length} chars); make sure it covers what + when + near misses`);
    }
  }

  for (const key of FORBIDDEN_FRONTMATTER_KEYS) {
    if (key in frontmatter) {
      allOk = fail(`frontmatter contains forbidden key "${key}" (geini does not recognize this key; remove it)`) && allOk;
    }
  }
  if (FORBIDDEN_FRONTMATTER_KEYS.every((k) => !(k in frontmatter))) {
    ok('no forbidden frontmatter keys');
  }

  const bodyLines = content.split('\n').length - bodyStart;
  if (bodyLines > MAX_BODY_LINES) {
    allOk = fail(`SKILL.md body is ${bodyLines} lines (> ${MAX_BODY_LINES}); split into references/<topic>.md`) && allOk;
  } else {
    ok(`body is ${bodyLines} lines (limit ${MAX_BODY_LINES})`);
  }

  const body = content.split('\n').slice(bodyStart).join('\n');
  const hasRedundantWhenToUse = REDUNDANT_WHEN_TO_USE_HEADINGS.some((heading) => body.includes(heading));
  if (hasRedundantWhenToUse) {
    warn('body contains a "When to use" heading; prefer putting trigger/boundary rules in frontmatter.description to avoid duplication');
  }
  const readmeMatches = README_SMELLS.filter((heading) => body.includes(heading));
  if (readmeMatches.length > 0) {
    warn(`body contains README-style section(s): ${readmeMatches.join(', ')}; keep SKILL.md focused on execution rules unless these sections are truly necessary`);
  }

  const shellIndicators = [/python3\b/, /bash\s+scripts\//, /brew\s+install/, /\/tmp\//, /```(?:bash|sh)\b/];
  const hasShellIndicator = shellIndicators.some((re) => re.test(body));
  const mentionsWindows = /windows|win32/i.test(content);
  if (hasShellIndicator && !mentionsWindows) {
    warn('body contains shell/bash commands but does not mention Windows/win32; consider adding a "## Windows (win32) platform notes" section for cross-platform support');
  }

  const entries = readdirSync(dirAbs);
  for (const entry of entries) {
    if (FORBIDDEN_FILES.includes(entry)) {
      allOk = fail(`forbidden file "${entry}" in skill directory (skill is for LLM, not human docs); remove it`) && allOk;
    }
  }
  if (FORBIDDEN_FILES.every((f) => !entries.includes(f))) {
    ok('no forbidden files in skill directory');
  }

  const refRefs = [...content.matchAll(/references\/([a-zA-Z0-9_-]+\.md)/g)].map((m) => m[1]);
  const uniqueRefs = [...new Set(refRefs)];
  for (const ref of uniqueRefs) {
    const refPath = join(dirAbs, 'references', ref);
    if (!existsSync(refPath)) {
      allOk = fail(`SKILL.md references "references/${ref}" but file does not exist`) && allOk;
    }
  }
  if (uniqueRefs.length > 0 && uniqueRefs.every((r) => existsSync(join(dirAbs, 'references', r)))) {
    ok(`all ${uniqueRefs.length} references/*.md links resolve`);
  }

  // 扫描 SKILL.md 与 references/ 下全部 .md：外部宿主工具契约写在参考文件里同样会把模型带偏。
  const refDirAbs = join(dirAbs, 'references');
  const markdownFiles = [skillMdPath];
  if (existsSync(refDirAbs) && statSync(refDirAbs).isDirectory()) {
    for (const name of readdirSync(refDirAbs)) {
      if (name.endsWith('.md') && statSync(join(refDirAbs, name)).isFile()) {
        markdownFiles.push(join(refDirAbs, name));
      }
    }
  }
  let foreignCount = 0;
  for (const file of markdownFiles) {
    const text = readFileSync(file, 'utf-8');
    for (const item of FOREIGN_HARNESS_PATTERNS) {
      if (item.re.test(text)) {
        foreignCount += 1;
        allOk = fail(`foreign harness contract in ${file.slice(dirAbs.length + 1)}: ${item.label}`) && allOk;
      }
    }
  }
  if (foreignCount === 0) {
    ok('no foreign harness tool/placeholder contracts in SKILL.md or references/*.md');
  }

  console.log('');
  if (allOk) {
    console.log('✓ All checks passed');
    process.exit(0);
  } else {
    console.error('✗ Lint failed');
    process.exit(1);
  }
}

const arg = process.argv[2];
if (!arg) {
  console.error('Usage: node lint-skill.js <path/to/skill-directory>');
  process.exit(2);
}
lintSkill(arg);
