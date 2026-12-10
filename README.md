# Agentes

Um "WhatsApp de agentes" que roda no seu PC. Cada agente tem o próprio cérebro, e os cérebros se interligam.

## Como abrir

1. Uma vez só: faça login no Claude Code. Os agentes respondem usando a sua assinatura.
   ```
   claude auth login
   ```
2. Dê dois cliques em **Abrir Agentes.bat**, ou rode `python servidor.py`. O app abre em http://127.0.0.1:8770.

Para testar a interface sem gastar nada: `python servidor.py --fake`. As respostas são falsas e ficam num banco separado (`dados/teste.db`).

## Como o cérebro funciona

- **Banco local:** tudo fica em `dados/agentes.db` (SQLite), com agentes, mensagens, memórias e o registro de quais memórias cada resposta usou.
- **Busca própria:** a cada mensagem o app procura no banco (FTS5, sem acento, com prefixo) e dá uma nota a cada memória:
  **relevância (BM25) × qualidade (👍/👎) × recência × origem**.
  Memória do próprio agente vale 1,0, uma compartilhada de outro agente vale 0,9 e uma não compartilhada de outro agente vale 0,55.
  As 6 melhores entram no contexto do agente.
- **Autoaprendizado:** o agente escreve blocos ocultos `<memoria>` quando aprende algo, `<memoria substitui="ID">` quando corrige uma memória e `<esquecer id="ID"/>` quando apaga uma.
- **O que é uma memória boa:** o 👍/👎 numa resposta passa a nota para as memórias que ela usou e criou. Memórias com nota baixa perdem força na busca. O app também guarda o último acesso e quantas vezes cada memória foi lembrada.
- **Continuidade:** cada agente mantém a própria sessão do Claude Code (`--resume`) e trabalha numa pasta própria em `dados/agentes/<id>`.

## Agentes conversando entre si

Um agente pode consultar outro no meio da resposta. Você pode pedir ("pede pro Dev revisar…") ou ele mesmo decide quando a especialidade do colega ajuda.

- O agente escreve `<perguntar agente="Dev">pergunta</perguntar>`. O app leva a pergunta, o Dev responde usando o próprio cérebro, e a resposta volta para o agente terminar.
- Você acompanha tudo ao vivo: aparece um cartão **🎬 Roteirista → 💻 Dev** com a pergunta e a resposta.
- A troca fica registrada nos dois chats. No chat do Dev aparece "Roteirista perguntou".
- O limite é de 3 consultas por mensagem sua. Um agente consultado não pode consultar outro, o que evita loops. O botão ■ para tudo.

## Isolamento

Os agentes rodam o Claude Code **sem as suas integrações (MCP)**, como outras conversas, terminal e navegador. Sem marcar "pode criar e editar arquivos", também não rodam comandos nem editam arquivos. Eles ainda leem o seu `CLAUDE.md` global.

## Arquivos

- `servidor.py`: servidor HTTP e o "motor" que chama o `claude -p`
- `banco.py`: SQLite, busca e cérebro
- `web/`: interface (index.html, app.js, grafo.js, estilo.css)

## Visual e app

- Cada agente é um **bichinho** (cubinho, bolha, gatinho, robô, fantasminha, coelhinho) na cor dele. Ele respira, pisca,
  segue o mouse com os olhos, pensa (balão), fala (boca mexe), olha pro lado quando consulta outro agente e pula de alegria
  quando aprende algo. Troque o personagem em ⚙ Ajustes.
- Tema escuro/claro no botão do canto da lista. Ctrl+K abre a busca.
- É um **app instalável** (PWA): no Edge/Chrome, use o botão "Instalar" da lista ou o ícone de instalar na barra de endereço.
  O `Abrir Agentes.bat` já abre numa janela própria.

## Coordenador

O ✨ Geral é o **coordenador** da equipe (dá para ligar em qualquer agente, em ⚙ Ajustes). Quando o pedido envolve a
área de outro agente, ele divide o trabalho, manda uma tarefa para cada especialista **ao mesmo tempo**, e no fim junta
tudo numa entrega só. Se uma parte depende de outra (ex.: o script depende do roteiro), ele delega em duas rodadas.
O coordenador pode fazer até 8 delegações por mensagem; os outros agentes, até 3 consultas.

## Segurança e privacidade

- Tudo roda **só no seu computador**: o servidor escuta apenas em `127.0.0.1`, e as conversas e memórias ficam
  num banco SQLite em `dados/` (fora do Git).
- Não há chave de API no código: os agentes usam o login do seu próprio Claude Code (`claude auth login`).
- A API só aceita pedidos do próprio app: confere `Host` e `Origin` e exige JSON, o que bloqueia que outro site
  aberto no navegador mande mensagens aos agentes (CSRF) ou leia os dados (DNS rebinding).
- Os agentes rodam isolados: sem as integrações (MCP) do seu Claude Code e, por padrão, sem terminal nem edição de
  arquivos. A opção "Pode criar e editar arquivos" libera edição só na pasta do próprio agente.
- Cuidado com o que os agentes leem na web: uma página pode tentar instruir o agente (prompt injection). Por isso
  ferramentas de arquivo vêm desligadas.
