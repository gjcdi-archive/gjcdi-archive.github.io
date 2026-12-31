// Jurnallar arxivi: articles.json dagi maqolalarni jurnaldan olib, Google Scholar talabiga mos sahifalar yasaydi.
import { parse } from 'node-html-parser';
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';

const JOURNAL = process.env.JOURNAL || 'https://glob-journal.uz/index.php/gjcdi';
const SITE = process.env.SITE || 'https://gjcdi-archive.github.io';
const NAME = 'Global Journal of Cross-Disciplinary Innovations';
// "articles" — GJCDI maqolalari, "ajs" — Agento Journal of Science maqolalari
const J = {
  articles: { url: JOURNAL, name: NAME, dir: 'articles', key: '', pre: 'gjcdi-', brand: 'GJCDI Archive' },
  ajs: { url: process.env.AJS || 'https://agentojs.uz/index.php/ajs', name: 'Agento Journal of Science', dir: 'ajs', key: 'ajs-', pre: 'ajs-', brand: 'AgentoJS Archive' },
};
const jr = a => J[a.j || 'articles'];
const dirOf = a => `${jr(a).dir}/${a.id}`;
const OUT = 'site';
const conf = JSON.parse(await readFile('articles.json', 'utf8'));
const db = existsSync('data.json') ? JSON.parse(await readFile('data.json', 'utf8')) : {};
const refresh = new Set((conf.refresh || []).map(String));

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();
const get = async (u, opt = {}) => {
  for (let k = 0; ; k++) {
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(90000), headers: { 'User-Agent': 'GJCDI-archive/1.0 (+' + SITE + ')' }, ...opt });
      if (r.status < 500) return r;
      throw new Error('server ' + r.status);
    } catch (e) { if (k >= 3) throw e; await new Promise(z => setTimeout(z, 4000 * (k + 1))); }
  }
};
function lang(t) {
  if (/[а-яё]/i.test(t) && (t.match(/[а-яё]/gi).length > t.length / 4)) return /[ғқҳў]/i.test(t) ? 'uz' : 'ru';
  return /(^|\s)(va|uchun|bilan|bo.yicha|ushbu|maqolada|hamda|orqali)(\s|$)/i.test(t) || /(ning|lari|larida|lash|quvvati)(\s|$)/i.test(t) ? 'uz' : 'en';
}

async function load(jk, id) {
  const jn = J[jk], url = `${jn.url}/article/view/${id}`;
  const r = await get(url);
  if (r.status !== 200) throw new Error('jurnalda yo‘q (' + r.status + ')');
  const d = parse(await r.text());
  const all = n => d.querySelectorAll('meta').filter(m => (m.getAttribute('name') || '').toLowerCase() === n.toLowerCase()).map(m => clean(m.getAttribute('content'))).filter(Boolean);
  const one = n => all(n)[0] || '';
  const uz = n => d.querySelectorAll('meta').filter(m => (m.getAttribute('name') || '').toLowerCase() === n && /^uz/i.test(m.getAttribute('xml:lang') || '')).map(m => clean(m.getAttribute('content'))).filter(Boolean);
  const lic = [...all('DC.Rights'), ...d.querySelectorAll('a[rel=license]').map(a => a.getAttribute('href') || '')].find(x => /creativecommons\.org\/licenses\/by\/4\.0/i.test(x));
  // yangi maqolalarda litsenziya teg emas, sahifadagi matn ko‘rinishida turadi
  const txt = clean(d.querySelector('.item.copyright')?.textContent);
  const byText = /CC BY 4\.0|Creative Commons Attribution 4\.0/i.test(txt) && !/NonCommercial|NoDerivat|ShareAlike|BY-(NC|ND|SA)/i.test(txt);
  if (!lic && !byText) throw new Error('CC BY 4.0 litsenziyasi yo‘q, joylanmadi');
  const gal = d.querySelectorAll('a.obj_galley_link').map(a => ({ t: clean(a.text), h: new URL(a.getAttribute('href'), url).href }));
  const pdfUrl = one('citation_pdf_url') || (gal.find(g => /^pdf/i.test(g.t))?.h || '').replace('/article/view/', '/article/download/');
  if (!pdfUrl) throw new Error('PDF yo‘q');
  let doi = one('citation_doi') || (d.querySelector('.item.doi a')?.getAttribute('href') || '');
  const dg = gal.find(g => /^doi/i.test(g.t));
  if (!doi && dg) doi = (await get(dg.h, { redirect: 'manual' })).headers.get('location') || '';
  doi = (doi.match(/10\.\d{4,9}\/\S+/) || [''])[0];
  const p = await get(pdfUrl);
  const pdf = Buffer.from(await p.arrayBuffer());
  if (p.status !== 200 || pdf.subarray(0, 4).toString() !== '%PDF') throw new Error('"PDF" haqiqiy PDF emas');
  if (pdf.length > 5 * 1024 * 1024) throw new Error('PDF 5 MB dan katta, Scholar olmaydi');
  const box = d.querySelector('.item.abstract'); box?.querySelectorAll('h1,h2,h3,.label').forEach(e => e.remove());
  const abs = (jk === 'ajs' && uz('dc.description')[0]) || clean(box?.textContent) || one('DC.Description');
  if (!abs) throw new Error('annotatsiya yo‘q');
  const kw = (jk === 'ajs' && uz('citation_keywords').join(', ')) || d.querySelector('.item.keywords .value')?.textContent || all('citation_keywords').join(', ') || all('DC.Subject').join(', ');
  const refs = (d.querySelector('.item.references .value')?.querySelectorAll('p') || []).map(e => clean(e.textContent)).filter(Boolean);
  const title = one('citation_title'), authors = all('citation_author');
  if (!title || !authors.length) throw new Error('sarlavha yoki muallif yo‘q');
  const a = { id, url, title, authors, date: one('citation_date') || one('citation_publication_date'), vol: one('citation_volume'), iss: one('citation_issue'), first: one('citation_firstpage'), last: one('citation_lastpage'), issn: one('citation_issn'), doi, abs, kw: clean(kw).split(/\s*[,;]\s*/).filter(Boolean), refs, file: `${jn.pre}${id}.pdf` };
  if (jk !== 'articles') a.j = jk;
  a.lang = lang(title + ' ' + abs);
  await mkdir(`${OUT}/${dirOf(a)}`, { recursive: true });
  await writeFile(`${OUT}/${dirOf(a)}/${a.file}`, pdf);
  return a;
}

