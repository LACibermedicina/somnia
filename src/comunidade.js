'use strict';
/* Somnia — módulo Comunidade (v0.2.0-alpha): chat em tempo real, moderação, LGPD e sinalização WebRTC.
   Salas:
     geral            todos os usuários logados
     mito:<id>        uma sala por mito publicado do acervo
     guilda:<id>      só membros da guilda (coleção "groups" do app clássico) e o admin
   Rotas (todas exigem login; escrita exige o cabeçalho X-Requested-With: somnia, como o resto da API):
     GET    /api/stream/chat?room=           SSE da sala: hello (cid), msg, del, hide, unhide, presence, rtc-*
     GET    /api/chat/rooms                  salas acessíveis, consentimento, mute, se é moderador, vídeo
     GET    /api/chat/msgs?room=&before=     histórico (80 por página)
     POST   /api/chat/consent {aceito:true}  registra o consentimento (versão CONSENT_VER); DELETE revoga
     POST   /api/chat/send {room,text}       envia (consentimento, sem mute, limite por minuto)
     DELETE /api/chat/msg?id=                autor apaga a própria; moderador apaga qualquer uma da sala
     POST   /api/chat/report {id,motivo,nota} denúncia; CHAT_AUTOHIDE denúncias distintas ocultam a mensagem
     GET    /api/chat/reports                fila de moderação (admin; dono da guilda vê as da guilda)
     POST   /api/chat/mod {acao,...}         ocultar/reexibir/resolver (moderador da sala); silenciar/liberar (admin)
     GET    /api/chat/export                 portabilidade (LGPD art. 18, V): todas as minhas mensagens
     DELETE /api/chat/mine                   eliminação (LGPD art. 18, VI): apaga todas as minhas mensagens
     POST   /api/rtc/join {room,cid}         entra na chamada da sala (malha P2P, até RTC_MAX pessoas); devolve ICE/TURN
     POST   /api/rtc/signal {cid,to,kind,data} repassa offer/answer/ice a outro participante da mesma chamada
     POST   /api/rtc/leave {cid}             sai da chamada
   Privacidade: mensagens nunca vão à IA; vídeo e áudio trafegam entre navegadores (DTLS-SRTP) ou pelo TURN,
   nunca passam pelo servidor do Somnia e não são gravados. */
const crypto = require('crypto');

const CONSENT_VER = 1;
const MOTIVOS = ['ofensa', 'assedio', 'spam', 'dados_pessoais', 'conteudo_improprio', 'outro'];
const SIGNAL_KINDS = ['offer', 'answer', 'ice'];

