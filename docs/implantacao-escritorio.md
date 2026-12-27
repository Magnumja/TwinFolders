# Implantação num escritório (central + computadores do time)

Roteiro para instalar o TwinFolders num escritório: o computador de quem coordena (a **central**, normalmente um Mac) e os computadores do time (normalmente Windows). Leve entre 30 e 60 minutos no total, mais uns 10 minutos por computador do time.

> Não guarde neste repositório nada da empresa (nomes, e-mails, IDs dos computadores, regras com o e-mail real). Use um documento privado para isso.

## 0. Antes de ir

- [ ] Saber a edição do Windows de cada PC (**Iniciar → Configurações → Sistema → Sobre**). Só Pro, Enterprise ou Education permitem **Ver a tela**; no Home, use só o terminal.
- [ ] Ter uma conta do Tailscale para o escritório. O plano gratuito cobre um escritório pequeno. Quem coordena é a dona da conta.
- [ ] Decidir quais pastas serão sincronizadas, e com quem. Pastas de trabalho, nunca a pasta pessoal inteira.
- [ ] Combinar com o time e entregar o aviso do fim deste documento (LGPD).
- [ ] Em cada PC, uma conta de administrador **sua**, com uma senha que o funcionário não sabe. Ela é pedida para instalar programas, proteger o TwinFolders e ligar o SSH e a Área de Trabalho Remota.
- [ ] Em cada PC, a conta do funcionário como **Usuário Padrão** ([como conferir e trocar](#conta-do-funcionário-usuário-padrão)). Sem isso, nada impede a pessoa de remover o TwinFolders.
- [ ] Escolher a **senha da central** (pelo menos 8 caracteres) e guardá-la num lugar seguro. O TwinFolders não consegue recuperá-la.

## 1. A central (Mac de quem coordena)

1. Instale o [Tailscale](https://tailscale.com/download) e entre com a conta do escritório.
2. Instale o TwinFolders (o `.dmg` dos Releases) e abra. Na primeira abertura: **Instalar com o Homebrew** → **Ligar agora**.
3. **Preferências → Como você usa este computador → Central do escritório** e confirme. Deixe **Abrir ao entrar no computador** ligado: os avisos dependem do app aberto. A central também precisa ficar ligada e sem dormir no horário de trabalho, porque os PCs do time trocam arquivos só com ela.
4. **Preferências → Senha dos computadores do time → Criar senha.** Faça isso **antes** de gerar o primeiro convite: a senha vai junto no convite (embaralhada; ninguém consegue lê-la ali). Um convite gerado antes entra sem senha.
5. Confira **Preferências → Segurança deste computador**: o FileVault precisa estar ligado.
6. Adicione as pastas que o time vai receber (**Pastas → Adicionar pasta**). Ainda sem computadores: elas são oferecidas depois, pelo convite.

## 2. Cada computador do time (Windows)

### Conta do funcionário: Usuário Padrão

O Windows tem dois tipos de conta. O **Administrador** pode instalar e remover qualquer coisa. O **Usuário Padrão** trabalha normalmente, mas precisa da senha de um administrador para isso. O funcionário precisa ser Usuário Padrão.

**Conferir:** na conta do funcionário, abra **Configurações → Contas → Suas informações**. Se aparecer "Administrador" embaixo do nome, é preciso trocar.

**Trocar:**

1. Primeiro, garanta que existe **outra** conta de administrador, a sua: **Configurações → Contas → Outros usuários → Adicionar conta**. Depois, clique nela → **Alterar tipo de conta → Administrador**.
2. Saia, entre com a **sua** conta e confira que a senha funciona. Não pule este passo: se a única conta de administrador virar padrão, ninguém mais administra o PC.
3. Na sua conta: **Configurações → Contas → Outros usuários**, clique na conta do funcionário → **Alterar tipo de conta → Usuário Padrão → OK**.
4. Reinicie o PC e entre com a conta do funcionário. Os arquivos e programas continuam lá.

Se o PC é gerenciado pela empresa (domínio ou Microsoft 365), quem cuida da rede faz essa troca.

### Instalar e entrar no time

Faça tudo na conta **do funcionário**. Quando o Windows pedir um administrador, digite a sua conta e a sua senha.

1. Instale o Tailscale e entre com a mesma conta.
2. No [painel do Tailscale](https://login.tailscale.com/admin/machines), marque esse computador com `tag:escritorio`.
3. Instale o TwinFolders pelo arquivo **`.msi`** e abra. Não use o `-setup.exe`: ele instala só para aquela conta, e a própria pessoa consegue remover. Na primeira abertura: **Instalar com o winget** → **Ligar agora**. Se o Firewall perguntar, marque **só Redes privadas**.
4. Na central: **Computadores → Convidar computador**, marque as pastas desse computador, **Gerar convite** e mande o texto para ele (e-mail ou mensagem).
5. No computador do time: **Computadores → Recebi um convite**, cole o convite, confira o nome da central e clique em **Entrar no time**.
6. Na central: em **Pendências**, o pedido aparece como **Convidado** com o código do convite. Aprove. As pastas escolhidas são oferecidas.
7. No computador do time: em **Pendências**, aceite cada pasta e escolha onde guardar. O TwinFolders cria uma pasta com o nome dela dentro do local escolhido; o que já estava ali não é enviado.
8. Confira **Preferências → Segurança deste computador**: o BitLocker (ou Criptografia do dispositivo) precisa estar ligado.
9. **Proteja o computador** (próxima seção).
10. Opcional, para acesso remoto, como administrador, na pasta `C:\Program Files\TwinFolders`:
   - Terminal: `scripts\ssh-setup-windows.ps1` (ver [README › Acesso por SSH](../README.md#acesso-por-ssh-opcional)).
   - Ver a tela (só no Windows Pro): `scripts\remote-desktop-windows.ps1 -Central <IP do Tailscale da central>`. A porta só abre na placa do Tailscale e só para a central, e a senha é pedida antes de conectar.

### Proteger o computador

Depois que o PC entrou no time e a sincronização está funcionando, ainda na conta do funcionário:

1. **Preferências → Reforçar com o administrador do Windows.** Se pedir, digite a senha da central.
2. O Windows pede um administrador: digite a sua conta e a sua senha.
3. Abre uma janela preta com o andamento. Espere aparecer **"Pronto: este PC está protegido"** e confira o nome da **Central** ali. Se aparecer **ATENÇÃO** ou **Erro**, leia a frase: ela diz o que corrigir. Num erro, o TwinFolders volta a ficar como estava.
4. Feche a janela.
5. Ainda na conta do funcionário, tente mudar algo no TwinFolders e digite a **sua** senha da central. Ela tem que funcionar. Se não funcionar, veja [Se esquecer a senha](#se-esquecer-a-senha): alguém pode ter trocado a senha antes da proteção.

Se o botão não funcionar, faça à mão, com o funcionário ainda conectado ao Windows. Descubra o nome da conta dele: na conta dele, abra o **Prompt de Comando** e digite `whoami` (aparece algo como `pc\ana`). Depois abra o **Windows PowerShell** como administrador e rode, trocando o nome da conta:

```powershell
powershell -ExecutionPolicy Bypass -File "C:\Program Files\TwinFolders\scripts\protect-windows.ps1" -AccountName "pc\ana"
```

O que isso faz: guarda a senha e a central num lugar onde só o administrador escreve, põe o programa de sincronização em `C:\Program Files` e deixa a tarefa que o liga fora do alcance do funcionário. Se alguém encerrar o programa, ele volta em até 5 minutos. Vale para **uma** conta por PC.

Quando sair uma versão nova do TwinFolders, instale o `.msi` novo com a sua conta de administrador. A proteção continua.

## 3. Fechar a rede

1. Cole as regras de [tailscale-escritorio.md](tailscale-escritorio.md) no Tailscale, com o e-mail de quem coordena. A partir daí, só a central alcança os computadores do time, e eles não se enxergam entre si.
2. Na central, instale o **Windows App** (Microsoft, grátis na App Store) para **Ver a tela** dos PCs.

## 4. Conferir (junto com o escritório)

- [ ] Central → **Computadores**: todos aparecem como online, cada um com as pastas certas.
- [ ] Criar um arquivo numa pasta num PC do time: ele chega na central em segundos, e **Atividade** mostra o nome do PC e o arquivo.
- [ ] Central → **Acessar** na linha de um PC: a checagem fica toda verde, e **Ver e usar a tela** (Windows Pro) e **Abrir terminal** (se o SSH foi ligado) funcionam. Repita fora do escritório (outra rede, ex.: celular roteado): o IP do Tailscale da central é o mesmo em qualquer lugar, então o `-Central` continua valendo.
- [ ] Num PC do time, `tailscale ping` para outro PC do time **não** responde.
- [ ] **Atividade → Ações neste computador** mostra os convites e as aprovações feitas.

**Proteção: teste como o funcionário** (na conta dele, em cada PC). Quando aparecer o pedido de administrador ou de senha, clique em Cancelar.

- [ ] **Configurações → Aplicativos → TwinFolders → Desinstalar**: o Windows pede um administrador.
- [ ] TwinFolders → pausar uma pasta: pede a senha da central.
- [ ] TwinFolders → sair pelo ícone perto do relógio: pede a senha.
- [ ] TwinFolders → Preferências → mudar o papel do computador: não deixa.
- [ ] Bloco de Notas → abrir `C:\ProgramData\TwinFolders\lock.json`, mudar uma letra e salvar: o Windows nega.
- [ ] **Agendador de Tarefas → Biblioteca → TwinFolders → Syncthing → Desabilitar** ou **Excluir**: o Windows nega.
- [ ] **Gerenciador de Tarefas** → finalizar `syncthing.exe`: em até 5 minutos ele volta, e a central mostra o PC online de novo.
- [ ] Editar um arquivo numa pasta sincronizada: funciona normalmente. A proteção não atrapalha o trabalho.

### O que a proteção não faz

- **Contra um administrador do PC, não há proteção.** Quem tem uma conta de administrador, ou sabe a senha de uma, remove o que quiser.
- **A sincronização roda na conta do funcionário.** Alguém técnico pode encerrar o programa por alguns minutos (ele volta) ou ler e alterar a configuração do Syncthing que fica na própria conta. Isso pode até fazer a sincronização parar ou mudar o que ela envia.
- **O arquivo `.stignore` fica dentro de cada pasta sincronizada.** Quem o editar no Bloco de Notas pode fazer arquivos deixarem de ser enviados, com o PC ainda aparecendo online. Se faltar algo na central, confira esse arquivo no PC.
- **Ele continua podendo editar e apagar os arquivos** das pastas sincronizadas; é o trabalho dele, e a mudança chega à central. O que cobre isso é o histórico: na central, confira se o **Histórico de versões** está ligado em cada pasta (menu ⋯) para poder recuperar arquivos.
- **Sem rede, não há sincronização.** Desligar o Wi-Fi, o Tailscale ou o PC para tudo. A central mostra o computador como offline: se alguém fica offline por muito tempo em horário de trabalho, pergunte.
- **Não impede copiar arquivos** para um pen drive, um e-mail ou outro site.

Em resumo: impede remover e mudar por engano ou por vontade própria no dia a dia, e deixa visível quando algo para. Não substitui a confiança e o combinado com o time.

### Se esquecer a senha

Não dá para recuperar, só trocar. Os arquivos não são afetados.

**Na central (Mac):**

1. Feche o TwinFolders. No Finder, **Ir → Ir para a Pasta…**, cole `~/Library/Application Support/dev.twinfolders.app` e mova o arquivo `lock.json` para o Lixo.
2. Abra o TwinFolders e crie a senha nova em **Preferências**. Ela vale para os próximos convites. Os PCs que já estão no time continuam com a antiga até você fazer o passo abaixo em cada um.

**Em cada PC do time**, com o funcionário conectado ao Windows:

1. Tire a proteção: abra o **Windows PowerShell** como administrador e rode, trocando o nome da conta:
   ```powershell
   powershell -ExecutionPolicy Bypass -File "C:\Program Files\TwinFolders\scripts\protect-windows.ps1" -AccountName "pc\ana" -Undo
   ```
2. Na conta do funcionário, abra o Explorador de Arquivos, cole `%APPDATA%\dev.twinfolders.app` na barra de endereço e apague o arquivo `lock.json`.
3. Na central, gere um **convite novo**. No PC, **Preferências → Colar convite novo**, cole e entre de novo no time. As pastas continuam; a senha nova vem no convite.
4. Refaça [Proteger o computador](#proteger-o-computador). Enquanto não refizer, o PC está sem proteção.

### Trocar a senha

Na central, troque em **Preferências** e gere **um** convite novo, sem marcar pastas: ele serve para todos os PCs que já estão no time. Em cada PC: tire a proteção do Windows com `-Undo` (se houver), use **Preferências → Colar convite novo** (pede a senha antiga) e proteja de novo. No fim, cancele o convite em **Computadores → Convites abertos**.

## 5. No dia a dia

**Avisos.** Com o TwinFolders aberto (a janela pode estar fechada), a central recebe uma notificação quando um PC fica 3 dias sem contato, uma pasta para ou trava, alguém pede para entrar, ou alguém apaga ou renomeia 20 arquivos ou mais de uma vez. O mesmo problema não é avisado de novo todo dia: confira a **Visão geral** de vez em quando.

**Um arquivo foi apagado por engano.** No menu da pasta: **Recuperar arquivo…**. A cópia fica nos computadores que *receberam* a exclusão. Se um funcionário apagou, procure na central.

**Um funcionário saiu.** Copie ou recolha o que precisar, depois na central: ⋯ → **Desconectar** e, no Tailscale, **Remove**. O PC deixa de receber mudanças, mas os arquivos que já estavam nele continuam lá: apague-os no próprio PC. O nome da pessoa continua no histórico.

**Trocar um PC.** Convide o novo do começo; as pastas chegam pela central. Quando estiverem em dia nele, desconecte o antigo como acima.

## 6. Se precisar voltar atrás

- Proteção de um PC: `protect-windows.ps1 -Undo`, como administrador (comando em [Se esquecer a senha](#se-esquecer-a-senha)). A sincronização continua, mas o funcionário volta a poder mexer na tarefa. Faça isso **antes** de desinstalar o TwinFolders de um PC protegido.
- Um computador: na central, ⋯ → **Desconectar**; no Tailscale, **Remove**. Os arquivos dele continuam nele.
- Acesso remoto num PC: `remote-desktop-windows.ps1 -Undo` e `ssh-setup-windows.ps1 -Undo`.
- Tudo: desinstale como no [README › Desinstalar](../README.md#desinstalar). As pastas e os arquivos nunca são apagados pelo TwinFolders.

---

## Aviso ao time (modelo, LGPD)

Adapte, imprima ou mande por e-mail **antes** da instalação, e guarde a ciência de cada pessoa.

> **Sincronização de pastas de trabalho — TwinFolders**
>
> A partir de [DATA], as pastas de trabalho [LISTA DAS PASTAS] deste computador serão sincronizadas com o computador de [NOME DE QUEM COORDENA], para que o trabalho fique disponível e com cópia de segurança.
>
> **O que é visto:** os arquivos dessas pastas e um registro de quem alterou ou apagou cada arquivo, e quando.
> **O que não é visto:** nada fora dessas pastas (outras pastas, navegação, e-mails, programas). A tela só é vista no acesso remoto abaixo.
> **Acesso remoto:** quando necessário para suporte, [NOME] pode abrir um terminal ou ver a tela deste computador. Isso exige a senha de uma conta deste computador e fica registrado no app da central.
> **Configurações:** o TwinFolders é instalado e configurado pela empresa. As configurações são bloqueadas: mudar, pausar ou remover o programa exige a senha de [NOME DE QUEM COORDENA]. Se algo atrapalhar o seu trabalho, peça a mudança.
> **Segurança:** a conexão é criptografada e passa só pela rede privada do escritório, sem nuvem de terceiros.
>
> Em caso de dúvida, fale com [CONTATO]. Ao continuar, declaro que fui informado(a).
>
> Nome: ______________________ Data: ____/____/______
