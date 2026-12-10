# Pautas: transcrição de reuniões presenciais

Web app para iPhone (e computador) que funciona como os "leitores" de call, só que para reunião presencial: deixa o iPhone na mesa, ele transcreve tudo e, no fim, gera **resumo, pautas, decisões e demandas** (com responsável e prazo quando forem ditos).

- **Transcrição:** reconhecimento de voz do próprio navegador (Safari no iPhone). Grátis, precisa de internet.
- **Pauta e demandas:** Claude Haiku 5.5 pela API da Anthropic. Custa frações de centavo por reunião. É opcional: sem chave, o app transcreve, marca demandas e exporta do mesmo jeito.
- Tudo fica salvo **só no aparelho**: reuniões e chave da API. Não há servidor nem banco de dados.

## 1. Hospedar

Suba **todos os arquivos desta pasta** (incluindo `vendor/`) para qualquer hospedagem de site estático. Exige **HTTPS**, porque sem isso o iPhone não libera o microfone.

Não há etapa de build: são arquivos prontos (`index.html`, `app.js`, `styles.css`, `sw.js`, `manifest.webmanifest`, ícones e `vendor/anthropic-sdk.js`).

Ao publicar uma versão nova, aumente o número em `pautas-v2` no `sw.js` (para `pautas-v3`, e assim por diante), para o iPhone baixar a atualização.

## 2. Instalar no iPhone

1. Abra o endereço no **Safari**.
2. Toque em **Compartilhar** (quadrado com seta) e depois em **Adicionar à Tela de Início**.
3. Abra pelo ícone **Pautas**.
4. Na primeira gravação, permita o microfone e o reconhecimento de fala.

## 3. Chave da API do Claude (para o botão "Gerar pauta")

1. Entre em **console.anthropic.com** e coloque créditos em *Billing*. A API é cobrada separado da assinatura do claude.ai. Os planos Max, Ultra e Team incluem créditos mensais de API, que você ativa em claude.ai › Configurações › Cobrança.
2. Crie uma chave em *API Keys*. Dica: crie um *workspace* só para este app, com limite de gasto mensal baixo (ex.: US$ 5).
3. No app, toque em **⚙**, cole a chave e salve.

A chave fica guardada só no navegador do aparelho e vai direto para a API da Anthropic. **Não coloque a chave no código nem no repositório.** Este formato serve para uso pessoal. Para outras pessoas usarem, o certo é um pequeno servidor que guarde a chave.

## 4. Usar na reunião

- **Gravar / Parar**: liga a transcrição. Deixe o iPhone no meio da mesa, com a **tela ligada** e o app **aberto**. Se a tela bloquear ou você trocar de app, a gravação pausa. O app tenta manter a tela acesa sozinho; se não conseguir, ajuste em Ajustes › Tela e Brilho › Bloqueio Automático.
- Você não precisa fazer mais nada durante a reunião. Se quiser garantir que algo vire demanda, toque em **★ Marcar demanda** (pega a última frase) ou em **+ demanda** em qualquer fala.
- Frases com palavras como "precisa", "até sexta" ou "fica com" aparecem **destacadas em amarelo**. A lista de palavras pode ser editada em ⚙.
- **Finalizar…**
  - **✨ Gerar pauta e demandas**: envia a transcrição ao Claude e recebe resumo, pautas, decisões, demandas e pendências.
  - **Compartilhar**: abre o menu do iPhone (WhatsApp, e-mail…).
  - **Baixar demandas (CSV)**: abre no Excel ou no Google Planilhas.
- **☰**: histórico das reuniões salvas no aparelho.

## Limites conhecidos

- O app não identifica quem está falando. Responsáveis só aparecem nas demandas quando o nome é dito na conversa ("o Bruno fica com isso").
- A qualidade depende do microfone e do barulho da sala. Um microfone de mesa ou lapela ajuda muito.
- O Safari reinicia o reconhecimento a cada pausa longa. O app religa sozinho, mas uma palavra ou outra pode se perder na troca.

## Custo estimado

Uma reunião de 1 hora gera uns 15 mil tokens de texto. Com o Haiku 5.5 (US$ 0,10 por milhão de tokens de entrada e US$ 0,50 por milhão de saída), isso dá menos de US$ 0,01 por reunião.
