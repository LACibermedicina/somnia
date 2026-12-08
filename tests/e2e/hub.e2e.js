// Teste de navegador (Playwright + Chromium) do hub e da Comunidade, inclusive videochamada WebRTC real
// entre dois navegadores com câmera e microfone simulados. Sobe o próprio servidor.
// Uso: node tests/e2e/hub.e2e.js        (CHROME_PATH=/caminho/do/chrome para usar um Chrome já instalado)
//      SCREENSHOTS=/pasta  grava capturas de tela de cada etapa
// Requer o pacote "playwright" (CI: npm i --no-save playwright && npx playwright install --with-deps chromium).
const { spawn } = require('child_process'), path = require('path'), fs = require('fs'), os = require('os');
let chromium; try { ({ chromium } = require('playwright')) } catch (e) { console.error('Pacote "playwright" ausente. Instale com: npm i --no-save playwright && npx playwright install chromium'); process.exit(2) }
let ok = 0, bad = 0; const T = (n, c) => { c ? ok++ : (bad++, console.log('FALHA:', n)) };
const PORT = +process.env.E2E_PORT || 3990, B = `http://127.0.0.1:${PORT}`, SHOTS = process.env.SCREENSHOTS;
const shot = async (pg, n) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await pg.screenshot({ path: path.join(SHOTS, n + '.png') }) } };

