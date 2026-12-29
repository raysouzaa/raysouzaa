# Pautas: grava a reunião e devolve o que ficou combinado

App web para iPhone (e computador). Você deixa o iPhone na mesa, ele grava, e no fim saem **resumo, pautas, decisões, demandas** (com responsável e prazo, quando foram ditos) e **pendências**.

Avise as pessoas da reunião de que ela está sendo gravada.

## Como usar

**Com a tela apagada (o caminho normal).** O iOS não deixa nenhuma página da web gravar com a tela apagada, nem com permissão do microfone, nem como atalho na Tela de Início. Quem grava é o app **Gravador**, que já vem no iPhone:

1. No **Gravador**, toque no botão vermelho. Pode apagar a tela. Não abra vídeo nem áudio em outro app: isso para a gravação.
2. No fim, pare, toque em **•••**, **Compartilhar** e **Salvar em Arquivos**.
3. No Pautas, toque em **Gravar com a tela apagada** e em **Enviar a gravação**. A pauta sai sozinha, em uma reunião só dela.

**No computador.** Abra o Pautas no navegador, toque em **Gravar** e permita o microfone. Pode usar outras janelas; só não feche a aba nem a tampa, e deixe na tomada. Numa chamada (WhatsApp, Meet), use o alto-falante: com fone, o microfone só ouve você. No iPhone, este mesmo botão só funciona com a tela ligada e o app aberto.

**Durante a gravação**, o quadro **Acontecendo agora** descreve o assunto do momento, o que já aconteceu e as demandas até ali. Ele começa cerca de um minuto depois do início e se atualiza a cada minuto. **Ao parar**, a pauta e o planejamento saem sozinhos: etapas em ordem, com responsável e prazo. O que não foi dito na reunião, mas falta para o plano funcionar, aparece marcado como **sugestão**.

Nos dois casos dá para fechar o app enquanto a pauta é feita, e no fim **Compartilhar** por WhatsApp ou e-mail, ou baixar a planilha de demandas. O texto que o próprio Gravador transcreve também serve: use **Colar transcrição**.

## O que acontece quando algo dá errado

| Situação | O que o app faz |
| --- | --- |
| Tela apagou, ligação, troca de app | O iOS corta o microfone de páginas web. O que já foi gravado está salvo; ao voltar, a gravação recomeça sozinha e o texto mostra o horário em que pode faltar som. |
| App fechou ou o iPhone reiniciou | Perde no máximo os últimos 4 segundos antes da queda. O resto é recuperado ao abrir o app. |
| Sem internet | Grava normalmente. O áudio espera no aparelho e segue quando a conexão voltar. |
| Aba atrás de outra janela (computador) | Continua gravando. |
| Acabaram os créditos da API do Claude | A descrição e a pauta param; a gravação e a transcrição seguem. Depois, toque em **Finalizar…** e em **Gerar pauta e planejamento**. |
| Servidor parou no meio | O envio continua do ponto em que estava, e a transcrição volta para a fila. |
| Microfone tampado | Aviso vermelho depois de 15 segundos de silêncio total. |

## Onde ficam os dados

- **Áudio:** no aparelho, até você apagar. No servidor, só até ser transcrito.
- **Texto e pautas:** no aparelho e no seu servidor.
- **Transcrição:** feita no próprio servidor (Whisper small). O áudio não vai para nenhuma empresa.
- **Descrição ao vivo, pauta e planejamento:** o texto da reunião vai para a API do Claude, durante e depois da gravação. A chave fica só no servidor, no `.env`, e nunca chega ao navegador.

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
