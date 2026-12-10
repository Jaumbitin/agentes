# Agentes

Um app de mensagens em que, em vez de pessoas, você conversa com agentes de IA. Cada um tem sua função, sua
personalidade e, principalmente, sua própria memória. Eles lembram do que você contou semanas atrás, aprendem
com as conversas e conseguem pedir ajuda uns aos outros.

A ideia surgiu vendo um amigo montar algo parecido. Fiquei com vontade de saber até onde dava para ir sem
servidor na nuvem, sem banco externo e sem nenhuma dependência além do Python. O resultado roda inteiro no
meu computador: um servidor HTTP da biblioteca padrão, um arquivo SQLite e uma interface em HTML, CSS e
JavaScript puro.

## O que ele faz

Cada agente aparece numa lista, como contatos. Abro a conversa com o Roteirista, peço um roteiro, e ele
responde em tempo real. Se no meio do caminho precisar de um script, ele mesmo chama o Dev, e eu vejo a
conversa dos dois acontecendo num cartão dentro do chat.

Um dos agentes pode ser marcado como coordenador. No meu caso é o Geral. Quando peço algo grande, tipo "um
short sobre acordar cedo e um script que calcule a duração da narração", ele divide o trabalho, manda cada
parte para quem entende do assunto, os dois trabalham ao mesmo tempo, e no fim ele junta tudo numa resposta
só. Se uma parte depende da outra, ele faz em duas rodadas.

Cada agente é desenhado como um bichinho em SVG: um cubo, uma bolha, um gato, um robô, um fantasma ou um
coelho, na cor que você escolher. Não é só enfeite. O bichinho mostra o que o agente está fazendo: pensa
com um balãozinho, mexe a boca enquanto escreve, olha para o lado quando está consultando um colega e dá
um pulo quando aprende alguma coisa nova.

## Como a memória funciona

Essa é a parte que mais me divertiu.

Todo texto vai para um banco SQLite com busca de texto completo (FTS5). Quando chega uma mensagem, o app
procura as memórias mais parecidas e dá uma nota para cada uma, multiplicando quatro coisas:

- a relevância da busca (BM25);
- a qualidade, que vem do joinha ou do polegar para baixo que você dá nas respostas;
- a recência, para memórias usadas há pouco tempo pesarem um pouco mais;
- a origem: a memória do próprio agente vale mais que a de um colega.

As seis melhores entram no contexto do agente antes de ele responder.

O agente não depende de mim para aprender. Quando percebe algo que vale guardar, escreve um bloco escondido
na resposta, e o app grava aquilo como memória nova. Do mesmo jeito ele corrige memórias velhas ou apaga as
que estavam erradas. Se eu avalio mal uma resposta, as memórias que ela usou perdem força na próxima busca.

Os cérebros são ligados. Um agente pode marcar uma memória como compartilhada, e aí todos passam a enxergar.
Tem um painel que mostra tudo isso: a lista de memórias com quantas vezes cada uma foi lembrada, quando foi
usada pela última vez e a nota, e também um grafo que mostra como as memórias se conectam entre agentes.

## Por baixo

Os agentes usam o Claude Code em modo não interativo (`claude -p`), com a assinatura de quem roda o app.
Não tem chave de API no código. Cada agente tem a própria sessão e a própria pasta de trabalho, e a resposta
chega na tela por Server-Sent Events, palavra por palavra.

```
servidor.py     servidor HTTP, o motor que chama o Claude Code e a troca entre agentes
banco.py        SQLite, busca, pontuação e o cérebro
web/            interface: index.html, app.js, bichinhos.js, grafo.js, estilo.css
```

Algumas decisões que tomei no caminho:

- Nada de framework. A interface atualiza só o que mudou na tela, então uma mensagem que já apareceu não
  anima de novo enquanto a próxima chega.
- As consultas em paralelo rodam em threads. Pedidos para o mesmo agente entram em fila, para ele não
  responder duas coisas ao mesmo tempo com a mesma sessão.
- O app é um PWA. Dá para instalar e abrir numa janela própria, sem a barra do navegador.

## Segurança

Como o servidor fica aberto no `localhost`, a primeira versão tinha um problema sério: qualquer site aberto
no navegador podia mandar pedidos para ele e fazer os agentes trabalharem com a minha conta. Hoje a API
confere de onde vem cada pedido (cabeçalhos `Host` e `Origin`) e só aceita JSON. Isso barra tanto o CSRF
quanto o DNS rebinding. O servidor só escuta em `127.0.0.1`.

Os agentes rodam sem as integrações (MCP) do Claude Code e, por padrão, sem terminal e sem poder editar
arquivos. Dá para liberar a edição por agente, e aí ele mexe só na pasta dele. Um aviso honesto: quando um
agente pesquisa na web, a página pode tentar dar ordens a ele (prompt injection). É mais um motivo para
deixar as ferramentas de arquivo desligadas.

As conversas e as memórias ficam em `dados/`, que está no `.gitignore`.

## Para rodar

Você precisa de Python 3 (testei no 3.14) e do [Claude Code](https://docs.anthropic.com/claude-code)
instalado e logado:

```
claude auth login
python servidor.py
```

O app abre em `http://localhost:8770`. No Windows, o `Abrir Agentes.bat` faz isso e já abre numa janela de
app.

Para mexer na interface sem gastar nada, use `python servidor.py --fake`. As respostas são inventadas e
ficam num banco separado.

## Limitações

- Cada mensagem custa uma chamada ao Claude. Um pedido coordenado que passa por três agentes custa umas
  três vezes mais.
- Um agente consultado não consulta outro, para não virar uma conversa infinita.
- A busca é por palavras, não por significado. Funciona bem para o meu uso, mas não acha sinônimos que
  nunca apareceram no texto.
