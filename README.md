# zoppy-client-cli

CLI oficial da Zoppy (`@zoppy/cli`, binário `zoppy`). Opera a sua conta pelo terminal com o mesmo catálogo de tools do Copiloto e do MCP, com a mesma sessão e as mesmas permissões.

> Em beta na milestone Atlas autônomo: as versões saem na dist-tag `beta` do npm; a `latest` vem no fechamento da milestone.

## Requisitos

- Node.js 22.12 ou superior, no Linux ou no macOS.
- Conta Zoppy com acesso ao Copiloto.

## Instalação

```sh
npm install -g @zoppy/cli@beta
zoppy --version
```

Sem instalar: `npx @zoppy/cli@beta <comando>`.

## Agentes de IA

`zoppy agent setup <agente>` liga o seu agente ao MCP remoto da Zoppy (`https://mcp.zoppy.com.br/mcp`); o agente autentica no navegador na primeira vez. Não precisa de `zoppy login`.

| Agente           | Arquivo alterado                                                            |
| ---------------- | --------------------------------------------------------------------------- |
| `claude-code`    | `~/.claude.json` (`mcpServers.zoppy`)                                       |
| `cursor`         | `~/.cursor/mcp.json` (`mcpServers.zoppy`)                                   |
| `codex`          | `~/.codex/config.toml` (`[mcp_servers.zoppy]`; respeita `CODEX_HOME`)       |
| `vscode`         | `mcp.json` do usuário do VS Code (`servers.zoppy`)                          |
| `claude-desktop` | `claude_desktop_config.json` (via `npx mcp-remote`, que faz a autenticação) |

```sh
zoppy agent setup claude-code
zoppy agent setup codex --json
zoppy agent setup cursor --config ./.cursor/mcp.json   # config do projeto, em vez da do usuário
```

Só a entrada `zoppy` muda, e nela só o transporte (`url`, `type`, `command`, `args`): cabeçalhos e outros campos seus ficam. O resto do arquivo também fica como estava, inclusive os comentários do TOML do Codex. Rodar de novo com tudo igual não grava nada; quando há mudança, o arquivo anterior é copiado antes para `<arquivo>.zoppy-backup-<data>`. Um arquivo com comentários (JSONC), ou um TOML com o servidor em chave pontilhada ou tabela inline, não é reescrito: o comando sai com `1` e mostra o trecho para colar à mão. No Claude Code, feche o app antes: ao sair, ele regrava o `~/.claude.json`. `--url` troca o endereço do MCP (o padrão segue o ambiente, inclusive `ZOPPY_MCP_URL`).

### Skills

`zoppy skills install` grava os roteiros curados da Zoppy (os mesmos do Copiloto) como skills: um `zoppy-<roteiro>/SKILL.md` por roteiro em `./.claude/skills`, ou no diretório de `--target`. Usa a sessão do `zoppy login`.

```sh
zoppy skills install
zoppy skills install --target ~/.claude/skills --json
```

Rodar de novo atualiza só o que mudou; skills que não começam com `zoppy-` não são tocadas. Dois roteiros cujas chaves viram o mesmo nome ganham um sufixo curto, estável, tirado da chave.

## Uso

```sh
zoppy login                 # abre o navegador (OAuth 2.1 + PKCE) e conecta a CLI
zoppy whoami                # usuário, empresa ativa e escopos
zoppy tools list            # tools disponíveis para a sua sessão
zoppy tools list --domain segmentos
zoppy schema list           # JSON Schema, efeito e cliPath de uma tool
zoppy call list --arg resource=segments
zoppy call create_segment --input segmento.json
zoppy call accept_opportunity --input aceite.json --yes
zoppy logout                # revoga o acesso no servidor e apaga a sessão local
```

### Comandos do catálogo

Cada tool vira um comando pelo seu `cliPath`, com uma flag por propriedade do `inputSchema` (`segmentId` vira `--segment-id`). `--input`, `--arg` e `--yes` valem em todos; as flags sobrescrevem o `--input`.

