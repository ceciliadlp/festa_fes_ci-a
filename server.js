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

const { PAYERS, calc } = require('./calc');
async function finance() {
  const { rows: [g] } = await pool.query(`select
    count(*) filter (where arrived)::int as chegaram,
    coalesce(sum(paid) filter (where arrived), 0)::int as door,
    coalesce(sum(85 - paid) filter (where arrived), 0)::int as cota from guests`);
  const { rows } = await pool.query('select * from expenses order by id');
  return calc(g, rows);
}
app.get('/api/finance', need('owner'), async (req, res) => res.json(await finance()));
app.get('/api/bar', need('owner', 'guard'), async (req, res) => res.json((await finance()).bar));
app.post('/api/expenses', need('owner'), async (req, res) => {
  const descr = String(req.body.descr || '').trim().slice(0, 80);
  const amount = Math.round(Number(req.body.amount));
  const payer = PAYERS.includes(req.body.payer) ? req.body.payer : null;
  if (!descr || !(amount > 0) || !payer) return res.status(400).json({ error: 'Preencha descrição, valor e quem pagou' });
  await pool.query("insert into expenses(descr, amount, payer, kind) values($1, $2, $3, 'extra')", [descr, amount, payer]);
  res.json({ ok: true });
});
app.patch('/api/expenses/:id', need('owner'), async (req, res) => {
  if (!PAYERS.includes(req.body.payer)) return res.status(400).json({ error: 'Pagador inválido' });
  await pool.query('update expenses set payer=$1 where id=$2', [req.body.payer, req.params.id]);
  res.json({ ok: true });
});
app.delete('/api/expenses/:id', need('owner'), async (req, res) => {
  await pool.query("delete from expenses where id=$1 and kind='extra'", [req.params.id]);
  res.json({ ok: true });
});

const fs = require('fs');
const home = fs.existsSync(__dirname + '/index.html') ? __dirname + '/index.html' : __dirname + '/public/index.html';
app.get('/', (req, res) => res.sendFile(home));
app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: 'Erro no servidor' }); });

pool.query(`create table if not exists guests (
  id serial primary key, name text not null, from_list boolean not null default true,
  arrived boolean not null default false, paid int not null default 60, created_at timestamptz default now())`)
  .then(() => pool.query(`create table if not exists expenses (
    id serial primary key, descr text not null, amount int not null default 0,
    payer text not null default 'todos', kind text not null default 'extra')`))
  .then(() => pool.query('select count(*)::int as n from expenses'))
  .then(async ({ rows: [{ n }] }) => {
    if (!n) await pool.query(`insert into expenses(descr, amount, kind) values
      ('Adiantamento (mínimo de 40 convidados)', 100000, 'adiantamento'),
      ('Alimentação', 115300, 'bar'), ('Taxa de limpeza', 35000, 'bar'),
      ('Cota final ao bar (no fim da festa)', 0, 'cota')`);
  })
  .then(() => app.listen(process.env.PORT || 3000, () => console.log('no ar')))
  .catch(e => { console.error(e); process.exit(1); });
