'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT || 8000);
const HOST = '0.0.0.0';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'records.json');
const CSS = fs.readFileSync(path.join(__dirname, 'public', 'style.css'));

function loadRecords() {
  try {
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    console.error('Failed to read records:', err);
    return [];
  }
}
function saveRecords(records) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${DATA_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(records, null, 2), 'utf8');
  fs.renameSync(tmp, DATA_FILE);
}
const escapeHtml = value => String(value).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
const formatDate = iso => new Date(iso).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit' });
const cookieName = 'study_session';
const sessions = new Map();
function parseCookies(header) {
  return Object.fromEntries((header || '').split(';').map(s => s.trim()).filter(s => s.includes('=')).map(s => { const i=s.indexOf('='); return [s.slice(0,i), s.slice(i+1)]; }));
}
function getSession(req, res) {
  let token = parseCookies(req.headers.cookie)[cookieName];
  if (!token || !sessions.has(token)) {
    token = crypto.randomBytes(24).toString('hex');
    sessions.set(token, { csrf: crypto.randomBytes(24).toString('hex') });
    res.setHeader('Set-Cookie', `${cookieName}=${token}; HttpOnly; SameSite=Lax; Path=/`);
  }
  return sessions.get(token);
}
function send(res, status, body, type='text/html; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'self'; style-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" });
  res.end(body);
}
function redirect(res) { res.writeHead(303, { Location: '/' }); res.end(); }
function render(records, csrf, message='') {
  const minutes = records.reduce((sum, item) => sum + item.minutes, 0);
  const cards = records.length ? records.map(item => `
    <article class="entry">
      <div class="entry-head"><span class="tag">${escapeHtml(item.subject)}</span><time>${escapeHtml(formatDate(item.createdAt))}</time></div>
      <h3>${escapeHtml(item.title)}</h3>
      <p>${escapeHtml(item.note || 'メモなし')}</p>
      <div class="entry-foot"><span>${item.minutes} 分</span>
      <form method="post" action="/delete"><input type="hidden" name="id" value="${escapeHtml(item.id)}"><input type="hidden" name="csrf" value="${csrf}"><button class="delete" type="submit" aria-label="記録を削除">削除</button></form></div>
    </article>`).join('') : '<div class="empty">まだ記録がありません。最初の学習を追加しましょう。</div>';
  return `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>まなびログ | 学習記録</title><link rel="stylesheet" href="/style.css"></head><body>
  <main class="container"><header><div class="brand">MANABI LOG</div><h1>今日の学びを、<br>明日の自分へ。</h1><p class="lead">学習内容と時間を記録して、日々の積み重ねを見える化。</p></header>
  <section class="stats" aria-label="学習状況"><div><span class="stat-label">学習記録</span><strong>${records.length}</strong><span>件</span></div><div><span class="stat-label">合計学習時間</span><strong>${minutes}</strong><span>分</span></div></section>
  <section class="panel"><h2>学習を記録する</h2>${message ? `<p class="error" role="alert">${escapeHtml(message)}</p>` : ''}
  <form method="post" action="/add"><input type="hidden" name="csrf" value="${csrf}"><div class="form-grid"><label>科目・ジャンル<input name="subject" required maxlength="30" placeholder="例：Webプログラミング"></label><label>学習時間（分）<input name="minutes" required type="number" min="1" max="1440" placeholder="例：45"></label></div>
  <label>学習した内容<input name="title" required maxlength="80" placeholder="例：Node.jsのルーティングを学んだ"></label><label>ひとことメモ<textarea name="note" maxlength="500" rows="3" placeholder="わかったことや次回の目標"></textarea></label><button class="primary" type="submit">記録を追加する</button></form></section>
  <section class="history"><div class="section-heading"><h2>学習履歴</h2><span>新しい順</span></div><div class="entries">${cards}</div></section><footer>Node.js で動作するサーバーサイド Web アプリ</footer></main></body></html>`;
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', chunk => { data += chunk; if (Buffer.byteLength(data) > 10_000) { reject(new Error('送信データが大きすぎます')); req.destroy(); } });
    req.on('end', () => resolve(new URLSearchParams(data)));
    req.on('error', reject);
  });
}
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && url.pathname === '/style.css') return send(res, 200, CSS, 'text/css; charset=utf-8');
  if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, 'ok', 'text/plain; charset=utf-8');
  const session = getSession(req, res);
  if (req.method === 'GET' && url.pathname === '/') return send(res, 200, render(loadRecords().sort((a,b)=>b.createdAt.localeCompare(a.createdAt)), session.csrf));
  if (req.method === 'POST' && ['/add', '/delete'].includes(url.pathname)) {
    try {
      const data = await readBody(req);
      if (data.get('csrf') !== session.csrf) return send(res, 403, '不正なリクエストです', 'text/plain; charset=utf-8');
      const records = loadRecords();
      if (url.pathname === '/add') {
        const subject = String(data.get('subject') || '').trim();
        const title = String(data.get('title') || '').trim();
        const note = String(data.get('note') || '').trim();
        const minutes = Number(data.get('minutes'));
        if (!subject || subject.length > 30 || !title || title.length > 80 || note.length > 500 || !Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
          return send(res, 400, render(records, session.csrf, '入力内容を確認してください。'));
        }
        records.push({ id: crypto.randomUUID(), subject, title, note, minutes, createdAt: new Date().toISOString() });
      } else {
        const index = records.findIndex(item => item.id === data.get('id'));
        if (index !== -1) records.splice(index, 1);
      }
      saveRecords(records);
      return redirect(res);
    } catch (err) {
      console.error(err);
      return send(res, 500, 'サーバーエラーが発生しました', 'text/plain; charset=utf-8');
    }
  }
  return send(res, 404, 'ページが見つかりません', 'text/plain; charset=utf-8');
});
server.listen(PORT, HOST, () => console.log(`Listening on http://localhost:${PORT}`));
