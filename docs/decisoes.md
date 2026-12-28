# Decisões da CLI

O que não dá para deduzir lendo o código: por que ele é assim e o que quebra se mudar.

## Sessão e credenciais

- **A chave nunca vai como argumento de comando.** No macOS, o `security` roda em modo interativo (`-i`) e lê a chave pelo stdin. Como argumento, ela apareceria no `ps` de qualquer usuário da máquina. No Linux, o `secret-tool` também recebe pelo stdin.
- **O modo interativo do `security` pode sair com código 0 depois de falhar.** O erro só aparece no stderr. No `secret-tool`, "não encontrado" é código 1 com stderr vazio; sem D-Bus ou sem chaveiro, o motivo vem no stderr.
- **Depois de gravar a chave, ela é lida de volta.** Se dois primeiros logins correm juntos, os dois cifram com a chave que ficou no chaveiro.
- **Cada pasta de configuração tem a própria chave.** A conta no chaveiro é o caminho da pasta. Assim, perfis separados por `ZOPPY_CONFIG_DIR` não dividem a chave nem abrem a sessão um do outro.
- **Sem chaveiro, a chave é derivada da máquina e do usuário do sistema**, para um arquivo copiado não abrir em outro lugar. Com chaveiro, o arquivo sozinho não abre nada. `ZOPPY_NO_KEYCHAIN=1` força o primeiro caso (CI, contêiner, testes).
- **Chaveiro inacessível não é chave perdida.** Por ssh ou cron sem D-Bus a sessão ainda existe, e a mensagem diz como chegar nela. Se o item sumiu, só um login novo resolve.
- **Um login registra um cliente OAuth novo.** Um `client_id` guardado e apagado no servidor deixaria a pessoa presa na página de consentimento.
- **O retorno do login é registrado sem porta** (`http://127.0.0.1/callback`). A porta é sorteada a cada login, e a API aceita qualquer uma no endereço local (RFC 8252, seção 7.3).
- **Login ou renovação sem `access_token`, `refresh_token` ou `expires_in` não é gravado.** A API manda os três sempre, também na renovação, em que o refresh token é trocado. Gravar uma resposta incompleta trocaria uma sessão boa por uma sem token. A CLI sai com 7 e a sessão guardada fica como estava. `scope` pode faltar, mas se vier precisa ser texto: gravado em outro tipo, ele quebraria todo comando que mostra os escopos. Se a API já tinha gastado o refresh token quando a resposta se perdeu, a sessão guardada não renova mais, e o próximo comando pede `zoppy login`.
- **O refresh token só pode ser usado uma vez.** O servidor trata o segundo uso como roubo e revoga a conexão. Por isso a renovação roda sob uma trava entre processos, e quem esperou usa o token que o outro obteve.
- **Trava velha é tirada com `rename` e devolvida com `link`.** Entre julgar a trava velha e agir, outro processo pode ter criado a dele. O `rename` move o que estiver lá; se não for a trava julgada, o `link` a devolve e falha em vez de sobrescrever uma mais nova.
- **Só o dono solta a trava.** Quem demorou pode já ter perdido a trava para outro processo; apagá-la sem conferir deixaria um terceiro entrar junto.
- **O prazo padrão de um pedido (10 s) fica bem abaixo dos 30 s que tornam a trava velha.** Se subir, um processo vivo pode perder a trava.
- **O logout local sempre acontece.** Com o servidor fora do ar, a conexão expira sozinha em até 7 dias.

## Confirmação

