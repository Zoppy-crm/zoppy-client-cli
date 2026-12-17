# zoppy-client-cli

CLI oficial da Zoppy (`@zoppy/cli`, binário `zoppy`). Opera a sua conta pelo terminal com o mesmo catálogo de tools do Copiloto e do MCP, com a mesma sessão e as mesmas permissões.

> Em desenvolvimento na milestone Atlas autônomo. O pacote ainda não está publicado no npm.

## Requisitos

- Node.js 22.12 ou superior.
- Conta Zoppy com acesso ao Copiloto.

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

O ambiente é a produção da Zoppy. O `login` descobre o servidor de autorização pelo MCP.

### Saída

- Em terminal, saída legível. Fora de terminal (pipe, agente, CI) ou com `--json`, JSON puro no stdout.
- stdout só leva dados; progresso, avisos e erros vão para o stderr (em JSON quando a saída é JSON).

### Confirmação

Tools `read` e `draft` executam direto. Tools `live`, `irreversible` ou de efeito que esta versão não conhece pedem confirmação `[y/N]` no terminal ou `--yes` fora dele.

### Códigos de saída

| Código | Significado                                        |
| ------ | -------------------------------------------------- |
| 0      | sucesso                                            |
| 1      | erro genérico                                      |
| 2      | argumento ou schema inválido (400/422)             |
| 3      | não autenticado ou sessão expirada (401)           |
| 4      | sem permissão (403) ou confirmação `--yes` ausente |
| 5      | não encontrado (404)                               |
| 6      | conflito (409)                                     |
| 7      | erro transitório ou de rede (429/5xx)              |

### Sessão

A sessão fica em `~/.config/zoppy/credentials.enc` (modo `0600`), cifrada com AES-256-GCM e chave derivada da máquina e do usuário do sistema. O access token é renovado sozinho pelo refresh token; a conexão dura até 7 dias e depois pede novo `zoppy login`.

## Desenvolvimento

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