```sh
zoppy account whoami
zoppy segments create --input segmento.json
zoppy resources list --resource segments
zoppy workflows update --id <id> --name "Boas-vindas" --yes
zoppy segments --help       # comandos do grupo, gerados do catálogo
```

Tool cuja única entrada obrigatória é um texto também aceita o valor na posição: `zoppy tasks get <taskId>` é o mesmo que `zoppy tasks get --task-id <taskId>`. Propriedade chamada `no...` (que o terminal leria como negação de outra flag) ou com nome de flag global fica só no `--arg`.

Tool nova publicada na Zoppy aparece como comando sem atualizar a CLI. O catálogo fica em cache por até 1 hora em `~/.cache/zoppy/manifest-<ambiente>.json` (ou em `$XDG_CACHE_HOME/zoppy`, ou em `$ZOPPY_CACHE_DIR`), ao lado de `company-<ambiente>.json`, que guarda a última empresa ativa vista. Ele é relido quando muda o login, o escopo, a empresa ativa ou a versão da CLI, quando o comando digitado não está no cache e quando o servidor diz que a tool não existe. Depois do login, até a primeira resposta que traz a empresa ativa (`zoppy whoami` ou qualquer tool), ele é lido a cada comando. Para forçar a releitura, use `zoppy tools list --refresh`. Se o cache não puder ser gravado (disco cheio, sem permissão), o comando segue normalmente e a CLI avisa no stderr; o catálogo anterior pode valer até a próxima releitura.

### Empresa ativa (operador Zoppy)

```sh
zoppy company list --search loja
zoppy company use <companyId> --yes
```

Só para a persona GLOBAL. Assumir uma empresa tem efeito real, então segue a mesma regra de confirmação: pergunta no terminal e exige `--yes` fora dele. Depois da troca, o catálogo é relido para a empresa nova; se o cache não puder ser gravado, a próxima confirmação ainda pode mostrar a empresa anterior: confira com `zoppy whoami`.

O ambiente é a produção da Zoppy. O `login` descobre o servidor de autorização pelo MCP.

### Tarefas do Copiloto

```sh
zoppy tasks start --kind analyst --brief "Como foram as vendas do mês?"
zoppy tasks get <taskId> --watch            # progresso no stderr, resultado final no stdout
zoppy tasks get <taskId> --watch --interval 5
zoppy tasks pause <taskId>
zoppy tasks resume <taskId> --answer "Clientes VIP"   # responde à pergunta da tarefa
zoppy tasks cancel <taskId>
```

O pedido vai em `--brief` (o nome do campo no catálogo). `--watch` relê a tarefa a cada `--interval` segundos (padrão 3, mínimo 1) e escreve uma linha no stderr a cada mudança de status ou de passo. Concluída, sai com 0. Se falhar, for cancelada ou pausada, o estado final vai para o stdout e a CLI sai com 1, com o motivo no erro. Se a tarefa parou para perguntar, o erro traz a pergunta, as opções e o comando para responder (`zoppy tasks resume <taskId> --answer "..."`); no stdout, a pergunta vem em `question`. Ctrl+C só para de acompanhar (saída 130), sem esperar a leitura em curso: a tarefa continua, e a mensagem diz como pausar ou cancelar. Se o estado final já tinha chegado, ele vai para o stdout e a saída continua 130. Falha passageira (rede, 429, 5xx ou resposta sem a tarefa) é repetida até 3 vezes seguidas, com aviso no stderr; na quarta, a CLI sai com 7.

Tools assíncronas (gerar campanha, prévia de segmento) respondem "processando" com uma diretiva `poll`. A CLI consulta a mesma operação até o resultado, com o progresso no stderr, e devolve só o resultado. Pronta, sai com 0. Se falhar, inclusive já na primeira resposta, a resposta vai para o stdout e a CLI sai com 1, com o motivo no erro. Se não terminar em 30 consultas, sai com 7. Se a diretiva apontar para uma tool que a CLI não reconhece como consulta, ela não é chamada e a saída é 8. `zoppy call poll ...` também espera até o resultado. Ctrl+C deixa o trabalho rodando e mostra o `zoppy call poll ...` para buscar o resultado depois; se o resultado já tinha chegado, a CLI o mostra e também sai com 130.