- **Só `read` e `draft` rodam sem perguntar.** Efeito que esta versão da CLI não conhece também pede consentimento.
- **A pergunta é uma só, e a do servidor vence.** Ele lê o alvo na hora e manda resumo e impacto, que é o que a pessoa responde. O catálogo diz quais tools ele confirma: nelas, o schema traz `confirmationId`. Como o catálogo guardado pode ser de antes de a confirmação ser desligada na API, a CLI o relê antes de abrir mão da própria pergunta; sem isso, uma ação irreversível poderia rodar sem nenhuma. A releitura acontece sem `--yes`, em tool que não é `read` nem `draft`, no terminal ou fora dele; se ela falha, nada é enviado. Fora do terminal, quando o servidor confirma a tool, a CLI também pede a confirmação a ele e sai com 4 levando `summary`, `impact` e `effect` sem executar a ação. Se a confirmação for ligada na API entre a releitura e a chamada, aparecem as duas perguntas; se for desligada nesse intervalo, nenhuma. O `confirmationId` nunca aparece para ela nem na saída, porque quem o tem completa a ação.
- **A pergunta mostra a última empresa ativa que a CLI conhece**, quando há uma, para a pessoa notar se está na empresa errada. A empresa fica presa ao `clientId` do login: um login novo não herda a do anterior. Ela é lida logo antes de cada pergunta, porque outro terminal pode refazer o login ou trocar de empresa durante a chamada. Na troca de empresa, a pergunta do servidor sai sem o nome: a empresa já foi esquecida para o envio.

## Catálogo de comandos

- **Os comandos vêm do servidor.** O catálogo em cache cai quando muda o ambiente, o login, a versão da CLI ou a empresa ativa. Nome desconhecido refaz a leitura uma vez, então uma tool nova funciona sem versão nova da CLI.
- **A empresa ativa fica fora do catálogo**, para uma nova leitura não a perder.
- **O cache é gravado sem trava, e vale a última escrita de cada arquivo.** O catálogo e a empresa ativa ficam em arquivos separados, um par por ambiente. Assim, um comando que grava o catálogo não traz de volta a empresa que outro acabou de esquecer. Só falha de disco vira aviso de cache. Se o login mudou, a empresa não é gravada e a resposta que já chegou é mostrada; a exceção é o `whoami`, que lê a sessão de novo antes de imprimir e sai com 6. Tudo neles pode ser lido de novo do servidor.
- **Uma tool pode levar até 120 s.** Métricas e rascunhos de IA demoram, e a chamada roda fora da trava da sessão, então não a torna velha.
- **Propriedade com nome de flag já usada, ou chamada `no` ou iniciada por `no-` depois de convertida, só entra por `--arg` ou `--input`.** O commander lê `--no-x` como a negação de `--x`. `nome` continua virando flag.
- **`--arg` recusa `__proto__` em qualquer parte da chave.** Em JavaScript, escrever nela troca o protótipo do objeto: o valor sumiria sem aviso ou, com `__proto__.x=1`, apareceria em todo objeto do processo. `constructor` e `prototype` são aceitas, porque viram dado comum.

## Arquivos de outros programas

- **`zoppy agent setup` faz cópia antes de mudar** e só mexe na entrada `zoppy`. Arquivo que ele não consegue ler nunca é reescrito.
- **O TOML do Codex é editado por linha**, sem gerar o arquivo de novo, para manter comentários e o resto como estavam.
- **O arquivo novo mantém o modo do antigo** (0600 quando não havia), porque essas configurações guardam tokens de outros servidores. Link simbólico continua link.
- **O Claude Desktop entra por `mcp-remote`.** Ele só lê servidores locais (stdio) nesse arquivo; a ponte liga ao MCP remoto e faz o OAuth.
- **A chave de um roteiro vem do servidor**, então só `[a-z0-9-]` chega ao disco: ela não sai da pasta de destino.
- **O nome segue o padrão Agent Skills:** minúsculas, números e hífens, até 64 caracteres, igual ao da pasta. Duas chaves que dariam o mesmo nome ganham um sufixo tirado da própria chave, igual a cada execução, para uma não sobrescrever a outra.

## Acompanhamento e envio de planilha

