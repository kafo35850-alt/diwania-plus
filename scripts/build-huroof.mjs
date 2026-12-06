// Builds games/huroof.html from games-src/huroof (page + letter question bank).
import fs from 'node:fs';
const root = new URL('..', import.meta.url).pathname;
const page = fs.readFileSync(root + 'games-src/huroof/index.html', 'utf8');
const LS = String.fromCharCode(0x2028), PS = String.fromCharCode(0x2029);
const bank = fs.readFileSync(root + 'games-src/huroof/bank.json', 'utf8').trim()
  .split('<').join('\\u003c').split(LS).join('\\u2028').split(PS).join('\\u2029');
if (!page.includes('/*BANK*/{}')) throw new Error('bank slot missing');
fs.writeFileSync(root + 'games/huroof.html', page.replace('/*BANK*/{}', () => bank));
console.log('games/huroof.html', fs.statSync(root + 'games/huroof.html').size);
