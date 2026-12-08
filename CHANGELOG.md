# Changelog — Somnia

Formato: [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) · Versionamento: SemVer com sufixo de fase.
O ciclo de versões reinicia em `v0.1.0-alpha` com a reorganização em hub + módulo Mitos (o pacote anterior era o "Somnia 1.0 VPS").

## [0.2.0-alpha] — 2026-12-08

### Adicionado
- **Comunidade em tempo real** (`src/comunidade.js`, `public/hub/modules/comunidade.js`): chat por SSE na Praça Geral, em uma sala por mito e nas salas privadas das guildas, com presença, histórico paginado e atalho **Conversar sobre este mito** na Biblioteca.
- **Moderação**: denúncias com motivo, ocultação automática após 3 denunciantes distintos, fila 🛡️ agrupada por mensagem, ocultar/reexibir/apagar (admin e dono da guilda), silenciar por tempo (admin), auditoria de todas as decisões.
- **Videochamada WebRTC** nas salas de guilda (malha P2P, até 6 pessoas), com microfone e câmera desligáveis; o servidor só repassa a sinalização e emite credenciais **TURN** temporárias (HMAC, padrão coturn).
- **LGPD na Comunidade**: termos e consentimento explícito versionado, exportação e eliminação das próprias mensagens, revogação, retenção de 180 dias e nenhuma mensagem enviada à IA.
- `deploy/setup-vps.sh` instala e configura o **coturn** (STUN/TURN, TLS com o certificado do Let's Encrypt, bloqueio de relay para redes privadas, portas no UFW); opção `--sem-turn`.
- **Testes de navegador no CI**: `tests/e2e/hub.e2e.js` (Playwright) no novo job `navegador`, que agora é pré-requisito do deploy; inclui chamada de vídeo real entre dois navegadores. `make e2e`.
- `tests/comunidade.test.js`: 88 verificações.
- Acervo: **A Biquinha de Anchieta** (São Vicente), **A Cama de Anchieta** (Itanhaém) e **Hans Staden, o artilheiro da Bertioga** (Bertioga), com 10 fontes novas e 4 personagens (José de Anchieta, Os viajantes da Biquinha, Hans Staden, Cunhambebe). Total: 19 mitos e 29 personagens.
- Textos da Comunidade nos 5 idiomas do seletor.

### Alterado
- `src/mitos.js` expõe `catalog` para outros módulos.
- Ajuda do hub descreve a Comunidade e a privacidade do chat e do vídeo.

### Conhecido / próximo ciclo
- Malha P2P serve a grupos pequenos; para salas maiores será preciso um SFU.
- A videochamada só fica disponível nas guildas por padrão (`RTC_SALAS=todas` libera nas salas públicas).
- O login continua acontecendo no Museu (app clássico); um login nativo no hub fica para a próxima versão.

## [0.1.0-alpha] — 2026-11-18

### Adicionado
- **Hub estilo macOS** (`public/hub/`): área de trabalho com papel de parede animado (Monte Serrat ao crepúsculo), barra de menus, dock com ampliação, ícones 3D **estilo Pixar** com rosto, piscar, olhos que seguem o ponteiro, "respiração", *squash & stretch* e efeito gelatina; janelas arrastáveis, redimensionáveis, minimizáveis e maximizáveis, com posição lembrada; **clique duplo no fundo fecha a janela ativa**; Esc fecha.
- **Boas-vindas com 3 portais**: Biblioteca, Personagens (cartas) e Jogos.
- **Biblioteca de Mitos**: 16 lendas de Santos e da Baixada Santista em **cards ilustrados estilo HQ** (ilustrações SVG procedurais com retícula, balão e legenda), filtros por tipo, busca, ordenação, **linha do tempo** e leitura em painéis de quadrinho com personagens vinculados e fontes (primárias/secundárias).
- **Cartas RPG de 25 personagens** vinculados aos mitos: retrato ilustrado, classe, raridade, 5 atributos lúdicos, habilidade; verso com biografia e mitos.
- **Flashcards em 4 quadrantes** seguindo a especificação acadêmica e simbólica (cabeçalho; B síntese processual com 4 etapas, ícones semânticos e ponto crítico; C apoio cognitivo; D fluxograma literal × simbólico; E pontos-chave, referências e glossário). Frente com pergunta-gatilho, repetição espaçada (caixas de Leitner, local), impressão do infográfico e **geração por IA** para curadores (`src/prompts/flashcard-mitos.md`).
- **Jogos**: Duelo de Cartas (estilo trunfo com os personagens), Quiz dos Mitos (gerado do acervo) e atalho para a Loja existente.
- **Grafo** mito ↔ personagem com física simples e arrastar e soltar; curadores criam vínculos soltando um personagem sobre um mito.
- **Agenda** com datas dos mitos ("neste dia") e notas por dia guardadas só no navegador.
- **Seletor de idiomas com bandeiras** (mandarim, espanhol, inglês, hindi, português): interface por dicionário estático e **conteúdo por IA contextual** (`POST /api/i18n`) com cache em SQLite; sem chave de IA, mantém o original e avisa.
- **Guia Lume**: mascote vaga-lume animado, arrastável, com silenciar; responde com IA restrita ao acervo público (`POST /api/mitos/guia`) ou por busca local.
- **Museu 3D** (app anterior) aberto em janela interna e em `/app`.
- **API de Mitos**: `GET /api/mitos` (público), `PUT/DELETE /api/mitos/item` (admin e historiador verificado publicam; membros propõem como pendente), `POST /api/mitos/flashcard`.
- **Homologação** em `/teste/`: `BASE_PATH`, `COOKIE_NAME`, reescrita de URLs no HTML e `public/base.js`; `noindex`.
- **Infra**: Dockerfile endurecido (usuário `node`, rootfs somente leitura, sem capabilities, healthcheck), `docker-compose.yml` por ambiente, `deploy/setup-vps.sh` (Docker, Nginx, Certbot com checagem de DNS, UFW, `.env` e senha inicial do root, backup diário), `deploy/remote-deploy.sh` (rollback por imagem `:<ambiente>-previous`), `deploy/nginx-somnia.conf` (SSE sem buffer), GitHub Actions `deploy.yml` (testes → rsync/SSH → publicação) e `promover.yml` (teste → main).
- `tests/mitos.test.js`: 47 verificações (permissões, propostas, ocultar/restaurar semente, tradução, limites, homologação).
- `GET /versao` e versão/ambiente em `/api/auth/me`; `Makefile`.

### Alterado
- `/` agora abre o hub; o app clássico ficou em `/app` (links e login inalterados).
- HTML pode ser exibido em iframe da mesma origem (`X-Frame-Options: SAMEORIGIN`, `frame-ancestors 'self'`) para as janelas internas; demais respostas continuam `DENY`.
- Chamada à IA centralizada em `callAI()` com timeout de 90 s.
- `systemd` e o Nginx antigo foram movidos para `deploy/legado/`.

### Segurança e LGPD
- Só textos públicos do acervo vão à IA (tradução, flashcards, guia); sonhos e pareceres nunca passam por esses serviços.
- Limites por IP/usuário para tradução (`I18N_PER_HOUR`), guia (`GUIA_PER_HOUR`) e propostas; limpeza profunda e limite de tamanho nos itens.

### Conhecido / próximo ciclo
- Chat em tempo real e videochamada (WebRTC/TURN) estão como esqueleto na janela Comunidade.
- Interface sem teste automatizado de navegador no CI (verificada manualmente com Playwright nesta entrega).
- A página `lendasnm.htm` do Novo Milênio bloqueia leitura automatizada: o acervo foi montado com fontes secundárias e primárias listadas em cada mito e deve ser conferido com o site.
- Atributos das cartas são design de jogo, não dados históricos.