- **Ctrl+C não cancela o trabalho no servidor.** A CLI para de perguntar e sai com 130. Ao esperar um resultado, mostra o comando para buscá-lo; ao acompanhar uma tarefa, os comandos para pausar ou cancelar. Se o resultado final já chegou, ele é mostrado, porque descartá-lo obrigaria a buscar de novo o que já está na mão. A saída continua 130, para um script saber que houve interrupção, e isso vale mesmo quando a tarefa ou a análise falhou.
- **Tarefa que pergunta sai com 1, como qualquer pausa.** A CLI não abre um campo de resposta: quem acompanha pode ser um script ou um agente. O erro traz a pergunta, as opções e o `zoppy tasks resume <taskId> --answer`. O texto do servidor sai entre aspas, com os caracteres de controle escapados, e nunca dentro do comando sugerido. Sem `question` (servidor antigo ou outra pausa), a sugestão continua a de só retomar. A flag `--answer` vem do catálogo, não da CLI.
- **Resposta 200 sem a tarefa conta como falha passageira no `--watch`.** Um proxy ou uma mudança de contrato pode responder 200 sem `task.status`. Sem contar, a espera se repetiria para sempre, e num script ninguém aperta Ctrl+C. Ela soma na mesma conta das falhas de rede, e só uma leitura com a tarefa zera a conta.
- **Alteração que passa do prazo da API sai com 8, não com 0 nem 7.** Aos 50 s a API responde `PROCESSING` e a alteração continua no servidor: pode concluir ou falhar. Sair com 0 diria que gravou. Sair com 7 convidaria um script a repetir, e repetir pode gravar ou enviar duas vezes. A resposta vai para o stdout e o aviso para o stderr. Vale para todo comando que altera, inclusive `company use` e `imports upload`. A CLI esquece a empresa guardada antes de enviar a troca de empresa e só guarda outra quando uma resposta concluída a traz. Assim, com a troca recusada, pendente, sem resposta ou interrompida, a confirmação seguinte sai sem o nome, em vez de mostrar a empresa antiga. Se o cache não puder ser gravado, a CLI avisa e a empresa anterior pode continuar aparecendo. A próxima resposta da API volta a preenchê-la; se chegar antes do fim da troca, ainda traz a empresa anterior. Por isso o aviso manda conferir o estado antes de seguir.
- **Resposta 200 fora do contrato não é sucesso.** Um intermediário pode responder 200 com uma página HTML, `{}` ou nada. O mínimo aceito é o que toda resposta real traz: `activeCompany` (objeto ou `null`) na chamada de tool, e uma lista de itens com `name` no catálogo. `data` pode faltar, porque o JSON omite valor indefinido, e `cliPath` também, porque há versão da API sem ele. Leitura e catálogo saem com 7, e o `--watch` e o `poll` repetem como em qualquer falha passageira. Tool que altera sai com 8, sem repetição: a chamada pode ter chegado à API, e só a resposta se perdeu. O envio da planilha segue a mesma regra quando a resposta vem sem `draftId`, e o corpo recebido não vai para o erro. Se foi a renovação da sessão que veio incompleta, a alteração não saiu, e o código é 7.
- **Um comando usa um só login do começo ao fim.** Se outro terminal ativa outro ambiente, o comando segue no ambiente em que começou. Se outro terminal refaz o login do mesmo ambiente, o comando para com 6 antes da próxima chamada, em vez de seguir em outra conta. Isso inclui o envio da planilha, que usa o próprio ticket e não o login, e a pergunta de confirmação, que mostraria a empresa. Uma chamada já enviada não é desfeita.
- **O catálogo guardado leva a empresa vigente quando a leitura começou, e só vale enquanto ela for a vigente.** Apagá-lo a cada troca não bastava: outro terminal podia gravar depois um catálogo lido antes da troca. Sem empresa conhecida (logo depois do login, ou com uma troca pendente), ele não vale e é lido a cada comando, porque não há como saber de qual empresa é. A primeira resposta com a empresa encerra isso.
- **Dois terminais trocando de empresa no mesmo instante ainda podem se cruzar.** Uma resposta que chegou antes da troca e só foi gravada depois traz a empresa anterior de volta. Um catálogo consultado enquanto outro terminal troca de empresa e volta pode ficar guardado com a empresa errada. A janela é a de uma gravação em disco. A ação roda sempre na empresa ativa no servidor; o que pode sair errado é o nome na pergunta e a lista de comandos, até a próxima resposta com a empresa ou `--refresh`. Fechar isso pediria uma trava em cada leitura.
- **Ctrl+C só é tratado depois que o acompanhamento começa.** Entre a primeira resposta e a primeira espera (gravação do cache ou, na planilha, consulta do catálogo), ele encerra o processo pelo sinal, sem o comando para buscar o resultado. O trabalho continua no servidor.
- **A tool `poll` devolve só o estado, sem repetir a diretiva.** A CLI guarda a primeira e a usa enquanto o estado for `PROCESSING`. `FAILED` com `requestId` sai com 1, depois de esperar ou já na primeira resposta; sem `requestId` é o estado de outro item que a tool descreve, não o da operação, e a saída continua 0.
- **A diretiva `poll` só é seguida quando aponta para uma consulta.** A CLI chama a tool indicada sem perguntar, então um nome qualquer na resposta viraria uma alteração sem confirmação. `poll` é a única que a API indica hoje e é seguida sem olhar o catálogo, porque há versão da API que não manda `effect`. Qualquer outra só é seguida se o catálogo disser que o efeito é `read`. Sem `effect`, fora do catálogo ou com o catálogo fora do ar, ela não é chamada e a CLI sai com 8, porque a operação original já foi aceita.
- **O limite de 30 consultas ao esperar um resultado dá cerca de dez minutos**, porque cada consulta já espera até 20 s no servidor.
- **O ticket de envio vale uma vez.** A CLI faz as mesmas conferências do servidor antes de gastá-lo. O envio tem até 300 s, para uma planilha de 25 MB em conexão lenta, o mesmo tempo que o ticket dura na API.

