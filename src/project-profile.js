// 项目画像：读工作区清单文件，给出真实的构建/测试/Lint 命令。
// 目的是让模型少猜一轮，也避免把 npm 项目当 Maven 项目跑。

import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'

async function readText(file) {
  try {
    return await readFile(file, 'utf8')
  } catch {
    return null
  }
}

async function listNames(dir) {
  try {
    return (await readdir(dir, { withFileTypes: true })).map(entry => entry.name)
  } catch {
    return []
  }
}

async function exists(dir, name) {
  return (await listNames(dir)).includes(name)
}

function firstMatch(text, pattern) {
  const match = text?.match(pattern)
  return match?.[1]?.trim() || ''
}

function nodeProfile(manifest, lockfiles, notes) {
  let parsed
  try {
    parsed = JSON.parse(manifest)
  } catch {
    notes.push('package.json 无法解析，脚本与包名已跳过')
    return { kind: 'node', name: '', commands: [] }
  }
  const scripts = parsed?.scripts && typeof parsed.scripts === 'object' ? parsed.scripts : {}
  const declared = String(parsed?.packageManager ?? '').split('@')[0].trim()
  const pm = declared
    || (lockfiles.includes('pnpm-lock.yaml') ? 'pnpm'
      : lockfiles.includes('yarn.lock') ? 'yarn'
        : lockfiles.some(name => name.startsWith('bun.lock')) ? 'bun'
          : 'npm')
  const run = script => (pm === 'yarn' ? `yarn ${script}` : `${pm} run ${script}`)
  const commands = []
  const add = (label, command) => commands.push({ label, command })
  if (scripts.build) add('构建', run('build'))
  if (scripts.test) add('测试', pm === 'npm' ? 'npm test' : run('test'))
  if (scripts.lint) add('Lint', run('lint'))
  if (scripts.typecheck) add('类型检查', run('typecheck'))
  if (scripts.dev) add('开发', run('dev'))
  if (scripts.start) add('启动', pm === 'npm' ? 'npm start' : run('start'))
  if (commands.length === 0) notes.push('package.json 没有 build/test/lint 脚本')
  return { kind: 'node', name: String(parsed?.name ?? ''), commands }
}

function pythonProfile(manifest, files, notes) {
  const commands = []
  const add = (label, command) => commands.push({ label, command })
  const name = firstMatch(manifest, /^name\s*=\s*["']([^"']+)["']/m)
  if (files.includes('requirements.txt')) add('安装依赖', 'python -m pip install -r requirements.txt')
  if (manifest && /\bpytest\b/.test(manifest)) add('测试', 'python -m pytest')
  else if (files.includes('tests') || files.includes('test')) add('测试', 'python -m pytest')
  if (manifest && /\bruff\b/.test(manifest)) add('Lint', 'python -m ruff check .')
  if (manifest && /\bblack\b/.test(manifest)) add('格式化', 'python -m black .')
  if (manifest && /\bmypy\b/.test(manifest)) add('类型检查', 'python -m mypy .')
  if (!name && !manifest && files.includes('setup.py')) notes.push('检测到 setup.py，未读取包元数据')
  return { kind: 'python', name, commands }
}

function javaProfile(dirFiles, notes) {
  const commands = []
  const add = (label, command) => commands.push({ label, command })
  const maven = dirFiles.includes('pom.xml')
  const gradle = dirFiles.some(name => /^build\.gradle(\.kts)?$/.test(name))
  if (maven) {
    const wrapper = dirFiles.includes('mvnw') || dirFiles.includes('mvnw.cmd')
    add('构建', `${wrapper ? './mvnw' : 'mvn'} -q package -DskipTests`)
    add('测试', `${wrapper ? './mvnw' : 'mvn'} test`)
  }
  if (gradle) {
    const wrapper = dirFiles.includes('gradlew') || dirFiles.includes('gradlew.bat')
    add('构建', `${wrapper ? './gradlew' : 'gradle'} build -x test`)
    add('测试', `${wrapper ? './gradlew' : 'gradle'} test`)
  }
  if (!maven && !gradle) notes.push('没有 pom.xml 或 build.gradle')
  return { kind: 'java', name: '', commands }
}

function rustProfile(manifest) {
  const commands = [
    { label: '构建', command: 'cargo build' },
    { label: '测试', command: 'cargo test' },
    { label: 'Lint', command: 'cargo clippy -- -D warnings' },
  ]
  return { kind: 'rust', name: firstMatch(manifest, /^name\s*=\s*["']([^"']+)["']/m), commands }
}

function goProfile(manifest) {
  return {
    kind: 'go',
    name: firstMatch(manifest, /^module\s+(\S+)/m),
    commands: [
      { label: '构建', command: 'go build ./...' },
      { label: '测试', command: 'go test ./...' },
      { label: 'Vet', command: 'go vet ./...' },
    ],
  }
}