const CSS = `:root{color-scheme:light dark;--bg:#fbfaf7;--fg:#1d2733;--mut:#5a6675;--line:#d9d6cd;--acc:#12386b}
@media(prefers-color-scheme:dark){:root{--bg:#15191f;--fg:#e6e8eb;--mut:#a0aab6;--line:#333a44;--acc:#9cc2f5}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:18px/1.6 Georgia,"Times New Roman",serif}
header,main,footer{max-width:760px;margin:0 auto;padding:20px}header{border-bottom:1px solid var(--line);font-size:16px}a{color:var(--acc)}
h1{font-size:30px;line-height:1.25;margin:20px 0 10px;overflow-wrap:anywhere;text-wrap:balance}h2{font-size:20px;margin:32px 0 8px}
.au{font-size:19px;margin:0 0 6px}.mut,footer{color:var(--mut);font-size:16px}.pdf{display:inline-block;margin:14px 0;padding:10px 18px;border:2px solid var(--acc);text-decoration:none;font-weight:bold}
ul.list{list-style:none;padding:0}ul.list li{padding:14px 0;border-bottom:1px solid var(--line)}ol li{margin:6px 0;overflow-wrap:anywhere}footer{border-top:1px solid var(--line);margin-top:40px}`;
const page = (l, title, head, body, jn = J.articles) => `<!DOCTYPE html>
<html lang="${l}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
${head}<link rel="stylesheet" href="/style.css"></head><body>
<header><a href="/">${jn.brand}</a> · <a href="${jn.url}">${jn.name}</a></header>
<main>${body}</main>
<footer>Open-access archive of ${jn.name}. Articles are republished under <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>; the original version is on the journal website.</footer>
</body></html>
`;
const src = a => `${jr(a).name}, ${a.vol ? a.vol : ''}${a.iss ? `(${a.iss})` : ''}${a.first ? `, ${a.first}–${a.last || a.first}` : ''}, ${a.date.slice(0, 4)}`;
function article(a) {
  const base = `${SITE}/${dirOf(a)}/`, m = (n, v) => v ? `<meta name="${n}" content="${esc(v)}">\n` : '';
  const head = m('citation_title', a.title) + a.authors.map(x => m('citation_author', x)).join('') + m('citation_publication_date', a.date) + m('citation_journal_title', jr(a).name) + m('citation_issn', a.issn) +
    m('citation_volume', a.vol) + m('citation_issue', a.iss) + m('citation_firstpage', a.first) + m('citation_lastpage', a.last) + m('citation_doi', a.doi) + m('citation_language', a.lang) +
    a.kw.map(k => m('citation_keywords', k)).join('') + m('citation_abstract_html_url', base) + m('citation_pdf_url', base + a.file) + m('description', a.abs.slice(0, 300));
  const T = { uz: ['Annotatsiya', 'Kalit so‘zlar', 'Adabiyotlar', 'PDF’ni ochish', 'Asl nashr'], ru: ['Аннотация', 'Ключевые слова', 'Литература', 'Открыть PDF', 'Оригинал'], en: ['Abstract', 'Keywords', 'References', 'Open PDF', 'Original publication'] }[a.lang];
  return page(a.lang, a.title, head, `<h1>${esc(a.title)}</h1>
<p class="au">${a.authors.map(esc).join(', ')}</p>
<p class="mut">${esc(src(a))}${a.doi ? `<br>DOI: <a href="https://doi.org/${esc(a.doi)}">${esc(a.doi)}</a>` : ''}<br>${T[4]}: <a href="${esc(a.url)}">${esc(a.url)}</a></p>
<h2>${T[0]}</h2><p>${esc(a.abs)}</p>
<p><a class="pdf" href="${base}${a.file}">${T[3]}</a></p>
${a.kw.length ? `<h2>${T[1]}</h2><p>${a.kw.map(esc).join(', ')}</p>` : ''}${a.refs.length ? `<h2>${T[2]}</h2><ol>${a.refs.map(x => `<li>${esc(x.replace(/^\d+[.)]\s*/, ''))}</li>`).join('')}</ol>` : ''}`, jr(a));
}

