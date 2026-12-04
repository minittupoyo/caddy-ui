// rootで起動し、データディレクトリの所有者を揃えてから非root(node)に降格してサーバーを起動する
import fs from 'node:fs';
import path from 'node:path';

const UID = 1000;
const GID = 1000;

if (process.getuid() === 0) {
  const dir = process.env.DATA_DIR || '/app/data';
  const chown = (p) => {
    fs.lchownSync(p, UID, GID);
    if (fs.lstatSync(p).isDirectory()) for (const f of fs.readdirSync(p)) chown(path.join(p, f));
  };
  fs.mkdirSync(dir, { recursive: true });
  chown(dir);
  process.initgroups(UID, GID);
  process.setgid(GID);
  process.setuid(UID);
}

await import('./server.js');
