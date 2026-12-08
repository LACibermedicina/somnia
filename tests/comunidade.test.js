// Testes do módulo Comunidade: chat em tempo real (SSE), moderação, LGPD e sinalização WebRTC/TURN.
// Uso: node tests/comunidade.test.js   (sobe o próprio servidor)
const { spawn } = require('child_process'), path = require('path'), fs = require('fs'), os = require('os'), crypto = require('crypto');
let ok = 0, bad = 0; const T = (n, c) => { c ? ok++ : (bad++, console.log('FALHA:', n)) };
const sleep = ms => new Promise(r => setTimeout(r, ms));
function up(port, env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'somnia-c-'));
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dir, ROOT_PASSWORD: 'testroot-123456', ANTHROPIC_API_KEY: '', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise((res, rej) => { let t = ''; const on = d => { t += d; if (/ouvindo/.test(t)) res({ p, dir }) }; p.stdout.on('data', on); p.stderr.on('data', on); setTimeout(() => rej(new Error('servidor não subiu: ' + t)), 8000) });
}
class Cl {
  constructor(base) { this.b = base; this.c = '' }
  async r(m, u, body, hdr) {
    const r = await fetch(this.b + u, { method: m, redirect: 'manual', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'somnia', cookie: this.c, ...(hdr || {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = r.headers.get('set-cookie'); if (sc) this.c = sc.split(';')[0];
    const txt = await r.text(); let j = null; try { j = JSON.parse(txt) } catch (e) { } return { s: r.status, j, txt, h: r.headers };
  }
  /* abre um SSE e acumula eventos {ev, data} */
  async sse(u) {
    const ac = new AbortController(), r = await fetch(this.b + u, { headers: { cookie: this.c }, signal: ac.signal });
    const s = { status: r.status, evs: [], close: () => ac.abort() };
    if (r.status !== 200) { s.body = await r.text(); return s }
    (async () => { const dec = new TextDecoder(); let buf = ''; try { for await (const ch of r.body) { buf += dec.decode(ch, { stream: true }); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const blk = buf.slice(0, i); buf = buf.slice(i + 2); const ev = (/^event: (.*)$/m.exec(blk) || [])[1], d = (/^data: (.*)$/m.exec(blk) || [])[1]; if (ev) s.evs.push({ ev, data: JSON.parse(d) }) } } } catch (e) { } })();
    s.wait = async (ev, pred, ms = 3000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const x = s.evs.find(e => e.ev === ev && (!pred || pred(e.data))); if (x) return x.data; await sleep(25) } return null };
    s.cid = (await s.wait('hello') || {}).cid;
    return s;
  }
}
(async () => {
  const TURN_SECRET = 'segredo-turn-de-teste';
  const A = await up(3993, { CHAT_PER_MIN: '8', TURN_URLS: 'turn:turn.exemplo:3478?transport=udp,turns:turn.exemplo:5349', TURN_SECRET, STUN_URLS: 'stun:turn.exemplo:3478', RTC_MAX: '3' }), B = 'http://127.0.0.1:3993';
  const streams = [];
  try {
    const anon = new Cl(B), root = new Cl(B), al = new Cl(B), bo = new Cl(B), ca = new Cl(B), di = new Cl(B), ev = new Cl(B);
    T('salas exigem login', (await anon.r('GET', '/api/chat/rooms')).s === 401);
    T('stream exige login', (await anon.r('GET', '/api/stream/chat?room=geral')).s === 401);
    await root.r('POST', '/api/auth/login', { u: 'root', p: 'testroot-123456' });
    for (const [c, u] of [[al, 'alice'], [bo, 'bob'], [ca, 'carla'], [di, 'davi'], [ev, 'eva']]) await c.r('POST', '/api/auth/register', { u, name: u[0].toUpperCase() + u.slice(1), p: 'senha-forte-' + u });

    let r = await al.r('GET', '/api/chat/rooms');
    T('lista salas: geral + mitos', r.s === 200 && r.j.rooms[0].id === 'geral' && r.j.rooms.filter(x => x.kind === 'mito').length >= 15);
    T('sem consentimento ainda', r.j.consent === false && r.j.retentionDays === 180);
    T('membro não é moderador', r.j.mod === false);
    T('vídeo fora de guilda desligado para membro', r.j.rooms.find(x => x.id === 'geral').video === false);
    T('enviar sem consentimento: 428', (await al.r('POST', '/api/chat/send', { room: 'geral', text: 'oi' })).s === 428);
    T('consentimento implícito recusado', (await al.r('POST', '/api/chat/consent', { aceito: 'sim' })).s === 400);
    T('consentimento exige cabeçalho CSRF', (await al.r('POST', '/api/chat/consent', { aceito: true }, { 'X-Requested-With': '' })).s === 403);
    for (const c of [al, bo, ca, di, root]) await c.r('POST', '/api/chat/consent', { aceito: true });
    T('consentimento registrado', (await al.r('GET', '/api/chat/rooms')).j.consent === true);

    T('sala inexistente 404', (await al.r('GET', '/api/chat/msgs?room=mito:nao-existe')).s === 404);
    T('sala com formato inválido 404', (await al.r('GET', '/api/chat/msgs?room=../etc')).s === 404);

    const sb = await bo.sse('/api/stream/chat?room=geral'); streams.push(sb);
    T('SSE abre com hello/cid', sb.status === 200 && typeof sb.cid === 'string' && sb.cid.length >= 16);
    const sa = await al.sse('/api/stream/chat?room=geral'); streams.push(sa);
    T('presença mostra Bob e Alice', !!(await sb.wait('presence', d => d.online.length === 2)));

    r = await al.r('POST', '/api/chat/send', { room: 'geral', text: '  Olá, Praça!\u0000‮  ' });
    T('envio ok com limpeza de controle/bidi', r.s === 200 && r.j.msg.text === 'Olá, Praça!');
    const m1 = r.j.msg.id;
    T('Bob recebe em tempo real', !!(await sb.wait('msg', d => d.id === m1 && d.name === 'Alice')));
    T('mensagem repetida bloqueada', (await al.r('POST', '/api/chat/send', { room: 'geral', text: 'Olá, Praça!' })).s === 429);
    T('mensagem vazia 400', (await al.r('POST', '/api/chat/send', { room: 'geral', text: '   ' })).s === 400);
    r = await al.r('POST', '/api/chat/send', { room: 'mito:ipupiara', text: 'x'.repeat(3000) });
    T('texto cortado em 1000', r.s === 200 && r.j.msg.text.length === 1000);
    T('sala de mito não vaza para a geral', !(await sb.wait('msg', d => d.id === r.j.msg.id, 300)));
    T('histórico da sala', (await bo.r('GET', '/api/chat/msgs?room=geral')).j.msgs.some(m => m.id === m1 && m.text === 'Olá, Praça!'));

    /* limite por minuto (8) */
    let lim = 0; for (let i = 0; i < 9; i++) { const x = await ca.r('POST', '/api/chat/send', { room: 'mito:ipupiara', text: 'flood ' + i }); if (x.s === 429) lim++ }
    T('limite por minuto', lim >= 1);

    /* apagar */
    r = await bo.r('POST', '/api/chat/send', { room: 'geral', text: 'mensagem do Bob' }); const mb = r.j.msg.id;
    T('Alice não apaga do Bob', (await al.r('DELETE', '/api/chat/msg?id=' + mb)).s === 403);
    T('Bob apaga a própria', (await bo.r('DELETE', '/api/chat/msg?id=' + mb)).s === 200);
    T('evento del chega', !!(await sa.wait('del', d => d.id === mb)));

    /* denúncias e ocultação automática (3 denunciantes) */
    r = await di.r('POST', '/api/chat/send', { room: 'geral', text: 'conteúdo ofensivo de teste' }); const md = r.j.msg.id;
    T('não denuncia a própria', (await di.r('POST', '/api/chat/report', { id: md, motivo: 'ofensa' })).s === 400);
    T('sem consentimento não denuncia', (await ev.r('POST', '/api/chat/report', { id: md, motivo: 'ofensa' })).s === 428);
    T('denúncia 1', (await al.r('POST', '/api/chat/report', { id: md, motivo: 'ofensa', nota: 'xingamento' })).j.hidden === false);
    T('denúncia duplicada 409', (await al.r('POST', '/api/chat/report', { id: md, motivo: 'spam' })).s === 409);
    T('membro não vê fila de moderação', (await al.r('GET', '/api/chat/reports')).s === 403);
    await bo.r('POST', '/api/chat/report', { id: md, motivo: 'assedio' });
    r = await ca.r('POST', '/api/chat/report', { id: md, motivo: 'motivo-inventado' });
    T('3ª denúncia oculta', r.s === 200 && r.j.hidden === true);
    T('evento hide sem motivo para membro', !!(await sa.wait('hide', d => d.id === md && d.why === undefined)));
    T('oculta some do histórico do membro', !(await al.r('GET', '/api/chat/msgs?room=geral')).j.msgs.some(m => m.id === md));
    r = await root.r('GET', '/api/chat/msgs?room=geral');
    T('admin vê oculta com motivo', r.j.msgs.some(m => m.id === md && m.hidden && /denúncias/.test(m.why)));
    r = await root.r('GET', '/api/chat/reports');
    const g = r.j.reports.find(x => x.msg === md);
    T('fila agrupa por mensagem', g && g.n === 3 && g.motivos.outro === 1 && g.autor === 'davi' && g.notas[0] === 'xingamento');
    T('membro não modera', (await al.r('POST', '/api/chat/mod', { acao: 'unhide', id: md })).s === 403);
    T('admin reexibe', (await root.r('POST', '/api/chat/mod', { acao: 'unhide', id: md })).s === 200);
    T('reexibida volta ao histórico', (await al.r('GET', '/api/chat/msgs?room=geral')).j.msgs.some(m => m.id === md));
    T('fila limpa após decisão', !(await root.r('GET', '/api/chat/reports')).j.reports.some(x => x.msg === md));
    T('ação inválida 400', (await root.r('POST', '/api/chat/mod', { acao: 'banir', id: md })).s === 400);

    /* silenciar */
    T('membro não silencia', (await al.r('POST', '/api/chat/mod', { acao: 'mute', user: 'davi', minutos: 30 })).s === 403);
    T('root não pode ser silenciado', (await root.r('POST', '/api/chat/mod', { acao: 'mute', user: 'root' })).s === 400);
    T('admin silencia Davi', (await root.r('POST', '/api/chat/mod', { acao: 'mute', user: 'davi', minutos: 30, motivo: 'reincidência' })).s === 200);
    T('silenciado não envia', (await di.r('POST', '/api/chat/send', { room: 'geral', text: 'oi de novo' })).s === 403);
    T('rooms informa mute', (await di.r('GET', '/api/chat/rooms')).j.muted > Date.now());
    await root.r('POST', '/api/chat/mod', { acao: 'unmute', user: 'davi' });
    T('liberado volta a enviar', (await di.r('POST', '/api/chat/send', { room: 'geral', text: 'voltei com calma' })).s === 200);
    T('auditoria registra moderação', (await root.r('GET', '/api/admin/stats')).j.audit.some(a => a.ev === 'chat:unmute'));

    /* guildas: acesso só para membros */
    T('Alice cria guilda', (await al.r('PUT', '/api/db?c=groups&id=g-lendas', { name: 'Caçadores de Lendas', theme: 'mistério', desc: 'teste' })).s === 200);
    const gm = await al.r('GET', '/api/db?c=groups'); const members = gm.j.find(x => x.id === 'g-lendas').members;
    T('Bob entra na guilda', (await bo.r('PUT', '/api/db?c=groups&id=g-lendas', { ...gm.j.find(x => x.id === 'g-lendas'), members: [...members, 'bob'] })).s === 200);
    T('Carla (não membro) é barrada', (await ca.r('GET', '/api/chat/msgs?room=guilda:g-lendas')).s === 403);
    T('Carla não abre stream da guilda', (await ca.sse('/api/stream/chat?room=guilda:g-lendas')).status === 403);
    T('Carla não envia na guilda', (await ca.r('POST', '/api/chat/send', { room: 'guilda:g-lendas', text: 'invasão' })).s === 403);
    r = await bo.r('GET', '/api/chat/rooms');
    T('guilda aparece para Bob com vídeo', r.j.rooms.some(x => x.id === 'guilda:g-lendas' && x.video === true && x.mod === false));
    T('dona da guilda é moderadora da sala', (await al.r('GET', '/api/chat/rooms')).j.rooms.find(x => x.id === 'guilda:g-lendas').mod === true);
    r = await bo.r('POST', '/api/chat/send', { room: 'guilda:g-lendas', text: 'reunião hoje?' }); const mg = r.j.msg.id;
    T('dona oculta mensagem na própria guilda', (await al.r('POST', '/api/chat/mod', { acao: 'hide', id: mg })).s === 200);
    T('dona não oculta na sala geral', (await al.r('POST', '/api/chat/mod', { acao: 'hide', id: m1 })).s === 403);
    T('dona não silencia (só admin)', (await al.r('POST', '/api/chat/mod', { acao: 'mute', user: 'bob' })).s === 403);

    /* WebRTC: sinalização */
    const ga = await al.sse('/api/stream/chat?room=guilda:g-lendas'), gb = await bo.sse('/api/stream/chat?room=guilda:g-lendas'); streams.push(ga, gb);
    T('vídeo na sala geral negado a membro', (await al.r('POST', '/api/rtc/join', { cid: sa.cid })).s === 403);
    T('cid de outro usuário recusado', (await al.r('POST', '/api/rtc/join', { cid: gb.cid })).s === 409);
    r = await al.r('POST', '/api/rtc/join', { room: 'guilda:g-lendas', cid: ga.cid });
    T('Alice entra na chamada (vazia)', r.s === 200 && r.j.peers.length === 0);
    const ice = r.j.ice, turn = ice.find(x => x.username);
    T('ICE traz STUN e TURN', ice.some(x => x.urls[0] === 'stun:turn.exemplo:3478') && turn && turn.urls.length === 2);
    T('credencial TURN = HMAC-SHA1(segredo, usuário)', turn && turn.credential === crypto.createHmac('sha1', TURN_SECRET).update(turn.username).digest('base64'));
    T('credencial TURN expira no futuro e cita o usuário', turn && +turn.username.split(':')[0] > Date.now() / 1000 + 3600 && turn.username.endsWith(':alice'));
    T('sinal antes de entrar recusado', (await bo.r('POST', '/api/rtc/signal', { cid: gb.cid, to: ga.cid, kind: 'offer', data: {} })).s === 409);
    r = await bo.r('POST', '/api/rtc/join', { room: 'guilda:g-lendas', cid: gb.cid });
    T('Bob entra e vê Alice', r.s === 200 && r.j.peers.length === 1 && r.j.peers[0].cid === ga.cid);
    T('Alice recebe rtc-join', !!(await ga.wait('rtc-join', d => d.cid === gb.cid && d.name === 'Bob')));
    T('Bob envia offer', (await bo.r('POST', '/api/rtc/signal', { cid: gb.cid, to: ga.cid, kind: 'offer', data: { type: 'offer', sdp: 'v=0' } })).s === 200);
    T('Alice recebe offer de Bob', !!(await ga.wait('rtc', d => d.from === gb.cid && d.kind === 'offer' && d.data.sdp === 'v=0')));
    T('tipo de sinal inválido', (await bo.r('POST', '/api/rtc/signal', { cid: gb.cid, to: ga.cid, kind: 'bye' })).s === 400);
    T('sinal grande demais', (await bo.r('POST', '/api/rtc/signal', { cid: gb.cid, to: ga.cid, kind: 'ice', data: 'x'.repeat(30000) })).s === 413);
    T('sinal para quem não está na chamada', (await bo.r('POST', '/api/rtc/signal', { cid: gb.cid, to: sa.cid, kind: 'ice', data: {} })).s === 404);
    T('presença lista a chamada', !!(await gb.wait('presence', d => d.call.length === 2)));
    /* limite RTC_MAX=3: root entra (admin acessa qualquer guilda), quarto é recusado */
    const gr = await root.sse('/api/stream/chat?room=guilda:g-lendas'); streams.push(gr);
    T('admin entra (3/3)', (await root.r('POST', '/api/rtc/join', { cid: gr.cid })).s === 200);
    await al.r('PUT', '/api/db?c=groups&id=g-lendas', { ...(await al.r('GET', '/api/db?c=groups')).j.find(x => x.id === 'g-lendas'), members: ['alice', 'bob', 'carla'] });
    const gc = await ca.sse('/api/stream/chat?room=guilda:g-lendas'); streams.push(gc);
    T('chamada cheia 409', (await ca.r('POST', '/api/rtc/join', { cid: gc.cid })).s === 409);
    T('Bob sai', (await bo.r('POST', '/api/rtc/leave', { cid: gb.cid })).s === 200);
    T('Alice recebe rtc-leave', !!(await ga.wait('rtc-leave', d => d.cid === gb.cid)));
    gr.close(); await sleep(150);
    T('fechar a conexão avisa saída da chamada', !!(await ga.wait('rtc-leave', d => d.cid === gr.cid)));
    T('Carla entra após vaga', (await ca.r('POST', '/api/rtc/join', { cid: gc.cid })).s === 200);

    /* LGPD: exportação, eliminação e revogação */
    r = await al.r('GET', '/api/chat/export');
    T('exportação traz minhas mensagens', r.s === 200 && r.j.usuario === 'alice' && r.j.mensagens.length >= 2 && r.j.consentimento.ver === 1 && /attachment/.test(r.h.get('content-disposition')));
    r = await al.r('DELETE', '/api/chat/mine');
    T('eliminação apaga tudo', r.s === 200 && r.j.apagadas >= 2 && (await al.r('GET', '/api/chat/export')).j.mensagens.length === 0);
    T('reload enviado às salas', !!(await sb.wait('reload')));
    T('revogar consentimento', (await al.r('DELETE', '/api/chat/consent')).s === 200 && (await al.r('GET', '/api/chat/rooms')).j.consent === false);
    T('revogação tira da chamada', !!(await gc.wait('rtc-leave', d => d.cid === ga.cid)));
    T('após revogar não envia', (await al.r('POST', '/api/chat/send', { room: 'geral', text: 'oi' })).s === 428);

    /* conta suspensa */
    await root.r('PUT', '/api/db?c=users&id=eva', { ...(await root.r('GET', '/api/db?c=users')).j.find(x => x.id === 'eva'), status: 'suspenso' });
    await ev.r('POST', '/api/chat/consent', { aceito: true });
    T('suspensa não envia', (await ev.r('POST', '/api/chat/send', { room: 'geral', text: 'oi' })).s === 403);
  } finally { streams.forEach(s => s.close && s.close()); A.p.kill() }

  /* videochamada desligada e homologação */
  const H = await up(3992, { RTC_ENABLED: 'false', BASE_PATH: '/teste', COOKIE_NAME: 'somnia_sid_teste' }), HB = 'http://127.0.0.1:3992';
  try {
    const c = new Cl(HB); await c.r('POST', '/teste/api/auth/login', { u: 'root', p: 'testroot-123456' });
    const r = await c.r('GET', '/teste/api/chat/rooms');
    T('rotas sob /teste', r.s === 200 && r.j.rtc.enabled === false && r.j.rooms.every(x => !x.video));
    const s = await c.sse('/teste/api/stream/chat?room=geral');
    await c.r('POST', '/teste/api/chat/consent', { aceito: true });
    T('stream sob /teste', s.status === 200 && !!s.cid);
    T('rtc desligado 503', (await c.r('POST', '/teste/api/rtc/join', { cid: s.cid })).s === 503);
    s.close();
  } finally { H.p.kill() }
  console.log(`\n${ok} ok, ${bad} falhas`); process.exit(bad ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1) });
