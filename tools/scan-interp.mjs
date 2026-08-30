import { readFileSync, readdirSync, statSync } from 'node:fs';
function walk(d, out) {
  for (const f of readdirSync(d)) {
    const p = d + '/' + f;
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith('.js')) out.push(p);
  }
  return out;
}
for (const file of walk('src', [])) {
  const s = readFileSync(file, 'utf8');
  const re = /\$\{([^}]*)\}/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(m[1])) console.log(file + '  →  ${' + m[1] + '}');
  }
}