## Texto do servidor na saída

- **Todo JSON impresso passa por `toTerminalJson` (`src/output/json.ts`).** O `JSON.stringify` escapa os controles até U+001F, mas deixa passar U+007F a U+009F, as quebras U+2028 e U+2029 e os controles de direção U+202A a U+202E e U+2066 a U+2069. Um deles, vindo do servidor, pode dar um comando ao terminal ou trocar a ordem do que se lê. Eles saem como `\uXXXX`, e quem lê o JSON recebe o mesmo valor.
- **Valor sem representação JSON sai como `null`.** O `JSON.stringify(undefined)` devolve `undefined`, não texto. Uma tool sem `inputSchema` ou uma resposta sem `data` derrubaria o comando com `TypeError`.
- **Com `--fields`, chamada de tool que volta sem `data` imprime `null` e avisa no stderr.** Vale para `zoppy call` e para os comandos do catálogo; o `whoami` monta os próprios dados e não avisa. O `null` mantém o JSON do stdout válido, e o aviso evita que ele seja lido como o valor do campo. A saída continua 0, porque a chamada deu certo.
- **Vale também em pipe.** A saída de um pipe costuma acabar num terminal (`less`, `tee`, um agente), e um só formato evita bytes diferentes conforme o destino.
- **Só o JSON é escapado.** Texto legível (tabela, nome da empresa, mensagem de erro sem `--json`, pergunta de confirmação) sai como o servidor mandou.

## Credenciais na saída

- **Credencial em endereço é mascarada como nos corpos.** O retorno do login traz o `code` na URL, e um token também poderia vir ali. O `state` continua visível.
- **`zoppy imports upload` não mostra o ticket de envio**, nem no stdout nem no `--verbose`. Até ser usado, quem o tem consegue enviar uma planilha no lugar da pessoa. A garantia é desse comando: `zoppy call request_upload_url` devolve o ticket, porque pedi-lo é o objetivo da chamada.

## Testes

- **Os testes nunca tocam no chaveiro real de quem desenvolve.** A CLI de teste roda com `ZOPPY_NO_KEYCHAIN=1`, e o caminho do chaveiro tem specs próprios com um chaveiro falso.
- **A exceção é `scripts/keychain-smoke.mjs`, só no CI.** Ele usa o chaveiro do sistema com uma pasta temporária, então o item é só daquela execução, e o apaga no fim.
- **O servidor falso segue o contrato do zoppy-api** (`src/application/oauth/client-integration.md` e `src/access/http/mcp/http-access.md`). Se o contrato mudar lá, ele muda junto.
