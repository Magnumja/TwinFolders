# Design do TwinFolders

Guia da interface em `app/src`. Os valores ficam em `app/src/styles.css`; aqui fica o porquê.

## Princípios

1. **A resposta vem primeiro.** Quem abre o app quer saber "está tudo igual nos meus computadores?". O título de cada tela responde em uma frase.
2. **Nunca afirmar o que não foi confirmado.** Computador offline é "sem confirmação", não "em dia". 100% só quando não falta nada.
3. **Uma superfície forte só.** O mapa azul-noite da visão geral é o elemento marcante; o resto é quieto.
4. **Forma antes da cor.** Cada estado tem um desenho próprio (`Mark`), para funcionar também sem distinguir cores.

## Elementos

- **Mapa** (`LinkMap`): este computador ligado a cada outro por um cabo duplo, azul (daqui) e verde (de lá). Tracejado = sem ligação.
- **Matriz** (`FoldersTable`): pastas nas linhas, computadores nas colunas. Com mais de 4 computadores, ou em janela estreita, as colunas viram um resumo ("2 de 3 em dia").
- **Faixas de horário** (`WorkLanes`): todas as pessoas no mesmo eixo de horas, para comparar de relance.
- **Erro de pasta** (`FolderProblem`): diz o que houve, quais arquivos e o que fazer. "Parou" só quando a pasta inteira parou; motivo que o app não conhece aparece com o texto original.
- **Senha da central** (`Lock`, `OwnerPassword`): num computador do time protegido, a senha é pedida antes de abrir a ação, nunca no fim de um formulário. Ver, abrir arquivos, aceitar pastas e retomar são livres.
- **Recuperar arquivo** (`RecoverFiles`): o que este computador guarda do que os outros apagaram ou trocaram, com os apagados primeiro.
- **Conflito**: as duas versões lado a lado, cada uma com sua ação; "Manter as duas" é o caminho seguro e o botão principal.

## Cor

`--here` (azul) é este computador e `--there` (verde) são os outros. Verde, âmbar e vermelho de estado (`--ok`, `--wait`, `--error`) são tokens separados. Todo par de texto tem pelo menos 4,5:1 nos temas claro e escuro; ao mudar um token, meça de novo.

## Letra

Figtree, embutida no app: a CSP não permite fontes de fora, e o texto fica igual no Mac e no Windows. Quatro tamanhos: título 28, seção 17, corpo 14,5, apoio 13. Algarismos sempre tabulares.

## Movimento

Só para mostrar o que mudou. O conteúdo de uma tela nunca começa invisível: precisa ser legível mesmo se a animação atrasar. `prefers-reduced-motion` desliga tudo.

## Texto

Frases curtas, em português, na voz ativa. Sem rótulos em MAIÚSCULAS, sem "·" ligando informações, sem "→" em botões. Erro diz o que aconteceu e como resolver.

## Conferir no navegador

`npm run dev` e abrir `/?demo=hub&state=ok`. Papéis: `personal`, `hub`, `member`. Estados: `ok`, `syncing`, `waiting`, `paused`, `offline`, `error`, `stopped`, `conflict`, `pending`, `empty`, `joining`, `first`, `silent` (sem contato há dias), `stalled` (parou num computador, pausada em outro) e outros; a lista completa está em `app/src/dev/demo.ts`. `&long=1` testa nomes longos. `&lock=on|off` liga ou desliga a senha da central: o computador do time começa protegido (senha `demo1234`), a central começa sem senha.
