const express = require('express');
const { Pool } = require('pg');
const crypto = require('crypto');
const app = express();
app.use(express.json());

const SECRET = process.env.SESSION_SECRET || 'troque-esta-chave';
const PASS = { owner: process.env.OWNER_PASSWORD, guard: process.env.GUARD_PASSWORD };
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });

const sig = r => crypto.createHmac('sha256', SECRET).update(r).digest('hex');
function roleOf(req) {
  const m = (req.headers.cookie || '').match(/(?:^|; )s=([^;]+)/);
  if (!m) return null;
  const [r, h] = m[1].split('.');
  if (!['owner', 'guard'].includes(r) || !h) return null;
  const e = sig(r);
  return h.length === e.length && crypto.timingSafeEqual(Buffer.from(h), Buffer.from(e)) ? r : null;
}
const need = (...roles) => (req, res, next) => {
  const r = roleOf(req);
  if (!r || !roles.includes(r)) return res.status(401).json({ error: 'Faça login novamente' });
  req.role = r; next();
};

app.post('/api/login', (req, res) => {
  const { role, password } = req.body || {};
  if (!PASS[role] || password !== PASS[role]) return res.status(401).json({ error: 'Senha incorreta' });
  res.setHeader('Set-Cookie', `s=${role}.${sig(role)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=172800`);
  res.json({ role });
});
app.post('/api/logout', (req, res) => {
  res.setHeader('Set-Cookie', 's=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0');
  res.json({ ok: true });
});
app.get('/api/me', (req, res) => res.json({ role: roleOf(req) }));

app.get('/api/guests', need('owner', 'guard'), async (req, res) => {
  const { rows } = await pool.query('select * from guests order by lower(name)');
  res.json(rows);
});
app.post('/api/guests', need('owner', 'guard'), async (req, res) => {
  if (req.role === 'owner') {
    const names = (req.body.names || []).map(n => String(n).trim()).filter(Boolean).slice(0, 500);
    for (const n of names) await pool.query('insert into guests(name, from_list, paid) values($1, true, 60)', [n]);
  } else {
    const n = String(req.body.name || '').trim();
    if (!n) return res.status(400).json({ error: 'Informe o nome' });
    const paid = req.body.paid === 60 ? 60 : 85;
    await pool.query('insert into guests(name, from_list, paid, arrived) values($1, false, $2, true)', [n, paid]);
  }
  res.json({ ok: true });
});
app.patch('/api/guests/:id', need('owner', 'guard'), async (req, res) => {
  const { arrived, paid, name } = req.body || {};
  const sets = [], v = [];
  if (typeof arrived === 'boolean') { v.push(arrived); sets.push(`arrived=$${v.length}`); }
  if (paid === 60 || paid === 85) { v.push(paid); sets.push(`paid=$${v.length}`); }
  if (req.role === 'owner' && name && String(name).trim()) { v.push(String(name).trim()); sets.push(`name=$${v.length}`); }
  if (!sets.length) return res.status(400).json({ error: 'Nada para alterar' });
  v.push(req.params.id);
  await pool.query(`update guests set ${sets.join(', ')} where id=$${v.length}`, v);
  res.json({ ok: true });
});
app.delete('/api/guests/:id', need('owner'), async (req, res) => {
  await pool.query('delete from guests where id=$1', [req.params.id]);
  res.json({ ok: true });
});

// Cada pessoa custa R$85 ao bar: quem paga R$60 deixa R$25 para os aniversariantes, quem paga R$85 deixa R$0.
app.get('/api/summary', need('owner'), async (req, res) => {
  const { rows: [s] } = await pool.query(`select
    count(*)::int as total,
    count(*) filter (where arrived)::int as chegaram,
    count(*) filter (where arrived and paid = 60)::int as pagam60,
    count(*) filter (where arrived and paid = 85)::int as pagam85,
    coalesce(sum(paid) filter (where arrived), 0)::int as arrecadado,
    coalesce(sum(85 - paid) filter (where arrived), 0)::int as cota from guests`);
  res.json({ ...s, adiantado: 1000, saldo: s.cota - 1000 });
});

app.use(express.static(__dirname + '/public'));
app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: 'Erro no servidor' }); });

pool.query(`create table if not exists guests (
  id serial primary key, name text not null, from_list boolean not null default true,
  arrived boolean not null default false, paid int not null default 60, created_at timestamptz default now())`)
  .then(() => app.listen(process.env.PORT || 3000, () => console.log('no ar')))
  .catch(e => { console.error(e); process.exit(1); });
