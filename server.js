// Content Agent: plans 30 posts/month, writes captions, makes images, auto-publishes to Instagram + Facebook
import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import Fastify from 'fastify';
import mysql from 'mysql2/promise';

const E = process.env;
const TZ = E.TZ_NAME || 'Asia/Kolkata';
const POSTS = Number(E.POSTS_PER_MONTH || 30);
const POST_TIME = E.POST_TIME || '19:00';
const PLATFORMS = (E.PLATFORMS || 'instagram,facebook').split(',').map(s => s.trim()).filter(Boolean);
const GRAPH = `https://graph.facebook.com/${E.META_API_VER || 'v23.0'}`;
const MEDIA = path.resolve('media');
const OAI = { Authorization: `Bearer ${E.OPENAI_API_KEY}`, 'Content-Type': 'application/json' };

const db = mysql.createPool({ host: E.DB_HOST, user: E.DB_USER, password: E.DB_PASS, database: E.DB_NAME, dateStrings: true });

// ---------- dates (all in local TZ, stored as 'YYYY-MM-DD HH:MM:SS') ----------
const nowLocal = (d = new Date()) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(d).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
};
const stamp = n => `${n.date} ${n.time}:00`;
const daysIn = ym => new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).getUTCDate();
const nextMonth = ym => { const [y, m] = ym.split('-').map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`; };

// ---------- OpenAI ----------
async function chatJSON(system, user) {
  const r = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST', headers: OAI,
    body: JSON.stringify({ model: E.OPENAI_MODEL || 'gpt-4.1', response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }] })
  }).then(r => r.json());
  if (r.error) throw new Error(r.error.message);
  return JSON.parse(r.choices[0].message.content);
}

async function makeImage(p) {
  const r = await fetch('https://api.openai.com/v1/images/generations', {
    method: 'POST', headers: OAI,
    body: JSON.stringify({
      model: E.IMAGE_MODEL || 'gpt-image-1', size: '1024x1024', output_format: 'jpeg', quality: E.IMAGE_QUALITY || 'medium',
      prompt: `${p.image_prompt}\nStyle: ${E.IMAGE_STYLE || 'clean, modern, eye-catching social media post'}. Brand: ${E.BRAND_NAME || ''}. Avoid long text in the image.`
    })
  }).then(r => r.json());
  if (r.error) throw new Error(r.error.message);
  const file = `post-${p.id}-${Date.now()}.jpg`;
  await fs.writeFile(path.join(MEDIA, file), Buffer.from(r.data[0].b64_json, 'base64'));
  await db.query('UPDATE posts SET image_file=? WHERE id=?', [file, p.id]);
  return file;
}

// ---------- monthly plan ----------
async function planMonth(month) {
  const n = nowLocal(), cur = n.date.slice(0, 7);
  let start = 1;
  if (month === cur) start = Number(n.date.slice(8)) + (n.time < POST_TIME ? 0 : 1);
  const days = []; for (let d = start; d <= daysIn(month); d++) days.push(d);
  const count = Math.min(POSTS, days.length);
  if (!count) return 0;
  const picks = Array.from({ length: count }, (_, i) => days[Math.floor(i * days.length / count)]);

  const plan = await chatJSON(
    `You are a social media content strategist and caption writer for Instagram and Facebook.
Brand: ${E.BRAND_NAME || 'our brand'}
About: ${E.BRAND_INFO || 'n/a'}
Audience: ${E.AUDIENCE || 'general Indian audience'}
Tone: ${E.TONE || 'friendly, confident, helpful'}
Caption language: ${E.CAPTION_LANG || 'mix of English and Hinglish'}`,
    `Create a content calendar of exactly ${count} posts for ${month}, one for each of these days: ${picks.join(', ')}.
- Mix formats: tips, offers, behind-the-scenes, customer questions, myths vs facts, testimonials-style (no fake names), festival/occasion posts for that month in India, engagement questions.
- No two posts on the same idea.
- caption: hook in the first line, 60-150 words, short lines, 1-3 emojis, clear call to action.
- hashtags: 8-15 relevant hashtags, one string.
- image_prompt: detailed visual description for an AI image (no logos, minimal text).
Return JSON: {"posts":[{"day":number,"topic":string,"caption":string,"hashtags":string,"image_prompt":string}]}`
  );

  const rows = (plan.posts || []).slice(0, count).map((p, i) => {
    const day = picks.includes(p.day) ? p.day : picks[i];
    return [month, `${month}-${String(day).padStart(2, '0')} ${POST_TIME}:00`, p.topic || '', p.caption || '', p.hashtags || '', p.image_prompt || ''];
  }).filter(r => r[3]);
  if (rows.length) await db.query('INSERT INTO posts (month, scheduled_at, topic, caption, hashtags, image_prompt) VALUES ?', [rows]);
  console.log(`Planned ${rows.length} posts for ${month}`);
  return rows.length;
}

// ---------- Meta publishing ----------
const graph = async (p, params, method = 'POST') => {
  const qs = new URLSearchParams({ ...params, access_token: E.META_TOKEN });
  const r = method === 'GET' ? await fetch(`${GRAPH}/${p}?${qs}`) : await fetch(`${GRAPH}/${p}`, { method, body: qs });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  return j;
};

const publishers = {
  facebook: async (url, caption) => (await graph(`${E.FB_PAGE_ID}/photos`, { url, caption })).post_id,
  instagram: async (url, caption) => {
    const { id } = await graph(`${E.IG_USER_ID}/media`, { image_url: url, caption });
    for (let i = 0; i < 10; i++) {
      const s = await graph(id, { fields: 'status_code' }, 'GET');
      if (s.status_code === 'FINISHED') break;
      if (s.status_code === 'ERROR') throw new Error('Instagram media processing failed');
      await new Promise(r => setTimeout(r, 3000));
    }
    return (await graph(`${E.IG_USER_ID}/media_publish`, { creation_id: id })).id;
  }
};

async function publish(p) {
  const done = JSON.parse(p.result || '{}');
  try {
    const file = p.image_file || await makeImage(p);
    const url = `https://${E.PUBLIC_HOST}/media/${file}`;
    const caption = `${p.caption}\n\n${p.hashtags || ''}`.trim().slice(0, 2200);
    for (const pf of PLATFORMS) {
      if (done[pf] || !publishers[pf]) continue;
      done[pf] = await publishers[pf](url, caption);
      await db.query('UPDATE posts SET result=? WHERE id=?', [JSON.stringify(done), p.id]);
    }
    await db.query("UPDATE posts SET status='posted', posted_at=?, error=NULL WHERE id=?", [stamp(nowLocal()), p.id]);
    console.log(`Posted #${p.id} ${p.topic}`);
  } catch (e) {
    console.error(`Post #${p.id} failed:`, e.message);
    await db.query("UPDATE posts SET status='failed', attempts=attempts+1, error=? WHERE id=?", [e.message.slice(0, 500), p.id]);
  }
}

