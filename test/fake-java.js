#!/usr/bin/env node
// Stands in for Java: behaves like a Minecraft server, or like a Forge-style installer.
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
if (args.includes('--installServer')) {
  const v = /neoforge-(.+)-installer\.jar/.exec(args.join(' '))[1];
  const dir = `libraries/net/neoforged/neoforge/${v}`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'unix_args.txt'), '');
  console.log('The server installed successfully');
  process.exit(0);
}
let crashOnSave = false;
const say = (t) => console.log(`[12:00:00] [Server thread/INFO]: ${t}`);
fs.writeFileSync('args.json', JSON.stringify(args));
say('Starting minecraft server version 1.21.1');
setTimeout(() => say('Done (1.234s)! For help, type "help"'), 50);
require('node:readline').createInterface({ input: process.stdin }).on('line', (l) => {
  if (l === 'stop') { say('Stopping server'); process.exit(0); }
  else if (l === 'crash') process.exit(1);
  else if (l === 'crash on save') crashOnSave = true;
  else if (l === 'save-all flush') { if (crashOnSave) process.exit(1); say('Saved the game'); }
  else if (l.startsWith('raw ')) say(l.slice(4));
  else say(`ran ${l}`);
});
