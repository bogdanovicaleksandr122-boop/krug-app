// Быстрая проверка перед деплоем:
// 1) код в tgcloud/ без синтаксических ошибок и импортирует только то, что есть
//    на платформе ('sdk', 'sdk/...' и свои файлы по относительному пути с .js);
// 2) в коде платформы нет того, чего там нет (Node.js: Buffer, process, require…);
// 3) скрипты внутри app/*.html без синтаксических ошибок.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const problems = [];

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

const moduleFiles = walk(path.join(root, 'tgcloud')).filter((f) => f.endsWith('.js'));
for (const file of moduleFiles) {
  const rel = path.relative(root, file);
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (e) {
    problems.push(`${rel}: синтаксическая ошибка\n${e.stderr}`);
  }
  const src = fs.readFileSync(file, 'utf8');
  const code = src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of code.matchAll(/(?:import|export)[^'"`;]*?from\s+['"]([^'"]+)['"]/g)) {
    const spec = m[1];
    if (spec === 'sdk' || spec.startsWith('sdk/')) continue;
    if (!spec.startsWith('.') || !spec.endsWith('.js')) { problems.push(`${rel}: недопустимый импорт «${spec}»`); continue; }
    const target = path.resolve(path.dirname(file), spec);
    if (!target.startsWith(path.join(root, 'tgcloud') + path.sep)) problems.push(`${rel}: импорт за пределами tgcloud/ «${spec}»`);
    else if (!fs.existsSync(target)) problems.push(`${rel}: нет файла «${spec}»`);
  }
  if (/\bimport\s*\(/.test(code)) problems.push(`${rel}: динамический import() не используем`);
  for (const bad of ['Buffer', 'process', 'require', 'setTimeout', 'setInterval', '__dirname', 'URLSearchParams']) {
    if (new RegExp(`\\b${bad}\\b`).test(code.replace(/(['"`])(?:\\.|(?!\1).)*\1/g, ''))) problems.push(`${rel}: используется ${bad} — на платформе его может не быть`);
  }
}
// Обработчики и функции — плоские папки, имена по правилам платформы
for (const f of fs.readdirSync(path.join(root, 'tgcloud', 'endpoints'))) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*\.js$/.test(f)) problems.push(`tgcloud/endpoints/${f}: недопустимое имя`);
}

for (const page of fs.readdirSync(path.join(root, 'app')).filter((f) => f.endsWith('.html'))) {
  const html = fs.readFileSync(path.join(root, 'app', page), 'utf8');
  const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  scripts.forEach((s, i) => {
    try { new vm.Script(s, { filename: `${page}#script${i + 1}` }); } catch (e) { problems.push(`app/${page}: скрипт ${i + 1}: ${e.message}`); }
  });
}

if (problems.length) {
  console.error('Найдены проблемы:\n- ' + problems.join('\n- '));
  process.exit(1);
}
console.log(`Проверка кода: ${moduleFiles.length} модулей платформы и страницы приложения — без ошибок.`);