### Importar planilha

```sh
zoppy imports upload ./clientes.csv --json
```

Pede o ticket de envio (`request_upload_url`), confere formato (CSV ou XLSX) e tamanho antes de gastar o ticket, envia o arquivo e espera a análise. A saída é o mapeamento de colunas para revisar (`get_import_mapping`), com o `draftId` do rascunho. O ticket não aparece na saída.

Se a análise falhar, o rascunho vai para o stdout e a saída é 1. Se ainda estiver em análise depois de cerca de um minuto, a saída é 7. Com Ctrl+C, a saída é 130. Nos três casos, a mensagem traz o `draftId` e o comando para consultar depois (`zoppy imports mapping get <draftId>`). Se o resultado já tinha chegado no Ctrl+C, ele vai para o stdout e a saída continua 130.

Se a resposta do envio vem sem o `draftId`, a saída é 8 e a planilha não é reenviada: o rascunho pode ter sido criado, então confira antes de repetir.

### Saída

- Em terminal, saída legível. Fora de terminal (pipe, agente, CI) ou com `--json`, JSON puro no stdout; `--help` e `--version` continuam em texto.
- No JSON, caractere que agiria no terminal (controle de 8 bits, quebra de linha e direção Unicode) sai como `\uXXXX`, também em pipe. O valor lido do JSON é o mesmo.
- stdout só leva dados; progresso, avisos e erros vão para o stderr.
- Quando a saída é JSON, todo erro (argumento, confirmação, HTTP ou execução) sai na última linha do stderr no mesmo formato: `{"error":{"message":"...","exitCode":2,"details":{}}}`. `details` só aparece quando há. Progresso e avisos são linhas de texto antes dela.
- `--fields task.status,task.summary`: só esses caminhos dos dados (com ponto para descer; numa lista, vale para cada item). Sem `--fields`, a saída é o envelope `{ data, activeCompany }`. Ao chamar uma tool (`zoppy call` ou comando do catálogo), se a resposta vem sem `data`, o stdout traz `null`, a saída é 0 e um aviso no stderr diz que os campos não vieram. O `whoami` não tem esse aviso.
- `--quiet`: sem progresso no stderr; erros continuam saindo.
- `--verbose`: cada requisição HTTP no stderr (método, URL, cabeçalhos, corpo, status e tempo). Bearer, refresh token, ticket de upload, `confirmationId`, código e verifier do OAuth aparecem como `[redacted]`; do arquivo enviado, só o nome e o tamanho.
- As opções globais valem antes ou depois do comando.

### Confirmação

Tools `read` e `draft` executam sem pergunta da CLI. Tools `live`, `irreversible` ou de efeito que esta versão não conhece pedem confirmação `[y/N]` no terminal ou `--yes` fora dele.

