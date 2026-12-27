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
- **O refresh token só pode ser usado uma vez.** O servidor trata o segundo uso como roubo e revoga a conexão. Por isso a renovação roda sob uma trava entre processos, e quem esperou usa o token que o outro obteve.
- **Trava velha é tirada com `rename` e devolvida com `link`.** Entre julgar a trava velha e agir, outro processo pode ter criado a dele. O `rename` move o que estiver lá; se não for a trava julgada, o `link` a devolve e falha em vez de sobrescrever uma mais nova.
- **Só o dono solta a trava.** Quem demorou pode já ter perdido a trava para outro processo; apagá-la sem conferir deixaria um terceiro entrar junto.
- **O prazo padrão de um pedido (10 s) fica bem abaixo dos 30 s que tornam a trava velha.** Se subir, um processo vivo pode perder a trava.
- **O logout local sempre acontece.** Com o servidor fora do ar, a conexão expira sozinha em até 7 dias.

## Confirmação

- **Só `read` e `draft` rodam sem perguntar.** Efeito que esta versão da CLI não conhece também pede consentimento.
- **O servidor pode pedir confirmação mesmo depois da primeira.** Ele lê o alvo na hora e manda resumo e impacto, que é o que a pessoa responde. O `confirmationId` nunca aparece para ela nem na saída, porque quem o tem completa a ação.
- **A pergunta mostra a última empresa ativa que a CLI conhece**, quando há uma, para a pessoa notar se está na empresa errada. A empresa fica presa ao `clientId` do login: um login novo não herda a do anterior.

## Catálogo de comandos

- **Os comandos vêm do servidor.** O catálogo em cache cai quando muda o ambiente, o login, a versão da CLI ou a empresa ativa. Nome desconhecido refaz a leitura uma vez, então uma tool nova funciona sem versão nova da CLI.
- **A empresa ativa fica fora do catálogo**, para uma nova leitura não a perder.
- **Propriedade com nome de flag já usada, ou chamada `no` ou iniciada por `no-` depois de convertida, só entra por `--arg` ou `--input`.** O commander lê `--no-x` como a negação de `--x`. `nome` continua virando flag.

## Arquivos de outros programas

- **`zoppy agent setup` faz cópia antes de mudar** e só mexe na entrada `zoppy`. Arquivo que ele não consegue ler nunca é reescrito.
- **O TOML do Codex é editado por linha**, sem gerar o arquivo de novo, para manter comentários e o resto como estavam.
- **O arquivo novo mantém o modo do antigo** (0600 quando não havia), porque essas configurações guardam tokens de outros servidores. Link simbólico continua link.
- **O Claude Desktop entra por `mcp-remote`.** Ele só lê servidores locais (stdio) nesse arquivo; a ponte liga ao MCP remoto e faz o OAuth.
- **A chave de um roteiro vem do servidor**, então só `[a-z0-9-]` chega ao disco: ela não sai da pasta de destino.

## Acompanhamento e envio de planilha

- **Ctrl+C não cancela o trabalho no servidor.** A CLI para de perguntar e sai com 130. Ao esperar um resultado, mostra o comando para buscá-lo; ao acompanhar uma tarefa, os comandos para pausar ou cancelar.
- **O limite de 30 consultas ao esperar um resultado dá cerca de dez minutos**, porque cada consulta já espera até 20 s no servidor.
- **O ticket de envio vale uma vez.** A CLI faz as mesmas conferências do servidor antes de gastá-lo.

## O que nunca aparece na saída

- **Endereços são mascarados como os corpos.** O retorno do login traz `code` e `state` na URL, e um token também poderia vir ali. Quem lê o terminal ou o log do `--verbose` não pode aproveitá-los.
- **O ticket de envio não vai para o stdout nem para o `--verbose`.** Até ser usado, quem o tem consegue enviar uma planilha no lugar da pessoa.