// ---------- scheduler (every minute) ----------
let busy = false;
async function tick() {
  if (busy) return; busy = true;
  try {
    const n = nowLocal(), cur = n.date.slice(0, 7);
    const has = async m => (await db.query('SELECT 1 FROM posts WHERE month=? LIMIT 1', [m]))[0].length > 0;
    if (!await has(cur)) await planMonth(cur);
    if (Number(n.date.slice(8)) >= 25 && !await has(nextMonth(cur))) await planMonth(nextMonth(cur));

    // skip posts missed by >12h (server was down) instead of spamming them
    await db.query("UPDATE posts SET status='failed', attempts=99, error='missed' WHERE status='scheduled' AND scheduled_at < ?",
      [stamp(nowLocal(new Date(Date.now() - 12 * 3600e3)))]);

    const [due] = await db.query("SELECT * FROM posts WHERE status IN ('scheduled','failed') AND attempts < 3 AND scheduled_at <= ? ORDER BY scheduled_at LIMIT 3", [stamp(n)]);
    for (const p of due) await publish(p);

    // pre-make image for the next post within 24h so you can preview it
    const [[next]] = await db.query("SELECT * FROM posts WHERE status='scheduled' AND image_file IS NULL AND scheduled_at <= ? ORDER BY scheduled_at LIMIT 1",
      [stamp(nowLocal(new Date(Date.now() + 24 * 3600e3)))]);
    if (next) await makeImage(next).catch(e => console.error('Image:', e.message));
  } catch (e) { console.error('Tick:', e.message); }
  finally { busy = false; }
}

// ---------- server ----------
const app = Fastify({ logger: false });
const admin = (req, res) => { if (!E.ADMIN_KEY || req.headers['x-admin-key'] !== E.ADMIN_KEY) { res.code(401).send({ error: 'unauthorized' }); return false; } return true; };
const withUrl = p => ({ ...p, image_url: p.image_file ? `https://${E.PUBLIC_HOST}/media/${p.image_file}` : null });

app.get('/', async () => ({ ok: true }));

// public image hosting (Instagram/Facebook fetch images from here)
app.get('/media/:file', async (req, res) => {
  const f = req.params.file;
  if (!/^[\w.-]+\.jpg$/.test(f)) return res.code(404).send();
  try { res.type('image/jpeg').send(await fs.readFile(path.join(MEDIA, f))); } catch { res.code(404).send(); }
});

// list posts: GET /posts?month=2026-12   (header x-admin-key)
app.get('/posts', async (req, res) => {
  if (!admin(req, res)) return;
  const month = req.query.month || nowLocal().date.slice(0, 7);
  const [rows] = await db.query('SELECT * FROM posts WHERE month=? ORDER BY scheduled_at', [month]);
  return rows.map(withUrl);
});

// edit a post: PATCH /posts/12 {caption, hashtags, scheduled_at, image_prompt, status}
app.patch('/posts/:id', async (req, res) => {
  if (!admin(req, res)) return;
  const allowed = ['caption', 'hashtags', 'scheduled_at', 'image_prompt', 'status'];
  const set = Object.entries(req.body || {}).filter(([k]) => allowed.includes(k));
  if (!set.length) return res.code(400).send({ error: 'nothing to update' });
  if ('image_prompt' in (req.body || {})) set.push(['image_file', null]); // regenerate image
  await db.query(`UPDATE posts SET ${set.map(([k]) => `${k}=?`).join(', ')} WHERE id=? AND status<>'posted'`, [...set.map(([, v]) => v), req.params.id]);
  return { ok: true };
});

// re-plan a month (deletes its unposted posts): POST /plan {month:"2026-12"}
app.post('/plan', async (req, res) => {
  if (!admin(req, res)) return;
  const month = req.body?.month || nowLocal().date.slice(0, 7);
  await db.query("DELETE FROM posts WHERE month=? AND status<>'posted'", [month]);
  return { month, planned: await planMonth(month) };
});

await fs.mkdir(MEDIA, { recursive: true });
await app.listen({ port: Number(E.PORT || 5070), host: '0.0.0.0' });
console.log(`Content agent on :${E.PORT || 5070}`);
setInterval(tick, 60_000); tick();
