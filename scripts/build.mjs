import fs from 'fs';
import path from 'path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const WEB = ['index.html', 'style.css', 'app.js', 'engine.js', 'worker.js', 'aiworker.js', 'online.js'];

function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) copyTree(a, b);
    else if (e.name.endsWith('.js')) fs.copyFileSync(a, b);
  }
}

function build(out) {
  fs.mkdirSync(out, { recursive: true });
  for (const f of WEB) {
    let s = fs.readFileSync(path.join(root, 'web', f), 'utf8');
    if (f.endsWith('.js')) s = s.replaceAll("'../src/", "'./src/");
    fs.writeFileSync(path.join(out, f), s);
  }
  fs.rmSync(path.join(out, 'src'), { recursive: true, force: true });
  copyTree(path.join(root, 'src'), path.join(out, 'src'));
}

build(path.join(root, 'dist/web'));
build(path.join(root, 'dist/extension'));
console.log('built dist/web and dist/extension');
