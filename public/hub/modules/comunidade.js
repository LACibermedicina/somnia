/* Comunidade: chat em tempo real por sala (Praça Geral, guildas e um canal por mito), moderação,
   privacidade (LGPD) e videochamada WebRTC em malha (P2P) com STUN/TURN entregues pelo servidor.
   Servidor: src/comunidade.js. Vídeo e áudio vão de navegador para navegador e não são gravados. */
(function () {
  const { E, $, $$ } = HUB;
  const t = k => HUB.t(k);
  const S = { uid: null, info: null, room: 'geral', msgs: [], es: null, cid: null, online: [], call: [], filter: '', tab: 'chat', more: false, w: null, rtc: null, busy: false };
  const MOTIVOS = ['ofensa', 'assedio', 'spam', 'dados_pessoais', 'conteudo_improprio', 'outro'];
  const fmt = ts => new Date(ts).toLocaleString({ pt: 'pt-BR', zh: 'zh-CN', hi: 'hi-IN', es: 'es', en: 'en-GB' }[HUB.lang] || 'pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const curRoom = () => (S.info && S.info.rooms.find(r => r.id === S.room)) || { id: S.room, title: S.room, kind: 'geral', video: false, mod: false };
  const err = e => HUB.toast(e.message || String(e), 4500);

  async function loadInfo() { S.info = await HUB.api('GET', '/api/chat/rooms') }

  /* ---------- conexão em tempo real ---------- */
  function disconnect() { if (S.es) { S.es.close(); S.es = null } S.cid = null }
  async function connect(room) {
    if (S.rtc) await leaveCall(true);
    disconnect(); S.room = room; S.msgs = []; S.more = false; S.online = []; S.call = [];
    try { const r = await HUB.api('GET', '/api/chat/msgs?room=' + encodeURIComponent(room)); S.msgs = r.msgs; S.more = r.msgs.length >= 80; S.online = r.online } catch (e) { err(e); if (room !== 'geral') return connect('geral') }
    const es = S.es = new EventSource(HUB.U('/api/stream/chat?room=' + encodeURIComponent(room)));
    const on = (ev, fn) => es.addEventListener(ev, e => { if (S.es !== es) return; let d = {}; try { d = JSON.parse(e.data) } catch (x) { } fn(d) });
    on('hello', d => { if (S.cid && S.rtc) { leaveCall(true); HUB.toast(t('c_reconnect')) } S.cid = d.cid });
    on('msg', d => { if (!S.msgs.some(m => m.id === d.id)) { S.msgs.push(d); paintMsgs(true); if (HUB.me && d.u !== HUB.me.id) HUB.beep('pop') } });
    on('del', d => { S.msgs = S.msgs.filter(m => m.id !== d.id); paintMsgs() });
    on('hide', d => { if (curRoom().mod) { const m = S.msgs.find(x => x.id === d.id); if (m) { m.hidden = true; m.why = d.why } } else S.msgs = S.msgs.filter(m => m.id !== d.id); paintMsgs() });
    on('unhide', d => { const m = S.msgs.find(x => x.id === d.id); if (m) Object.assign(m, d, { hidden: false }); else { S.msgs.push(d); S.msgs.sort((a, b) => a.id - b.id) } paintMsgs() });
    on('presence', d => { S.online = d.online || []; S.call = d.call || []; paintHead() });
    on('reload', () => reloadMsgs());
    on('rtc-join', d => rtcJoined(d));
    on('rtc', d => rtcSignal(d));
    on('rtc-leave', d => dropPeer(d.cid));
    paint();
  }
  async function reloadMsgs() { try { const r = await HUB.api('GET', '/api/chat/msgs?room=' + encodeURIComponent(S.room)); S.msgs = r.msgs; S.more = r.msgs.length >= 80; paintMsgs() } catch (e) { } }

  /* ---------- montagem ---------- */
  function render(w) {
    S.w = w;
    if (S.uid !== (HUB.me && HUB.me.id)) { if (S.rtc) leaveCall(true); disconnect(); S.uid = HUB.me && HUB.me.id; S.info = null; S.tab = 'chat' }
    if (!HUB.me) {
      w.body.innerHTML = `<div class="soon">${ART.icon('comunidade', 110)}<p data-i18n="c_login"></p><button class="btn" data-open="museu" data-i18n="login"></button></div>`;
      return;
    }
    if (!S.info) {
      w.body.innerHTML = `<div class="empty" data-i18n="loading"></div>`;
      if (!S.busy) { S.busy = true; loadInfo().then(() => { S.busy = false; if (S.info.consent) connect(w.arg && S.info.rooms.some(r => r.id === w.arg) ? w.arg : S.room); else HUB.render('comunidade') }).catch(e => { S.busy = false; w.body.innerHTML = `<div class="empty">${E(e.message)}</div>` }) }
      return;
    }
    if (!S.info.consent) return renderTerms(w);
    if (w.arg && w.arg !== S.room && S.info.rooms.some(r => r.id === w.arg)) { const a = w.arg; w.arg = undefined; connect(a); return }
    w.tools.innerHTML = `<button class="tbtn ${S.tab === 'priv' ? 'on' : ''}" data-tab="priv" data-i18n-title="c_privacy">🔒</button>` + (S.info.mod ? `<button class="tbtn ${S.tab === 'mod' ? 'on' : ''}" data-tab="mod" data-i18n-title="c_mod">🛡️</button>` : '');
    $$('[data-tab]', w.tools).forEach(b => b.onclick = () => { S.tab = S.tab === b.dataset.tab ? 'chat' : b.dataset.tab; HUB.render('comunidade') });
    w.body.innerHTML = `<div class="com">
      <aside class="com-rooms"><input class="search" data-i18n-ph="c_filter" value="${E(S.filter)}"><div class="com-list"></div></aside>
      <section class="com-main"></section></div>`;
    const f = $('.com-rooms input', w.body); f.oninput = () => { S.filter = f.value; paintRooms() };
    paintRooms();
    if (S.tab === 'mod') return renderMod(w);
    if (S.tab === 'priv') return renderPriv(w);
    $('.com-main', w.body).innerHTML = `<header class="com-head"></header><div class="com-call"></div>
      <div class="com-msgs" role="log" aria-live="polite"></div>
      ${S.info.muted > Date.now() ? `<p class="com-muted">🔇 ${E(t('c_muted'))} ${E(fmt(S.info.muted))}</p>` : `<form class="com-send"><textarea rows="2" maxlength="1000" data-i18n-ph="c_type"></textarea><button class="btn" data-i18n="send"></button></form>`}`;
    const fm = $('.com-send', w.body);
    if (fm) {
      const ta = $('textarea', fm);
      ta.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); fm.requestSubmit() } };
      fm.onsubmit = async e => { e.preventDefault(); const v = ta.value.trim(); if (!v) return; ta.disabled = true; try { const r = await HUB.api('POST', '/api/chat/send', { room: S.room, text: v }); ta.value = ''; if (!S.msgs.some(m => m.id === r.msg.id)) { S.msgs.push(r.msg); paintMsgs(true) } } catch (x) { err(x) } ta.disabled = false; ta.focus() };
    }
    if (S.rtc) $('.com-call', w.body).replaceWith(S.rtc.el);
    paintHead(); paintMsgs(true);
  }
  function renderTerms(w) {
    w.body.innerHTML = `<div class="com-terms"><div class="wl-head">${ART.icon('comunidade', 72)}<h2 data-i18n="c_terms_t"></h2></div>
      <ul>${[1, 2, 3, 4, 5, 6].map(i => `<li data-i18n="c_t${i}"></li>`).join('')}</ul>
      <p class="fine">${E(t('c_ret'))}: ${S.info.retentionDays} ${E(t('c_days'))}.</p>
      <label class="com-chk"><input type="checkbox"> <span data-i18n="c_accept_chk"></span></label>
      <button class="btn" disabled data-i18n="c_accept"></button></div>`;
    const cb = $('input', w.body), b = $('button', w.body);
    cb.onchange = () => { b.disabled = !cb.checked };
    b.onclick = async () => { try { await HUB.api('POST', '/api/chat/consent', { aceito: true }); await loadInfo(); connect(S.room) } catch (e) { err(e) } };
  }
  function paintRooms() {
    const w = S.w, el = w && $('.com-list', w.body); if (!el) return;
    const q = S.filter.toLowerCase(), rs = S.info.rooms.filter(r => !q || r.title.toLowerCase().includes(q));
    const sec = (k, lbl) => { const l = rs.filter(r => r.kind === k); return l.length ? `<h5>${E(t(lbl))}</h5>` + l.map(r => `<button class="com-room ${r.id === S.room ? 'on' : ''}" data-room="${E(r.id)}"><span class="${k === 'mito' ? 'tr' : ''}">${E(r.title)}</span>${r.video ? '<i title="vídeo">📹</i>' : ''}${r.online ? `<em>${r.online}</em>` : ''}</button>`).join('') : '' };
    el.innerHTML = sec('geral', 'c_general') + sec('guilda', 'c_guilds') + sec('mito', 'c_myths') + (!rs.some(r => r.kind === 'guilda') && !q ? `<p class="fine">${E(t('c_no_guild'))}</p>` : '');
    $$('[data-room]', el).forEach(b => b.onclick = () => { if (b.dataset.room !== S.room || S.tab !== 'chat') { S.tab = 'chat'; connect(b.dataset.room) } });
    HUB.trContent(el);
  }
  function paintHead() {
    const w = S.w, h = w && $('.com-head', w.body); if (!h) return;
    const r = curRoom(), inCall = S.call.length;
    h.innerHTML = `<div><b class="${r.kind === 'mito' ? 'tr' : ''}">${E(r.title)}</b><small>● ${S.online.length} ${E(t('c_online'))}${inCall ? ` · 📹 ${inCall} ${E(t('c_in_call'))}` : ''}</small></div>
      <span class="grow"></span>${r.kind === 'mito' ? `<button class="btn ghost" data-open="biblioteca" data-arg="${E(r.id.slice(5))}" data-i18n="read_more"></button>` : ''}
      ${r.video ? (S.rtc ? '' : `<button class="btn good com-vid">📹 <span data-i18n="c_join"></span></button>`) : (S.info.rtc.enabled ? `<span class="fine" data-i18n="c_video_guild"></span>` : '')}`;
    h.title = S.online.map(o => o.name).join(', ');
    const v = $('.com-vid', h); if (v) v.onclick = () => askCall();
    HUB.applyUI(h); HUB.trContent(h);
  }
  function msgHtml(m) {
    const me = HUB.me && m.u === HUB.me.id, mod = curRoom().mod;
    const acts = [me || mod ? `<button data-act="del" title="${E(t('c_delete'))}">🗑</button>` : '', !me ? `<button data-act="rep" title="${E(t('c_report'))}">⚑</button>` : '',
      mod && !me ? (m.hidden ? `<button data-act="unhide" title="${E(t('c_unhide'))}">👁</button>` : `<button data-act="hide" title="${E(t('c_hide'))}">🙈</button>`) : '',
      HUB.me.admin && !me && m.u !== 'root' ? `<button data-act="mute" title="${E(t('c_mute'))}">🔇</button>` : ''].join('');
    return `<div class="cmsg ${me ? 'me' : ''} ${m.hidden ? 'hidden' : ''}" data-id="${m.id}" data-u="${E(m.u)}"><div class="cm-top"><b>${E(m.name)}</b><time>${E(fmt(m.ts))}</time><span class="cm-acts">${acts}</span></div>
      ${m.hidden ? `<p class="cm-hid">${E(t('c_hidden'))}${m.why ? ' · ' + E(m.why) : ''}</p>` : ''}${m.text ? `<p>${E(m.text).replace(/\n/g, '<br>')}</p>` : ''}</div>`;
  }
  function paintMsgs(stick) {
    const w = S.w, el = w && $('.com-msgs', w.body); if (!el) return;
    const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    el.innerHTML = (S.more ? `<button class="btn ghost com-more" data-i18n="c_more"></button>` : '') + (S.msgs.length ? S.msgs.map(msgHtml).join('') : `<p class="empty" data-i18n="c_empty"></p>`);
    HUB.applyUI(el);
    const mb = $('.com-more', el); if (mb) mb.onclick = async () => { try { const r = await HUB.api('GET', `/api/chat/msgs?room=${encodeURIComponent(S.room)}&before=${S.msgs[0].id}`); S.msgs = r.msgs.concat(S.msgs); S.more = r.msgs.length >= 80; paintMsgs() } catch (e) { err(e) } };
    $$('[data-act]', el).forEach(b => b.onclick = () => act(b.dataset.act, b.closest('.cmsg')));
    if (stick || atEnd) el.scrollTop = el.scrollHeight;
  }
  async function act(a, row) {
    const id = +row.dataset.id;
    try {
      if (a === 'del') { if (!confirm(t('c_confirm_del'))) return; await HUB.api('DELETE', '/api/chat/msg?id=' + id) }
      else if (a === 'hide' || a === 'unhide') await HUB.api('POST', '/api/chat/mod', { acao: a, id });
      else if (a === 'mute') { await HUB.api('POST', '/api/chat/mod', { acao: 'mute', user: row.dataset.u, minutos: 60 * 24 }); HUB.toast(t('c_muted_ok')) }
      else if (a === 'rep') {
        if ($('.cm-rep', row)) return;
        const f = document.createElement('form'); f.className = 'cm-rep';
        f.innerHTML = `<select>${MOTIVOS.map(m => `<option value="${m}">${E(t('c_m_' + m))}</option>`).join('')}</select><input maxlength="300" placeholder="${E(t('c_note'))}"><button class="btn bad">${E(t('c_report'))}</button><button type="button" class="btn ghost">✕</button>`;
        row.appendChild(f); $('button[type=button]', f).onclick = () => f.remove();
        f.onsubmit = async e => { e.preventDefault(); try { await HUB.api('POST', '/api/chat/report', { id, motivo: $('select', f).value, nota: $('input', f).value }); HUB.toast(t('c_reported')); f.remove() } catch (x) { err(x) } };
      }
    } catch (e) { err(e) }
  }

  /* ---------- moderação ---------- */
  async function renderMod(w) {
    const box = $('.com-main', w.body); box.innerHTML = `<div class="com-pane"><h3>🛡️ <span data-i18n="c_mod"></span></h3><div class="com-reps"><p class="empty" data-i18n="loading"></p></div></div>`; HUB.applyUI(box);
    let r; try { r = await HUB.api('GET', '/api/chat/reports') } catch (e) { return err(e) }
    const el = $('.com-reps', box); if (!el) return;
    const title = id => (S.info.rooms.find(x => x.id === id) || { title: id }).title;
    el.innerHTML = r.reports.length ? r.reports.map(g => `<article class="com-rep" data-id="${g.msg}" data-u="${E(g.autor || '')}">
      <header><b>${E(g.autorNome || '—')}</b> · <span>${E(title(g.room))}</span> · <span class="pill">${g.n} ⚑</span>${g.hidden ? ` <span class="pill">${E(t('c_hidden'))}</span>` : ''}${g.muted ? ' <span class="pill">🔇</span>' : ''}</header>
      <blockquote>${E(g.text || '')}</blockquote>
      <p class="fine">${Object.entries(g.motivos).map(([k, n]) => `${E(t('c_m_' + k))} ×${n}`).join(' · ')}${g.notas.length ? ' — “' + g.notas.map(E).join('” “') + '”' : ''}</p>
      <div class="row">${g.hidden ? `<button class="btn ghost" data-m="unhide">${E(t('c_unhide'))}</button>` : `<button class="btn mid" data-m="hide">${E(t('c_hide'))}</button>`}
        <button class="btn ghost" data-m="resolve">${E(t('c_resolve'))}</button><button class="btn bad" data-m="del">${E(t('c_delete'))}</button>
        ${HUB.me.admin && g.autor && g.autor !== 'root' ? `<button class="btn ghost" data-m="mute" data-min="60">🔇 1h</button><button class="btn ghost" data-m="mute" data-min="1440">🔇 24h</button>${g.muted ? `<button class="btn ghost" data-m="unmute">🔊</button>` : ''}` : ''}</div></article>`).join('') : `<p class="empty" data-i18n="c_no_reports"></p>`;
    HUB.applyUI(el);
    $$('[data-m]', el).forEach(b => b.onclick = async () => {
      const a = b.closest('.com-rep'), id = +a.dataset.id, m = b.dataset.m;
      try {
        if (m === 'del') await HUB.api('DELETE', '/api/chat/msg?id=' + id);
        else if (m === 'mute' || m === 'unmute') await HUB.api('POST', '/api/chat/mod', { acao: m, user: a.dataset.u, minutos: +b.dataset.min || 60 });
        else await HUB.api('POST', '/api/chat/mod', { acao: m, id });
        if (S.tab === 'mod') renderMod(w);
      } catch (e) { err(e) }
    });
  }

  /* ---------- privacidade (LGPD) ---------- */
  function renderPriv(w) {
    const box = $('.com-main', w.body);
    box.innerHTML = `<div class="com-pane"><h3>🔒 <span data-i18n="c_privacy"></span></h3>
      <ul>${[1, 2, 3, 4, 5, 6].map(i => `<li data-i18n="c_t${i}"></li>`).join('')}</ul>
      <p class="fine">${E(t('c_consent_on'))} ${E(fmt(S.info.consentTs))} · ${E(t('c_ret'))}: ${S.info.retentionDays} ${E(t('c_days'))}</p>
      <div class="row"><button class="btn" data-p="export">⬇️ <span data-i18n="c_export"></span></button><button class="btn bad" data-p="erase">🗑 <span data-i18n="c_erase"></span></button><button class="btn ghost" data-p="revoke" data-i18n="c_revoke"></button></div></div>`;
    HUB.applyUI(box);
    $$('[data-p]', box).forEach(b => b.onclick = async () => {
      try {
        if (b.dataset.p === 'export') {
          const j = await HUB.api('GET', '/api/chat/export'), a = document.createElement('a');
          a.href = URL.createObjectURL(new Blob([JSON.stringify(j, null, 2)], { type: 'application/json' })); a.download = 'somnia-minhas-mensagens.json'; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove() }, 1000);
        } else if (b.dataset.p === 'erase') { if (!confirm(t('c_confirm_erase'))) return; const r = await HUB.api('DELETE', '/api/chat/mine'); HUB.toast(`${r.apagadas} ✓`) }
        else { if (!confirm(t('c_confirm_revoke'))) return; if (S.rtc) await leaveCall(true); await HUB.api('DELETE', '/api/chat/consent'); disconnect(); S.tab = 'chat'; await loadInfo(); HUB.render('comunidade') }
      } catch (e) { err(e) }
    });
  }

  /* ---------- videochamada (malha WebRTC) ---------- */
  function askCall() {
    const h = $('.com-head', S.w.body); if (!h || $('.com-ask', S.w.body)) return;
    const d = document.createElement('div'); d.className = 'com-ask';
    d.innerHTML = `<p>📹 ${E(t('c_video_consent'))}</p><div class="row"><button class="btn good">${E(t('c_join'))}</button><button class="btn ghost">✕</button></div>`;
    h.after(d); $('.btn.ghost', d).onclick = () => d.remove(); $('.btn.good', d).onclick = () => { d.remove(); joinCall() };
  }
  function tile(id, name, local) {
    const d = document.createElement('figure'); d.className = 'tile' + (local ? ' local' : ''); d.dataset.cid = id;
    d.innerHTML = `<video autoplay playsinline ${local ? 'muted' : ''}></video><figcaption>${E(name)}</figcaption>`;
    S.rtc.grid.appendChild(d); return d;
  }
  async function joinCall() {
    if (S.rtc || !S.cid) return;
    if (!navigator.mediaDevices || !window.RTCPeerConnection) return err(new Error(t('c_no_media')));
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: { width: { ideal: 640 }, height: { ideal: 360 } } }) }
    catch (e) { try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }) } catch (x) { return err(new Error(t('c_no_media'))) } }
    const el = document.createElement('div'); el.className = 'com-call on';
    el.innerHTML = `<div class="grid"></div><div class="ctl"><button class="btn ghost" data-c="mic">🎙️</button><button class="btn ghost" data-c="cam">🎥</button><button class="btn bad" data-c="leave">${E(t('c_leave'))}</button></div>`;
    S.rtc = { el, grid: $('.grid', el), stream, peers: new Map(), ice: [], room: S.room };
    const me = tile('me', HUB.me.name + ' (' + t('you') + ')', true); $('video', me).srcObject = stream;
    $$('[data-c]', el).forEach(b => b.onclick = () => {
      if (b.dataset.c === 'leave') return leaveCall();
      const kind = b.dataset.c === 'mic' ? 'audio' : 'video', tr = stream.getTracks().filter(x => x.kind === kind); if (!tr.length) return;
      const on = !tr[0].enabled; tr.forEach(x => x.enabled = on); b.classList.toggle('off', !on);
    });
    const cur = $('.com-call', S.w.body); if (cur) cur.replaceWith(el);
    try {
      const r = await HUB.api('POST', '/api/rtc/join', { room: S.room, cid: S.cid });
      S.rtc.ice = r.ice;
      for (const p of r.peers) await makePeer(p.cid, p.name, true);
      paintHead(); HUB.beep('open');
    } catch (e) { err(e); leaveCall(true) }
  }
  async function makePeer(cid, name, initiator) {
    const R = S.rtc; if (!R || R.peers.has(cid)) return R && R.peers.get(cid);
    const pc = new RTCPeerConnection({ iceServers: R.ice }), P = { pc, name, q: [], el: tile(cid, name) };
    R.peers.set(cid, P);
    R.stream.getTracks().forEach(tr => pc.addTrack(tr, R.stream));
    pc.onicecandidate = e => { if (e.candidate) sig(cid, 'ice', e.candidate.toJSON ? e.candidate.toJSON() : e.candidate) };
    pc.ontrack = e => { const v = $('video', P.el); if (v.srcObject !== e.streams[0]) v.srcObject = e.streams[0] };
    pc.onconnectionstatechange = () => { P.el.dataset.state = pc.connectionState; if (pc.connectionState === 'failed') dropPeer(cid) };
    if (initiator) { const o = await pc.createOffer(); await pc.setLocalDescription(o); sig(cid, 'offer', { type: o.type, sdp: o.sdp }) }
    return P;
  }
  function sig(to, kind, data) { if (S.rtc && S.cid) HUB.api('POST', '/api/rtc/signal', { cid: S.cid, to, kind, data }).catch(() => { }) }
  function rtcJoined(d) { if (S.rtc) HUB.toast('📹 ' + d.name) }
  async function rtcSignal(d) {
    const R = S.rtc; if (!R) return;
    try {
      if (d.kind === 'offer') { const P = await makePeer(d.from, d.name, false); await P.pc.setRemoteDescription(d.data); const a = await P.pc.createAnswer(); await P.pc.setLocalDescription(a); sig(d.from, 'answer', { type: a.type, sdp: a.sdp }); flush(P) }
      else if (d.kind === 'answer') { const P = R.peers.get(d.from); if (P) { await P.pc.setRemoteDescription(d.data); flush(P) } }
      else if (d.kind === 'ice') { const P = R.peers.get(d.from); if (!P) return; if (P.pc.remoteDescription) await P.pc.addIceCandidate(d.data); else P.q.push(d.data) }
    } catch (e) { console.warn('[rtc]', e) }
  }
  function flush(P) { const q = P.q; P.q = []; q.forEach(c => P.pc.addIceCandidate(c).catch(() => { })) }
  function dropPeer(cid) { const R = S.rtc; if (!R) return; const P = R.peers.get(cid); if (!P) return; try { P.pc.close() } catch (e) { } P.el.remove(); R.peers.delete(cid) }
  async function leaveCall(silent) {
    const R = S.rtc; if (!R) return; S.rtc = null;
    for (const cid of [...R.peers.keys()]) { const P = R.peers.get(cid); try { P.pc.close() } catch (e) { } }
    R.stream.getTracks().forEach(tr => tr.stop());
    if (S.cid) HUB.api('POST', '/api/rtc/leave', { cid: S.cid }).catch(() => { });
    const x = document.createElement('div'); x.className = 'com-call'; R.el.replaceWith(x);
    if (!silent) HUB.beep('close'); paintHead();
  }
  HUB.comunidade = S; /* exposto para diagnóstico e testes de navegador */

  function paint() { if (HUB.wins.comunidade) HUB.render('comunidade') }
  HUB.mod('comunidade', {
    title: 'comunidade', w: 1000, h: 680, render,
    destroy() { if (S.rtc) leaveCall(true); disconnect(); S.info = null; S.w = null }
  });
  /* login/logout feito no Museu: ao mudar o usuário, remonta a janela */
  let lastUid = null; setInterval(() => { const id = HUB.me && HUB.me.id; if (id !== lastUid) { lastUid = id; paint() } }, 1500);
})();