function dotnetProfile(dirFiles) {
  const project = dirFiles.find(name => name.endsWith('.csproj')) ?? dirFiles.find(name => name.endsWith('.sln')) ?? ''
  return {
    kind: 'dotnet',
    name: project.replace(/\.(csproj|sln)$/i, ''),
    commands: [
      { label: '构建', command: 'dotnet build' },
      { label: '测试', command: 'dotnet test' },
    ],
  }
}

function makeTargets(text) {
  if (!text) return []
  const targets = [...text.matchAll(/^([A-Za-z0-9_-]+)\s*:(?!=)/gm)].map(match => match[1])
  const wanted = ['build', 'test', 'lint', 'check', 'dev', 'run']
  return [...new Set(targets)].filter(target => wanted.includes(target))
}

export async function projectProfile(cwd) {
  const dir = path.resolve(cwd)
  const files = await listNames(dir)
  const manifests = []
  const notes = []
  const parts = []

  const packageJson = files.includes('package.json') ? await readText(path.join(dir, 'package.json')) : null
  if (packageJson !== null) {
    const lockfiles = files.filter(name => /^(pnpm-lock\.yaml|yarn\.lock|package-lock\.json|bun\.lockb?|npm-shrinkwrap\.json)$/.test(name))
    manifests.push('package.json', ...lockfiles)
    parts.push(nodeProfile(packageJson, lockfiles, notes))
  }

  const pyproject = files.includes('pyproject.toml') ? await readText(path.join(dir, 'pyproject.toml')) : null
  const pythonFiles = files.filter(name => ['requirements.txt', 'setup.py', 'Pipfile', 'tests', 'test'].includes(name))
  if (pyproject !== null || pythonFiles.length > 0) {
    manifests.push(...(pyproject !== null ? ['pyproject.toml'] : []), ...pythonFiles)
    parts.push(pythonProfile(pyproject, pythonFiles, notes))
  }

  if (files.includes('pom.xml') || files.some(name => /^build\.gradle(\.kts)?$/.test(name))) {
    manifests.push(...files.filter(name => /^(pom\.xml|build\.gradle(\.kts)?|mvnw(\.cmd)?|gradlew(\.bat)?)$/.test(name)))
    parts.push(javaProfile(files, notes))
  }

  const cargo = files.includes('Cargo.toml') ? await readText(path.join(dir, 'Cargo.toml')) : null
  if (cargo !== null) {
    manifests.push('Cargo.toml')
    parts.push(rustProfile(cargo))
  }

  const goMod = files.includes('go.mod') ? await readText(path.join(dir, 'go.mod')) : null
  if (goMod !== null) {
    manifests.push('go.mod')
    parts.push(goProfile(goMod))
  }

  if (files.some(name => /\.(csproj|sln)$/.test(name))) {
    manifests.push(...files.filter(name => /\.(csproj|sln)$/.test(name)))
    parts.push(dotnetProfile(files))
  }

  const makefile = files.includes('Makefile') ? await readText(path.join(dir, 'Makefile')) : null
  const targets = makeTargets(makefile)
  if (targets.length > 0) {
    manifests.push('Makefile')
    parts.push({
      kind: 'make',
      name: '',
      commands: targets.map(target => ({ label: `make ${target}`, command: `make ${target}` })),
    })
  }

  if (parts.length === 0) {
    return {
      kinds: [],
      manifests,
      commands: [],
      notes,
      text: [
        `未在 ${dir} 识别到项目清单（package.json / pyproject.toml / pom.xml / build.gradle / Cargo.toml / go.mod / *.csproj / Makefile）。`,
        '请直接查看目录内容后再决定构建与测试命令。',
      ].join('\n'),
    }
  }

  const kinds = [...new Set(parts.map(part => part.kind))]
  const names = parts.map(part => part.name).filter(Boolean)
  const commands = []
  const seen = new Set()
  for (const part of parts) {
    for (const item of part.commands) {
      const key = `${item.label}:${item.command}`
      if (seen.has(key)) continue
      seen.add(key)
      commands.push(item)
    }
  }
  const lines = [
    `项目：${names[0] ?? path.basename(dir)}（${kinds.join(' / ')}）`,
    `目录：${dir}`,
    `清单：${[...new Set(manifests)].join(', ')}`,
    ...commands.map(item => `${item.label}：${item.command}`),
    ...(notes.length ? [`备注：${notes.join('；')}`] : []),
    '提示：这些命令来自项目自身配置；执行前先确认依赖已安装。',
  ]
  return { kinds, manifests: [...new Set(manifests)], commands, notes, text: lines.join('\n') }
}
