# Decisões da CLI

O que não dá para deduzir lendo o código: por que ele é assim e o que quebra se mudar.

## Sessão e credenciais

- **A chave nunca vai como argumento de comando.** No macOS, o `security` roda em modo interativo (`-i`) e lê a chave pelo stdin. Como argumento, ela apareceria no `ps` de qualquer usuário da máquina. No Linux, o `secret-tool` também recebe pelo stdin.
- **O modo interativo do `security` pode sair com código 0 depois de falhar.** O erro só aparece no stderr. No `secret-tool`, "não encontrado" é código 1 com stderr vazio; sem D-Bus ou sem chaveiro, o motivo vem no stderr.
- **Depois de gravar a chave, ela é lida de volta.** Se dois primeiros logins correm juntos, os dois cifram com a chave que ficou no chaveiro.
- **Chaveiro inacessível não é chave perdida.** Por ssh ou cron sem D-Bus a sessão ainda existe, e a mensagem diz como chegar nela. Se o item sumiu, só um login novo resolve.
- **Um login registra um cliente OAuth novo.** Um `client_id` guardado e apagado no servidor deixaria a pessoa presa na página de consentimento.
- **O refresh token só pode ser usado uma vez.** O servidor trata o segundo uso como roubo e revoga a conexão. Por isso a renovação roda sob uma trava entre processos, e quem esperou usa o token que o outro obteve.
- **Trava velha é tirada com `rename` e devolvida com `link`.** Entre julgar a trava velha e agir, outro processo pode ter criado a dele. O `rename` move o que estiver lá; se não for a trava julgada, o `link` a devolve e falha em vez de sobrescrever uma mais nova.
- **O prazo padrão de um pedido (10 s) fica bem abaixo dos 30 s que tornam a trava velha.** Se subir, um processo vivo pode perder a trava.
- **O logout local sempre acontece.** Com o servidor fora do ar, a conexão expira sozinha em até 7 dias.

## Confirmação

- **Só `read` e `draft` rodam sem perguntar.** Efeito que esta versão da CLI não conhece também pede consentimento.
- **O servidor pode pedir confirmação mesmo depois da primeira.** Ele lê o alvo na hora e manda resumo e impacto, que é o que a pessoa responde. O `confirmationId` nunca aparece para ela nem na saída, porque quem o tem completa a ação.
- **A pergunta diz a empresa ativa**, para o consentimento não cair na empresa errada.

## Catálogo de comandos

- **Os comandos vêm do servidor.** O catálogo em cache cai quando muda o ambiente, o login, a versão da CLI ou a empresa ativa. Nome desconhecido refaz a leitura uma vez, então uma tool nova funciona sem versão nova da CLI.
- **A empresa ativa fica fora do catálogo**, para uma nova leitura não a perder.
- **Propriedade com nome de flag já usada, ou começada por `no`, só entra por `--arg`.** O commander lê `--no-x` como a negação de `--x`.

## Arquivos de outros programas

- **`zoppy agent setup` faz cópia antes de mudar** e só mexe na entrada `zoppy`. Arquivo que ele não consegue ler nunca é reescrito.
- **O TOML do Codex é editado por linha**, sem gerar o arquivo de novo, para manter comentários e o resto como estavam.
- **O arquivo novo mantém o modo do antigo** (0600 quando não havia), porque essas configurações guardam tokens de outros servidores. Link simbólico continua link.
- **A chave de um roteiro vem do servidor**, então só `[a-z0-9-]` chega ao disco: ela não sai da pasta de destino.

## Acompanhamento e envio de planilha

- **Ctrl+C não cancela o trabalho no servidor.** A CLI para de perguntar, mostra o comando para voltar e sai com 130.
- **O ticket de envio vale uma vez.** A CLI faz as mesmas conferências do servidor antes de gastá-lo.