No terminal, a pergunta mostra a empresa ativa (a última vista pela CLI, se houver). Algumas tools só sabem o efeito na hora (editar um workflow ativo é `live`, editar um rascunho não). Nesse caso o servidor pede confirmação, e a CLI mostra o resumo e o impacto quando o servidor os manda e pergunta no terminal. Em regra a pergunta é uma só: quando o servidor sempre confirma a tool (`alwaysConfirms: true` no catálogo, em efeito `live` ou `irreversible`), vale a dele; quando não garante confirmação (incluindo API antiga sem `alwaysConfirms`, `false` ou efeito desconhecido), vale a parada local da CLI — e, no terminal, quem confirmou essa pergunta não é perguntado de novo se o servidor ainda pedir confirmação na mesma chamada, desde que a empresa ativa fosse conhecida na pergunta e continue sendo a mesma depois do desafio (se era desconhecida, ficou desconhecida — como em `company use`, que esquece a empresa antes do envio — ou mudou em outro terminal, a CLI faz a pergunta do servidor mostrando a empresa atual quando conhecida). Para saber qual, a CLI relê o catálogo antes de perguntar; tools `read`, `draft` ou de efeito desconhecido dispensam essa releitura, e se a releitura falhar a ferramenta não é chamada e a CLI sai com o código da falha. Uma tool `draft` ainda pode receber a pergunta do servidor quando a edição atinge algo em uso, como um workflow ativo; criar um rascunho novo não pergunta. Com `--yes`, nenhuma das duas aparece, e o resumo do servidor vai para o stderr. Fora do terminal, sai com 4 sem `--yes`: em ações sujeitas à confirmação local (`live`, `irreversible` ou efeito desconhecido), a CLI só consulta o servidor antes de sair — mostrando o resumo e o impacto quando o servidor os manda (em JSON, `details` traz `summary` e `impact` quando presentes, além de `effect`), sem executar a ação nem expor o identificador da confirmação — quando o catálogo traz `alwaysConfirms: true` (em `live` ou `irreversible`); caso contrário (inclusive em API antiga sem `alwaysConfirms`), sai com 4 sem chamar a ferramenta. Ações `draft` não passam pela confirmação local e chamam o servidor direto: quando o alvo exige confirmação (como editar um workflow ativo), também mostram o resumo e o impacto do servidor e saem com 4 sem executar. Confirmado, a CLI repete a chamada com o identificador da confirmação, sem flag de token para você preencher. Se o alvo mudou entre a confirmação e a execução, nada é alterado e a CLI sai com 6.

### Códigos de saída

| Código | Significado                                                                               |
| ------ | ----------------------------------------------------------------------------------------- |
| 0      | sucesso                                                                                   |
| 1      | erro genérico                                                                             |
| 2      | argumento ou schema inválido (400/413/422)                                                |
| 3      | não autenticado ou sessão expirada (401)                                                  |
| 4      | sem permissão (403) ou confirmação `--yes` ausente                                        |
| 5      | não encontrado (404)                                                                      |
| 6      | conflito (409) ou login refeito em outro terminal antes da próxima etapa do comando       |
| 7      | erro transitório ou de rede (429/5xx), ou resposta 200 fora do formato da API             |
| 8      | alteração em andamento ou de resultado incerto: confira o estado antes de repetir         |
| 130    | Ctrl+C no `--watch`, no `poll` ou na análise da planilha, mesmo com o resultado no stdout |

### Sessão

A sessão fica em `~/.config/zoppy/credentials.enc` (modo `0600`), cifrada com AES-256-GCM. A chave fica no keychain do sistema (Keychain do macOS; no Linux, o Secret Service do GNOME Keyring ou KWallet, via `secret-tool`). Sem keychain disponível (servidor sem D-Bus, contêiner, Windows) ou com `ZOPPY_NO_KEYCHAIN=1`, a chave é derivada da máquina e do usuário do sistema; o `zoppy login` diz qual das duas foi usada. O `zoppy logout` da última sessão apaga o arquivo e a chave. O access token é renovado sozinho pelo refresh token; a conexão dura até 7 dias e depois pede novo `zoppy login`.

## Desenvolvimento

O porquê das escolhas de sessão, confirmação e catálogo está em [docs/decisoes.md](docs/decisoes.md).

```sh
npm ci
npm run build
npm test
npm run lint
npm run typecheck
```

Para apontar para outro MCP da Zoppy (ambiente interno), a sessão fica com o host como nome:

```sh
ZOPPY_MCP_URL=https://<host-do-mcp>/mcp zoppy login
```

Para apontar para uma zoppy-api local, sem MCP:

```sh
ZOPPY_API_URL=http://localhost:8080 ZOPPY_MCP_RESOURCE=http://localhost:3000/mcp zoppy login
```