function up() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'somnia-e2e-'));
  const p = spawn(process.execPath, [path.join(__dirname, '..', '..', 'server.js')], { env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: dir, ROOT_PASSWORD: 'testroot-123456', ANTHROPIC_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise((res, rej) => { let t = ''; const on = d => { t += d; if (/ouvindo/.test(t)) res(p) }; p.stdout.on('data', on); p.stderr.on('data', on); setTimeout(() => rej(new Error('servidor não subiu: ' + t)), 8000) });
}
async function api(ctx, m, u, body) { const r = await ctx.request.fetch(B + u, { method: m, headers: { 'X-Requested-With': 'somnia', 'Content-Type': 'application/json' }, data: body === undefined ? undefined : JSON.stringify(body) }); let j = null; try { j = await r.json() } catch (e) { } return { s: r.status(), j } }
function watch(pg, errs) { pg.on('pageerror', e => errs.push(e.message)); pg.on('console', m => { if (m.type() === 'error' && !/favicon|fonts\.g|ERR_INTERNET|net::ERR|status of 40[13]/.test(m.text())) errs.push(m.text()) }) }

(async () => {
  const srv = await up();
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  try {
    /* ---------- visitante: hub e módulos ---------- */
    const errs = [], ctx = await browser.newContext({ viewport: { width: 1366, height: 860 }, locale: 'pt-BR' }), pg = await ctx.newPage(); watch(pg, errs);
    await pg.goto(B + '/');
    await pg.waitForFunction(() => window.HUB && HUB.data && document.querySelectorAll('#icons .dicon').length >= 9);
    T('hub carrega com ícones', (await pg.locator('#icons .dicon').count()) === 9);
    T('boas-vindas abre', await pg.locator('.win[data-win="boasvindas"]').isVisible());
    T('versão na barra', /v\d+\.\d+\.\d+/.test(await pg.locator('#ver').innerText()));
    await shot(pg, '01-hub');
    for (const m of ['biblioteca', 'personagens', 'flashcards', 'jogos', 'grafo', 'agenda', 'ajuda']) {
      await pg.evaluate(id => HUB.open(id), m);
      const w = pg.locator(`.win[data-win="${m}"]`); await w.waitFor();
      await pg.waitForTimeout(150);
      T(`módulo ${m} monta sem erro`, !(await w.locator('.wbody').innerText()).includes('Erro ao montar'));
    }
    await pg.evaluate(() => Object.keys(HUB.wins).forEach(id => HUB.close(id))); await pg.waitForTimeout(300);
    await pg.locator('#dock [data-open="biblioteca"]').click();
    const bib = pg.locator('.win[data-win="biblioteca"]'); await bib.waitFor();
    const cards = bib.locator('[data-mito], .hq, .card').first(); await cards.waitFor();
    T('biblioteca lista mitos', (await bib.locator('.wbody').innerText()).includes('Paquetá'));
    await pg.evaluate(() => HUB.open('biblioteca', 'ipupiara')); await pg.waitForTimeout(200);
    T('leitura do mito traz fontes', /Gândavo|GÂNDAVO/i.test(await bib.locator('.wbody').innerText()));
    for (const id of ['biquinha-anchieta', 'cama-anchieta', 'hans-staden-bertioga']) { await pg.evaluate(x => HUB.open('biblioteca', x), id); await pg.waitForTimeout(150); T('novo mito abre: ' + id, !(await bib.locator('.wbody').innerText()).includes('Erro ao montar') && (await bib.locator('.p-src li').count()) >= 3) }
    await pg.evaluate(() => HUB.open('flashcards', 'hans-staden-bertioga')); await pg.waitForTimeout(200);
    T('flashcard do novo mito monta', !(await pg.locator('.win[data-win="flashcards"] .wbody').innerText()).includes('Erro ao montar'));
    await pg.evaluate(() => HUB.close('flashcards')); await pg.evaluate(() => HUB.open('biblioteca', 'ipupiara')); await pg.waitForTimeout(150);
    const talk = bib.locator('[data-open="comunidade"]');
    T('botão "Conversar sobre este mito"', (await talk.count()) === 1);
    await shot(pg, '02-leitura');
    await talk.click();
    const com0 = pg.locator('.win[data-win="comunidade"]'); await com0.waitFor();
    T('visitante é convidado a entrar', (await com0.locator('.wbody').innerText()).includes('Entre'));
    await pg.locator('.flag[data-lang="en"]').click(); await pg.waitForTimeout(200);
    T('troca de idioma (interface)', (await pg.locator('#menubar').innerText()).includes('Library'));
    T('comunidade traduzida', (await com0.locator('.wbody').innerText()).includes('Sign in'));
    await pg.locator('.flag[data-lang="pt"]').click();
    const nWins = await pg.locator('.win').count();
    await pg.mouse.dblclick(6, 300); await pg.waitForTimeout(400);
    T('clique duplo no fundo fecha a janela ativa', (await pg.locator('.win').count()) === nWins - 1);
    T('sem erros de JS (visitante)', errs.length === 0); if (errs.length) console.log(errs);
    await ctx.close();

    /* ---------- celular ---------- */
    const mctx = await browser.newContext({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true }), mp = await mctx.newPage();
    await mp.goto(B + '/#biblioteca'); await mp.waitForSelector('.win[data-win="biblioteca"]');
    T('no celular a janela abre maximizada', await mp.locator('.win[data-win="biblioteca"]').evaluate(e => e.classList.contains('max')));
    await shot(mp, '03-celular'); await mctx.close();

    /* ---------- Comunidade: duas pessoas, chat em tempo real e vídeo ---------- */
    const eA = [], eB = [];
    const cA = await browser.newContext({ viewport: { width: 1280, height: 860 } }), cB = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    T('Alice registra', (await api(cA, 'POST', '/api/auth/register', { u: 'alice', name: 'Alice', p: 'senha-forte-alice' })).s === 200);
    T('Bob registra', (await api(cB, 'POST', '/api/auth/register', { u: 'bob', name: 'Bob', p: 'senha-forte-bob' })).s === 200);
    await api(cA, 'PUT', '/api/db?c=groups&id=g-e2e', { name: 'Guilda do Lume', theme: 'lendas', desc: 'e2e' });
    T('Bob entra na guilda', (await api(cB, 'PUT', '/api/db?c=groups&id=g-e2e', { name: 'Guilda do Lume', theme: 'lendas', desc: 'e2e', owner: 'alice', members: ['alice', 'bob'] })).s === 200);
    const pA = await cA.newPage(), pB = await cB.newPage(); watch(pA, eA); watch(pB, eB);
    for (const p of [pA, pB]) {
      await p.goto(B + '/#comunidade');
      const w = p.locator('.win[data-win="comunidade"]'); await w.locator('.com-terms').waitFor();
      T('termos exibidos antes de entrar', (await w.innerText()).includes('LGPD'));
      const btn = w.locator('.com-terms .btn'); T('aceitar começa desabilitado', await btn.isDisabled());
      await w.locator('.com-terms input[type=checkbox]').check(); await btn.click();
      await w.locator('.com-room').first().waitFor();
    }
    await shot(pA, '04-comunidade');
    for (const p of [pA, pB]) { await p.locator('.com-room[data-room="guilda:g-e2e"]').click(); await p.waitForFunction(() => HUB.comunidade.room === 'guilda:g-e2e' && HUB.comunidade.cid && document.querySelector('.com-head b')) }
    await pB.waitForFunction(() => HUB.comunidade.online.length === 2, null, { timeout: 5000 }).catch(() => { });
    T('presença: 2 online', await pB.evaluate(() => HUB.comunidade.online.length) === 2);
    await pA.locator('.com-send textarea').fill('Olá, Bob! A lenda do Ipupiara é de 1564.');
    await pA.keyboard.press('Enter');
    await pB.waitForSelector('.cmsg:has-text("Ipupiara é de 1564")', { timeout: 5000 }).catch(() => { });
    T('Bob recebe a mensagem em tempo real', (await pB.locator('.cmsg:has-text("Ipupiara é de 1564")').count()) === 1);
    { await pA.waitForSelector('.cmsg.me', { timeout: 4000 }).catch(() => { }); const n = await pA.locator('.cmsg.me').count(); T('mensagem própria alinhada à direita', n === 1); if (n !== 1) console.log('cmsg.me=', n, await pA.evaluate(() => [HUB.me, HUB.comunidade.msgs])) }
    /* XSS: o texto deve aparecer literal */
    await pB.locator('.com-send textarea').fill('<img src=x onerror="window.__xss=1">');
    await pB.keyboard.press('Enter'); await pA.waitForTimeout(600);
    T('HTML em mensagem é escapado', !(await pA.evaluate(() => window.__xss)) && (await pA.locator('.cmsg:has-text("<img")').count()) === 1);
    /* denúncia pelo menu */
    const row = pB.locator('.cmsg:has-text("Ipupiara é de 1564")'); await row.hover(); await row.locator('[data-act="rep"]').click();
    await row.locator('.cm-rep select').selectOption('spam'); await row.locator('.cm-rep .btn.bad').click();
    await pB.waitForSelector('.toast:has-text("Denúncia enviada")', { timeout: 3000 }).catch(() => { });
    T('denúncia pela interface', (await pB.locator('.toast:has-text("Denúncia enviada")').count()) >= 1);
    /* dona da guilda vê fila de moderação */
    await pA.locator('.win[data-win="comunidade"] [data-tab="mod"]').click();
    await pA.waitForSelector('.com-rep', { timeout: 4000 }).catch(() => { });
    T('dona da guilda vê a denúncia', (await pA.locator('.com-rep').count()) === 1);
    await pA.locator('.com-rep [data-m="resolve"]').click(); await pA.waitForSelector('.com-reps .empty', { timeout: 4000 }).catch(() => { });
    T('resolver esvazia a fila', (await pA.locator('.com-rep').count()) === 0);
    await pA.locator('.win[data-win="comunidade"] [data-tab="mod"]').click();
    await pA.locator('.com-room[data-room="guilda:g-e2e"]').waitFor();
    await pA.waitForFunction(() => HUB.comunidade.cid && document.querySelector('.com-vid'));

    /* vídeo: Alice entra, depois Bob; os dois devem conectar */
    for (const p of [pA, pB]) {
      await p.locator('.com-vid').click(); await p.locator('.com-ask .btn.good').click();
      await p.waitForFunction(() => HUB.comunidade.rtc && document.querySelector('.com-call.on .tile.local video').srcObject, null, { timeout: 8000 });
      await p.waitForTimeout(300);
    }
    const conn = p => p.waitForFunction(() => { const R = HUB.comunidade.rtc; if (!R) return false; const ps = [...R.peers.values()]; return ps.length === 1 && ps[0].pc.connectionState === 'connected' }, null, { timeout: 15000 }).then(() => true).catch(() => false);
    T('WebRTC conecta (Alice)', await conn(pA));
    T('WebRTC conecta (Bob)', await conn(pB));
    const vid = p => p.waitForFunction(() => { const v = document.querySelector('.com-call .tile:not(.local) video'); return v && v.srcObject && v.videoWidth > 0 && v.srcObject.getAudioTracks().length === 1 }, null, { timeout: 10000 }).then(() => true).catch(() => false);
    T('Bob vê e ouve a Alice (vídeo remoto com áudio)', await vid(pB));
    T('Alice vê o Bob', await vid(pA));
    T('presença mostra 2 na chamada', await pA.evaluate(() => HUB.comunidade.call.length) === 2);
    await shot(pA, '05-video');
    /* desligar câmera */
    await pA.locator('.com-call [data-c="cam"]').click();
    T('botão de câmera desliga a faixa de vídeo', await pA.evaluate(() => HUB.comunidade.rtc.stream.getVideoTracks()[0].enabled === false));
    /* Bob sai: Alice perde o quadro remoto */
    await pB.locator('.com-call [data-c="leave"]').click();
    await pA.waitForFunction(() => document.querySelectorAll('.com-call .tile').length === 1, null, { timeout: 5000 }).catch(() => { });
    T('saída remove o participante', await pA.locator('.com-call .tile').count() === 1);
    T('Bob liberou câmera e microfone', await pB.evaluate(() => !HUB.comunidade.rtc));
    /* fechar a janela encerra a chamada */
    await pA.locator('.win[data-win="comunidade"] .l-close').click(); await pA.waitForTimeout(400);
    T('fechar janela sai da chamada', await pA.evaluate(() => !HUB.comunidade.rtc && !HUB.comunidade.es));
    T('sem erros de JS (Alice)', eA.length === 0); if (eA.length) console.log(eA);
    T('sem erros de JS (Bob)', eB.length === 0); if (eB.length) console.log(eB);
    await cA.close(); await cB.close();
  } finally { await browser.close(); srv.kill() }
  console.log(`\n${ok} ok, ${bad} falhas`); process.exit(bad ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1) });