module.exports = function install(k) {
  const { db, getDoc, deny, jbody, json, limit, bcast, audit, catalog, ENV } = k;
  const RET_DAYS = Math.max(1, +ENV.CHAT_RETENTION_DAYS || 180);
  const AUTOHIDE = Math.max(1, +ENV.CHAT_AUTOHIDE || 3);
  const PER_MIN = Math.max(1, +ENV.CHAT_PER_MIN || 15);
  const RTC_ON = ENV.RTC_ENABLED !== 'false';
  const RTC_ALL = ENV.RTC_SALAS === 'todas';
  const RTC_MAX = Math.min(12, Math.max(2, +ENV.RTC_MAX || 6));
  const TURN_TTL = Math.max(600, +ENV.TURN_TTL || 6 * 3600);

  db.exec(`CREATE TABLE IF NOT EXISTS chat(id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL, u TEXT NOT NULL, name TEXT NOT NULL, text TEXT NOT NULL, ts INTEGER NOT NULL, hidden INTEGER NOT NULL DEFAULT 0, why TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS chat_room ON chat(room, id);
CREATE INDEX IF NOT EXISTS chat_user ON chat(u);
CREATE TABLE IF NOT EXISTS chat_reports(id INTEGER PRIMARY KEY AUTOINCREMENT, msg INTEGER NOT NULL, room TEXT NOT NULL, by TEXT NOT NULL, motivo TEXT NOT NULL, nota TEXT NOT NULL DEFAULT '', ts INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'aberta', UNIQUE(msg, by));
CREATE TABLE IF NOT EXISTS chat_consent(u TEXT PRIMARY KEY, ver INTEGER NOT NULL, ts INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS chat_mutes(u TEXT PRIMARY KEY, until INTEGER NOT NULL, by TEXT NOT NULL, motivo TEXT NOT NULL DEFAULT '', ts INTEGER NOT NULL);`);
  const Q = {
    ins: db.prepare('INSERT INTO chat(room,u,name,text,ts) VALUES(?,?,?,?,?)'),
    get: db.prepare('SELECT * FROM chat WHERE id=?'),
    page: db.prepare('SELECT * FROM chat WHERE room=? AND id<? AND (hidden=0 OR ?=1) ORDER BY id DESC LIMIT 80'),
    last: db.prepare('SELECT text,ts FROM chat WHERE u=? AND room=? ORDER BY id DESC LIMIT 1'),
    del: db.prepare('DELETE FROM chat WHERE id=?'),
    hide: db.prepare('UPDATE chat SET hidden=?, why=? WHERE id=?'),
    mine: db.prepare('SELECT id,room,text,ts,hidden FROM chat WHERE u=? ORDER BY id'),
    mineRooms: db.prepare('SELECT DISTINCT room FROM chat WHERE u=?'),
    delMine: db.prepare('DELETE FROM chat WHERE u=?'),
    rep: db.prepare('INSERT INTO chat_reports(msg,room,by,motivo,nota,ts) VALUES(?,?,?,?,?,?)'),
    repN: db.prepare("SELECT COUNT(DISTINCT by) AS n FROM chat_reports WHERE msg=? AND status='aberta'"),
    repOpen: db.prepare("SELECT r.id, r.msg, r.room, r.by, r.motivo, r.nota, r.ts, c.u AS autor, c.name AS autorNome, c.text, c.hidden FROM chat_reports r LEFT JOIN chat c ON c.id=r.msg WHERE r.status='aberta' ORDER BY r.id DESC LIMIT 200"),
    repResolve: db.prepare("UPDATE chat_reports SET status=? WHERE msg=? AND status='aberta'"),
    consent: db.prepare('SELECT ver,ts FROM chat_consent WHERE u=?'),
    consentPut: db.prepare('INSERT OR REPLACE INTO chat_consent(u,ver,ts) VALUES(?,?,?)'),
    consentDel: db.prepare('DELETE FROM chat_consent WHERE u=?'),
    mute: db.prepare('SELECT until,motivo FROM chat_mutes WHERE u=? AND until>?'),
    mutePut: db.prepare('INSERT OR REPLACE INTO chat_mutes(u,until,by,motivo,ts) VALUES(?,?,?,?,?)'),
    muteDel: db.prepare('DELETE FROM chat_mutes WHERE u=?')
  };

  /* retenção (LGPD art. 15 e 16): mensagens e denúncias resolvidas são apagadas após CHAT_RETENTION_DAYS */
  const purge = () => {
    const lim = Date.now() - RET_DAYS * 864e5;
    db.prepare('DELETE FROM chat WHERE ts<?').run(lim);
    db.prepare("DELETE FROM chat_reports WHERE ts<? AND status<>'aberta'").run(lim);
    db.prepare('DELETE FROM chat_reports WHERE msg NOT IN (SELECT id FROM chat)').run();
    db.prepare('DELETE FROM chat_mutes WHERE until<?').run(Date.now());
  };
  purge(); setInterval(purge, 36e5).unref();

  /* ---- salas e permissões ---- */
  const hasConsent = u => { const r = Q.consent.get(u.id); return !!r && r.ver >= CONSENT_VER };
  const mutedUntil = u => { const r = Q.mute.get(u.id, Date.now()); return r ? r.until : 0 };
  function room(u, id) {
    id = String(id || '');
    if (id === 'geral') return { id, kind: 'geral', title: 'Praça Geral', video: RTC_ON && (RTC_ALL || u.admin), mod: u.admin };
    let m = /^mito:([a-z0-9-]{3,60})$/.exec(id);
    if (m) { const it = catalog(null).mitos.find(x => x.id === m[1]); if (!it) deny(404, 'Sala inexistente.'); return { id, kind: 'mito', title: it.titulo, video: RTC_ON && (RTC_ALL || u.admin), mod: u.admin } }
    m = /^guilda:([A-Za-z0-9_\-:.]{1,80})$/.exec(id);
    if (m) {
      const g = getDoc('groups', m[1]); if (!g) deny(404, 'Sala inexistente.');
      const member = (g.members || []).includes(u.id);
      if (!member && !u.admin) deny(403, 'Esta sala é só para membros da guilda.');
      return { id, kind: 'guilda', title: g.name || 'Guilda', video: RTC_ON, mod: u.admin || g.owner === u.id };
    }
    deny(404, 'Sala inexistente.');
  }
  function rooms(u) {
    const out = [room(u, 'geral')];
    for (const r of db.prepare("SELECT id, j FROM docs WHERE c='groups'").all()) {
      const g = JSON.parse(r.j); if (!(g.members || []).includes(u.id) && !u.admin) continue;
      out.push({ id: 'guilda:' + r.id, kind: 'guilda', title: g.name || 'Guilda', video: RTC_ON, mod: u.admin || g.owner === u.id });
    }
    for (const m of catalog(null).mitos) out.push({ id: 'mito:' + m.id, kind: 'mito', title: m.titulo, video: RTC_ON && (RTC_ALL || u.admin), mod: u.admin });
    return out.map(r => ({ ...r, online: online(r.id).length }));
  }
  const pub = (m, mod) => ({ id: m.id, u: m.u, name: m.name, text: m.hidden && !mod ? '' : m.text, ts: m.ts, hidden: !!m.hidden, why: mod ? m.why : undefined });

  /* ---- conexões SSE por sala ---- */
  const conns = new Map(); // cid -> {res, u, room, call, ts}
  const send = (c, ev, data) => { try { c.res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`) } catch (e) { } };
  const inRoom = id => [...conns.values()].filter(c => c.room === id);
  function online(id) { const seen = new Map(); for (const c of inRoom(id)) seen.set(c.u.id, c.u.name); return [...seen].map(([id, name]) => ({ id, name })) }
  /* entrega checando o acesso no momento (ex.: quem saiu da guilda deixa de receber) */
  function push(roomId, ev, data, filter) {
    for (const c of inRoom(roomId)) { if (filter && !filter(c)) continue; try { room(c.u, roomId) } catch (e) { continue } send(c, ev, typeof data === 'function' ? data(c) : data) }
  }
  const presence = id => push(id, 'presence', { online: online(id), call: inRoom(id).filter(c => c.call).map(c => ({ cid: c.cid, name: c.u.name })) });
  setInterval(() => { for (const c of conns.values()) try { c.res.write(': ping\n\n') } catch (e) { } }, 25e3).unref();

  function stream(req, res, u, url) {
    const r = room(u, url.searchParams.get('room'));
    if (conns.size >= (+ENV.CHAT_MAX_CONN || 2000)) deny(503, 'Comunidade lotada. Tente em instantes.');
    const mine = [...conns.values()].filter(c => c.u.id === u.id).sort((a, b) => a.ts - b.ts);
    while (mine.length >= 6) { const o = mine.shift(); try { o.res.end() } catch (e) { } }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const cid = crypto.randomBytes(12).toString('base64url'), c = { cid, res, u, room: r.id, call: false, ts: Date.now() };
    conns.set(cid, c); send(c, 'hello', { cid, room: r.id });
    presence(r.id);
    req.on('close', () => { if (!conns.has(cid)) return; conns.delete(cid); if (c.call) push(r.id, 'rtc-leave', { cid }, x => x.call); presence(r.id) });
  }

  /* ---- mensagens ---- */
  function clean(t) { return String(t || '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000B-\u001F\u007F​-‏‪-‮⁦-⁩]/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 1000) }
  function sendMsg(u, b) {
    if (u.status === 'suspenso') deny(403, 'Conta suspensa.');
    if (!hasConsent(u)) deny(428, 'Aceite os termos da Comunidade para participar.');
    const mu = mutedUntil(u); if (mu) deny(403, 'Você está silenciado até ' + new Date(mu).toLocaleString('pt-BR') + '.');
    const r = room(u, b.room), text = clean(b.text);
    if (!text) deny(400, 'Mensagem vazia.');
    limit('chat:' + u.id, PER_MIN, 6e4);
    const last = Q.last.get(u.id, r.id); if (last && last.text === text && Date.now() - last.ts < 30e3) deny(429, 'Mensagem repetida.');
    const ts = Date.now(), id = Number(Q.ins.run(r.id, u.id, u.name, text, ts).lastInsertRowid);
    const m = { id, u: u.id, name: u.name, text, ts, hidden: false };
    push(r.id, 'msg', m);
    return { ok: true, msg: m };
  }
  function delMsg(u, id) {
    const m = Q.get.get(+id || 0); if (!m) deny(404, 'Mensagem não encontrada.');
    let mod = false; try { mod = room(u, m.room).mod } catch (e) { }
    if (m.u !== u.id && !mod) deny(403, 'Sem permissão para apagar.');
    Q.del.run(m.id); Q.repResolve.run('apagada', m.id);
    if (m.u !== u.id) audit('chat:del', u.id, '', m.room + ' #' + m.id + ' de ' + m.u);
    push(m.room, 'del', { id: m.id });
    return { ok: true };
  }
  function report(u, b) {
    if (!hasConsent(u)) deny(428, 'Aceite os termos da Comunidade para participar.');
    const m = Q.get.get(+b.id || 0); if (!m) deny(404, 'Mensagem não encontrada.');
    room(u, m.room);
    if (m.u === u.id) deny(400, 'Você não pode denunciar a própria mensagem.');
    const motivo = MOTIVOS.includes(b.motivo) ? b.motivo : 'outro';
    limit('rep:' + u.id, 20, 36e5);
    try { Q.rep.run(m.id, m.room, u.id, motivo, clean(b.nota).slice(0, 300), Date.now()) } catch (e) { deny(409, 'Você já denunciou esta mensagem.') }
    audit('chat:report', u.id, '', m.room + ' #' + m.id + ' ' + motivo);
    let hidden = !!m.hidden;
    if (!hidden && Q.repN.get(m.id).n >= AUTOHIDE) { Q.hide.run(1, 'ocultada por ' + AUTOHIDE + ' denúncias', m.id); hidden = true; push(m.room, 'hide', c => ({ id: m.id, why: room(c.u, m.room).mod ? 'denúncias' : undefined })) }
    bcast('chat-reports');
    return { ok: true, hidden };
  }
  function reports(u) {
    const all = Q.repOpen.all();
    const rows = u.admin ? all : all.filter(r => { try { return room(u, r.room).mod } catch (e) { return false } });
    if (!u.admin && !rows.length && !rooms(u).some(r => r.mod)) deny(403, 'Somente moderadores.');
    /* agrupa por mensagem */
    const by = new Map();
    for (const r of rows) { const g = by.get(r.msg) || { msg: r.msg, room: r.room, autor: r.autor, autorNome: r.autorNome, text: r.text, hidden: !!r.hidden, ts: r.ts, motivos: {}, n: 0, notas: [] }; g.n++; g.motivos[r.motivo] = (g.motivos[r.motivo] || 0) + 1; if (r.nota) g.notas.push(r.nota); by.set(r.msg, g) }
    return { reports: [...by.values()].map(g => ({ ...g, muted: g.autor ? mutedUntil({ id: g.autor }) : 0 })) };
  }
  function moderate(u, b, ip) {
    const acao = String(b.acao || '');
    if (acao === 'mute' || acao === 'unmute') {
      if (!u.admin) deny(403, 'Somente o administrador silencia usuários.');
      const who = String(b.user || '').slice(0, 40); if (!who || who === 'root') deny(400, 'Usuário inválido.');
      if (acao === 'mute') { const min = Math.min(60 * 24 * 90, Math.max(5, Math.floor(+b.minutos || 60))); Q.mutePut.run(who, Date.now() + min * 6e4, u.id, clean(b.motivo).slice(0, 200), Date.now()); audit('chat:mute', u.id, ip, who + ' ' + min + 'min') }
      else { Q.muteDel.run(who); audit('chat:unmute', u.id, ip, who) }
      return { ok: true };
    }
    const m = Q.get.get(+b.id || 0); if (!m) deny(404, 'Mensagem não encontrada.');
    if (!room(u, m.room).mod) deny(403, 'Somente moderadores desta sala.');
    if (acao === 'hide') { Q.hide.run(1, clean(b.motivo).slice(0, 200) || 'ocultada pela moderação', m.id); Q.repResolve.run('procedente', m.id); push(m.room, 'hide', c => ({ id: m.id, why: room(c.u, m.room).mod ? 'moderação' : undefined })) }
    else if (acao === 'unhide') { Q.hide.run(0, '', m.id); Q.repResolve.run('improcedente', m.id); push(m.room, 'unhide', pub({ ...m, hidden: 0 }, false)) }
    else if (acao === 'resolve') Q.repResolve.run('improcedente', m.id);
    else deny(400, 'Ação inválida.');
    audit('chat:' + acao, u.id, ip, m.room + ' #' + m.id);
    bcast('chat-reports');
    return { ok: true };
  }

  /* ---- WebRTC: sinalização e credenciais TURN temporárias (coturn use-auth-secret) ---- */
  function iceServers(u) {
    const list = [], split = v => String(v || '').split(',').map(s => s.trim()).filter(Boolean);
    const stun = split(ENV.STUN_URLS); if (stun.length) list.push({ urls: stun });
    const turn = split(ENV.TURN_URLS);
    if (turn.length && ENV.TURN_SECRET) {
      const username = Math.floor(Date.now() / 1000 + TURN_TTL) + ':' + u.id;
      list.push({ urls: turn, username, credential: crypto.createHmac('sha1', ENV.TURN_SECRET).update(username).digest('base64') });
    }
    return list;
  }
  function connOf(u, cid) { const c = conns.get(String(cid || '')); if (!c || c.u.id !== u.id) deny(409, 'Conexão expirada: reabra a sala.'); return c }
  function rtcJoin(u, b) {
    if (!RTC_ON) deny(503, 'Videochamada desativada neste servidor.');
    if (!hasConsent(u)) deny(428, 'Aceite os termos da Comunidade para participar.');
    if (mutedUntil(u)) deny(403, 'Você está silenciado e não pode entrar em chamadas.');
    const c = connOf(u, b.cid), r = room(u, c.room);
    if (b.room && b.room !== c.room) deny(409, 'Conexão de outra sala.');
    if (!r.video) deny(403, 'Videochamada disponível só nas salas de guilda.');
    const peers = inRoom(r.id).filter(x => x.call && x.cid !== c.cid);
    if (!c.call && peers.length >= RTC_MAX) deny(409, 'Chamada cheia (máximo ' + RTC_MAX + ' pessoas).');
    limit('rtcj:' + u.id, 30, 36e5);
    c.call = true;
    push(r.id, 'rtc-join', { cid: c.cid, name: u.name }, x => x.call && x.cid !== c.cid);
    presence(r.id); audit('rtc:join', u.id, '', r.id);
    return { ok: true, peers: peers.map(x => ({ cid: x.cid, name: x.u.name })), ice: iceServers(u), max: RTC_MAX };
  }
  function rtcSignal(u, b) {
    const c = connOf(u, b.cid); if (!c.call) deny(409, 'Entre na chamada primeiro.');
    const to = conns.get(String(b.to || '')); if (!to || !to.call || to.room !== c.room) deny(404, 'Participante não está na chamada.');
    if (!SIGNAL_KINDS.includes(b.kind)) deny(400, 'Sinal inválido.');
    const data = b.data == null ? null : b.data, raw = JSON.stringify(data); if (raw.length > 20000) deny(413, 'Sinal grande demais.');
    limit('sig:' + u.id, 900, 6e4);
    send(to, 'rtc', { from: c.cid, name: u.name, kind: b.kind, data });
    return { ok: true };
  }
  function rtcLeave(u, b) { const c = connOf(u, b.cid); if (c.call) { c.call = false; push(c.room, 'rtc-leave', { cid: c.cid }, x => x.call); presence(c.room) } return { ok: true } }

  /* ---- rotas ---- */
  return async function route(req, res, url, ip, u) {
    const p = url.pathname, M = req.method;
    if (p === '/api/stream/chat' && M === 'GET') { stream(req, res, u, url); return true }
    if (!p.startsWith('/api/chat/') && !p.startsWith('/api/rtc/')) return false;
    if (p === '/api/chat/rooms' && M === 'GET') { const c = Q.consent.get(u.id); return json(res, 200, { consent: hasConsent(u), consentVer: CONSENT_VER, consentTs: c ? c.ts : 0, muted: mutedUntil(u), retentionDays: RET_DAYS, rtc: { enabled: RTC_ON, max: RTC_MAX }, mod: rooms(u).some(r => r.mod), rooms: rooms(u) }), true }
    if (p === '/api/chat/msgs' && M === 'GET') {
      const r = room(u, url.searchParams.get('room')), before = Math.max(0, Math.floor(+url.searchParams.get('before') || 0)) || Number.MAX_SAFE_INTEGER;
      return json(res, 200, { room: r, msgs: Q.page.all(r.id, before, r.mod ? 1 : 0).reverse().map(m => pub(m, r.mod)), online: online(r.id) }), true;
    }
    if (p === '/api/chat/consent') {
      if (M === 'POST') { const b = await jbody(req); if (b.aceito !== true) deny(400, 'Consentimento precisa ser explícito.'); Q.consentPut.run(u.id, CONSENT_VER, Date.now()); audit('chat:consent', u.id, ip, 'v' + CONSENT_VER); return json(res, 200, { ok: true }), true }
      if (M === 'DELETE') { Q.consentDel.run(u.id); for (const c of conns.values()) if (c.u.id === u.id) { if (c.call) push(c.room, 'rtc-leave', { cid: c.cid }, x => x.call); c.call = false } audit('chat:consent_revoked', u.id, ip); return json(res, 200, { ok: true }), true }
    }
    if (p === '/api/chat/send' && M === 'POST') return json(res, 200, sendMsg(u, await jbody(req))), true;
    if (p === '/api/chat/msg' && M === 'DELETE') return json(res, 200, delMsg(u, url.searchParams.get('id'))), true;
    if (p === '/api/chat/report' && M === 'POST') return json(res, 200, report(u, await jbody(req))), true;
    if (p === '/api/chat/reports' && M === 'GET') return json(res, 200, reports(u)), true;
    if (p === '/api/chat/mod' && M === 'POST') { limit('mod:' + u.id, 300, 36e5); return json(res, 200, moderate(u, await jbody(req), ip)), true }
    if (p === '/api/chat/export' && M === 'GET') { res.setHeader('Content-Disposition', 'attachment; filename="somnia-minhas-mensagens.json"'); return json(res, 200, { usuario: u.id, geradoEm: new Date().toISOString(), consentimento: Q.consent.get(u.id) || null, mensagens: Q.mine.all(u.id) }), true }
    if (p === '/api/chat/mine' && M === 'DELETE') {
      limit('erase:' + u.id, 5, 36e5);
      const rs = Q.mineRooms.all(u.id).map(r => r.room), ids = Q.mine.all(u.id).map(m => m.id);
      Q.delMine.run(u.id); db.prepare('DELETE FROM chat_reports WHERE by=? OR msg NOT IN (SELECT id FROM chat)').run(u.id);
      for (const r of rs) push(r, 'reload', {});
      audit('chat:erase', u.id, ip, ids.length + ' mensagens'); return json(res, 200, { ok: true, apagadas: ids.length }), true;
    }
    if (p === '/api/rtc/join' && M === 'POST') return json(res, 200, rtcJoin(u, await jbody(req))), true;
    if (p === '/api/rtc/signal' && M === 'POST') return json(res, 200, rtcSignal(u, await jbody(req))), true;
    if (p === '/api/rtc/leave' && M === 'POST') return json(res, 200, rtcLeave(u, await jbody(req))), true;
    deny(404, 'Rota não encontrada.');
  };
};
module.exports.CONSENT_VER = CONSENT_VER;
module.exports.MOTIVOS = MOTIVOS;
