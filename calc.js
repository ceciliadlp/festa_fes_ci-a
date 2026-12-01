// Contas da festa. Tudo em centavos.
const P = ['Felops', 'Febarros', 'Ciça'];
const PAYERS = ['todos', ...P];

// g: totais dos convidados que chegaram; rows: linhas da tabela expenses
function calc(g, rows) {
  const adv = rows.find(r => r.kind === 'adiantamento').amount;
  const cotaTotal = g.cota * 100; // R$25 por convidado que pagou R$60
  const items = rows.map(r => r.kind === 'cota' ? { ...r, amount: Math.max(0, cotaTotal - adv) } : r);
  const total = items.reduce((s, i) => s + i.amount, 0);
  const share = total / 3;
  const paid = { Felops: 0, Febarros: 0, 'Ciça': 0 }, final = { ...paid };
  for (const i of items) for (const p of P) {
    const part = i.payer === 'todos' ? i.amount / 3 : i.payer === p ? i.amount : 0;
    paid[p] += part;
    if (i.kind === 'cota') final[p] += part;
  }
  const net = P.map(p => ({ p, v: paid[p] - share }));
  const debt = net.filter(n => n.v < -0.5).map(n => ({ p: n.p, v: -n.v }));
  const cred = net.filter(n => n.v > 0.5).map(n => ({ p: n.p, v: n.v }));
  const transfers = [];
  for (const d of debt) for (const c of cred) {
    const x = Math.min(d.v, c.v);
    if (x > 0.5) { transfers.push({ from: d.p, to: c.p, amount: Math.round(x) }); d.v -= x; c.v -= x; }
  }
  const barRows = [{ label: 'Entradas na portaria', amount: g.door * 100 }];
  for (const i of items) if (i.kind !== 'extra') barRows.push({ label: i.descr, amount: i.amount });
  const round = o => Object.fromEntries(P.map(p => [p, Math.round(o[p])]));
  return {
    chegaram: g.chegaram, items, total: Math.round(total), share: Math.round(share),
    paid: round(paid), final: round(final), transfers,
    bar: { rows: barRows, total: barRows.reduce((s, r) => s + r.amount, 0) }
  };
}
module.exports = { P, PAYERS, calc };
