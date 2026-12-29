# Pautas: grava a reunião e devolve o que ficou combinado

App web para iPhone (e computador). Você deixa o iPhone na mesa, ele grava, e no fim saem **resumo, pautas, decisões, demandas** (com responsável e prazo, quando foram ditos) e **pendências**.

Avise as pessoas da reunião de que ela está sendo gravada.

## Como usar

1. **Gravar** no começo, **Parar** no fim. Deixe a **tela ligada**, o app **aberto** e o **Não Perturbe** ligado.
2. **Gerar pauta e demandas**. Pode fechar o app: ela fica pronta no servidor.
3. **Compartilhar** por WhatsApp ou e-mail, ou baixar a planilha de demandas.

**Reunião longa, ou se você vai usar o iPhone durante ela:** grave no app **Gravador** do iPhone, que continua quando você usa outro app (desde que ele não toque som). Depois compartilhe a gravação, escolha **Salvar em Arquivos** e, no Pautas, toque em **Enviar áudio pronto**. No iPhone 12 ou mais novo o Gravador também transcreve sozinho: dá para copiar o texto e usar **Colar transcrição**.

## O que acontece quando algo dá errado

| Situação | O que o app faz |
| --- | --- |
| Tela apagou, ligação, troca de app | O iOS corta o microfone de páginas web. O que já foi gravado está salvo; ao voltar, a gravação recomeça sozinha e o texto mostra o horário em que pode faltar som. |
| App fechou ou o iPhone reiniciou | Perde no máximo os últimos 4 segundos antes da queda. O resto é recuperado ao abrir o app. |
| Sem internet | Grava normalmente. O áudio espera no aparelho e segue quando a conexão voltar. |
| Servidor parou no meio | O envio continua do ponto em que estava, e a transcrição volta para a fila. |
| Microfone tampado | Aviso vermelho depois de 15 segundos de silêncio total. |

## Onde ficam os dados

- **Áudio:** no aparelho, até você apagar. No servidor, só até ser transcrito.
- **Texto e pautas:** no aparelho e no seu servidor.
- **Transcrição:** feita no próprio servidor (Whisper small). O áudio não vai para nenhuma empresa.
- **Pauta:** o texto da reunião vai para a API do Claude. A chave fica só no servidor, no `.env`, e nunca chega ao navegador.

## Publicar

Servidor com Docker e o Caddy em contêiner, na rede `proxy`.

1. No DNS, crie o registro **A** do endereço apontando para o servidor (na Cloudflare, em **Somente DNS**).
2. No servidor:
   ```bash
   git clone --branch app-reunioes --single-branch https://github.com/raysouzaa/raysouzaa.git ~/apps/pautas
   cd ~/apps/pautas/pautas-app
   ./servidor/publicar.sh reunioes.vyrasolutions.com.br
   ```
3. Veja a senha do app com `grep APP_SENHA .env`.
4. Crie uma chave em platform.claude.com, num *workspace* só para este app e com limite de gasto baixo, e guarde-a com `./servidor/chave.sh`.
5. No iPhone, abra o endereço no **Safari**, toque em **Compartilhar** e em **Adicionar à Tela de Início**.

Para atualizar: `git pull` e o mesmo `./servidor/publicar.sh …`. Ao mudar algo em `web/`, aumente o número em `sw.js`.

Trocar a `APP_SENHA` no `.env` (e rodar `docker compose up -d`) desconecta todos os aparelhos.

## Peças

- `web/`: o app. `gravador.js` grava, `deposito.js` guarda no aparelho, `nuvem.js` envia, `app.js` cuida das telas.
- `servidor/`: `servidor.py` (HTTP, banco SQLite e filas), `transcritor.py` (Whisper), `pauta.py` (Claude).

A transcrição leva mais ou menos metade do tempo do áudio, com 2 processadores. Numa reunião gravada pelo app ela anda junto com a reunião.