let bad = 0;
const want = Object.keys(J).flatMap(jk => (conf[jk] || []).map(id => ({ jk, id, k: J[jk].key + id })));
for (const k of Object.keys(db)) if (!want.some(w => w.k === k)) { const a = db[k]; delete db[k]; await rm(`${OUT}/${dirOf(a)}`, { recursive: true, force: true }); console.log(k, 'olib tashlandi'); }
for (const { jk, id, k } of want) {
  if (db[k] && !refresh.has(k) && existsSync(`${OUT}/${dirOf(db[k])}/${db[k].file}`)) { console.log(k, 'bor'); continue; }
  try { db[k] = await load(jk, id); console.log(k, 'OK', db[k].lang, db[k].doi || 'DOI yo‘q', db[k].title.slice(0, 60)); }
  catch (e) { bad++; console.log(`::warning::${k}: ${e.message}`); }
}
const list = Object.values(db).sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
if (!list.length) throw new Error('Birorta maqola ham joylanmadi');
await mkdir(OUT, { recursive: true });
for (const a of list) await writeFile(`${OUT}/${dirOf(a)}/index.html`, article(a));
const shown = Object.keys(J).filter(jk => list.some(a => (a.j || 'articles') === jk));
const block = jk => {
  const L = list.filter(a => (a.j || 'articles') === jk), years = [...new Set(L.map(a => a.date.slice(0, 4)))];
  if (jk !== 'articles') L.sort((a, b) => b.date.slice(0, 4) - a.date.slice(0, 4) || b.vol - a.vol || b.iss - a.iss || a.first - b.first);
  return (shown.length > 1 ? `<h2 id="${jk}"><a href="${J[jk].url}">${J[jk].name}</a></h2>` : '') + years.map(y => `<h${shown.length > 1 ? 3 : 2}>${y}</h${shown.length > 1 ? 3 : 2}><ul class="list">${L.filter(a => a.date.startsWith(y)).map(a => `<li><a href="/${dirOf(a)}/">${esc(a.title)}</a><br><span class="mut">${a.authors.map(esc).join(', ')} · ${esc(src(a))} · <a href="/${dirOf(a)}/${a.file}">PDF</a></span></li>`).join('')}</ul>`).join('');
};
const names = shown.map(jk => `<a href="${J[jk].url}">${J[jk].name}</a>`).join(' and ');
await writeFile(`${OUT}/index.html`, page('en', `GJCDI Archive – ${NAME}`, `<meta name="description" content="Open-access archive of articles published in ${shown.map(jk => J[jk].name).join(' and ')}.">\n` + (conf.google || []).map(t => `<meta name="google-site-verification" content="${esc(t)}">\n`).join(''),
  `<h1>Article archive</h1><p>Full texts of articles published in ${names}, free to read and download.</p>` + shown.map(block).join('')));
await writeFile(`${OUT}/style.css`, CSS);
await writeFile(`${OUT}/robots.txt`, `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`);
await writeFile(`${OUT}/sitemap.xml`, `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${[`${SITE}/`, ...list.flatMap(a => [`${SITE}/${dirOf(a)}/`, `${SITE}/${dirOf(a)}/${a.file}`])].map(u => `<url><loc>${u}</loc></url>`).join('\n')}\n</urlset>\n`);
await writeFile('data.json', JSON.stringify(db, null, 1));
console.log(`Jami: ${list.length}, muammo: ${bad}`);
