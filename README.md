# Tasks-manager
Um gerenciador de tarefas simples para organizar e gerenciar as demandas do trabalho de forma fácil, prática e organizada.

Dá para usar de dois jeitos:

- **Sem conta:** abra o arquivo `main.html` no navegador. Não é preciso instalar nada, e os dados ficam só naquele navegador.
- **Com conta:** ligue o servidor e entre com e-mail e senha. As mesmas tarefas aparecem em qualquer aparelho que alcance o servidor.

## Usar com conta
O servidor precisa do [Node.js](https://nodejs.org) 22.13 ou mais novo e de mais nada (o Node 22 avisa, em inglês, que o SQLite dele é experimental; pode ignorar). Na pasta do projeto:

```
node server/server.js
```

Abra o endereço que aparece no terminal (`http://localhost:8420`) e clique em **Criar conta**. O app funciona enquanto o servidor estiver ligado; se a conexão cair com a página aberta, dá para continuar usando, e as mudanças são enviadas quando ela voltar.

**Levar as tarefas que você já tem:** abra o `main.html` como antes, vá em **Configurações > Exportar** e, já dentro da conta, em **Configurações > Importar**.

### Abrir para outros aparelhos da rede
No PowerShell (Windows):

```powershell
$env:TASKS_HOST = "0.0.0.0"; node server/server.js
```

No Linux e no macOS:

```sh
TASKS_HOST=0.0.0.0 node server/server.js
```

O terminal mostra o endereço para usar nos outros aparelhos. O Windows pode perguntar se o Node.js pode receber conexões. Aberto para a rede, o cadastro fica fechado: quem cuida do servidor cria as contas (veja abaixo).

Sem HTTPS, as senhas passam pela rede sem proteção, então use assim só em uma rede de confiança.

### Usar pela internet
Deixe o servidor só neste computador (sem `TASKS_HOST`), ponha na frente dele, na mesma máquina, um proxy com HTTPS e informe o endereço público em `TASKS_PUBLIC_URL` (por exemplo, `https://tarefas.exemplo.com`).

No Caddy basta isto:

```
tarefas.exemplo.com {
    reverse_proxy 127.0.0.1:8420
}
```

No nginx, dentro do `server` que já tem o certificado:

```
location / {
    proxy_pass http://127.0.0.1:8420;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    client_max_body_size 2m;
}
```

O `X-Forwarded-For` informa de onde vem cada pessoa: sem ele, as senhas erradas de uma bloqueiam as outras. Cada conta guarda até 1 MB; o `client_max_body_size` faz o aviso certo aparecer se alguém passar disso.

### Cuidar das contas
```
node server/admin.js listar
node server/admin.js criar pessoa@exemplo.com "Nome da Pessoa"
node server/admin.js nova-senha pessoa@exemplo.com
node server/admin.js copia D:\copias\tarefas-2026-12-22.db
```

- `criar` e `nova-senha` mostram uma senha provisória, que a pessoa troca em **Configurações**. Não há recuperação de senha por e-mail. Quem errou a senha dez vezes seguidas precisa esperar até 15 minutos, mesmo com a senha nova.
- `copia` grava uma cópia de segurança, mesmo com o servidor ligado. Ela não passa por cima de um arquivo que já existe, então ponha a data no nome, e guarde em outro disco ou aparelho. Para voltar a uma cópia, pare o servidor, tire da pasta de dados os arquivos que começam com `tasks.db` e ponha a cópia lá com o nome `tasks.db`.

### Configurar o servidor
Por variáveis de ambiente, todas opcionais:

| Variável | O que faz | Sem ela |
| --- | --- | --- |
| `TASKS_HOST` | Endereço em que o servidor atende; `0.0.0.0` abre para a rede | Só este computador |
| `TASKS_PORT` | Porta | `8420` |
| `TASKS_DATA_DIR` | Pasta do banco de dados | `.tasks-manager`, na pasta do usuário |
| `TASKS_PUBLIC_URL` | Endereço público, quando há um proxy com HTTPS na frente | Nenhum |
| `TASKS_REGISTRATION` | `open` deixa qualquer pessoa criar conta; `closed`, não | Aberto só neste computador; fechado na rede ou na internet |

Se usar `TASKS_DATA_DIR`, use a mesma nos comandos de `server/admin.js`.

## Como usar
- **Criar tarefa:** digite o nome no campo principal e pressione Enter.
- **Nomes recentes:** ao clicar no campo de nome aparecem os últimos nomes criados; clique em um para reaproveitá-lo ou no × para tirá-lo da lista (a tarefa não é apagada). Pelo teclado, a seta para baixo entra na lista e Esc volta ao campo.
- **Editar:** mude status, prioridade, urgência ou descrição. As mudanças ficam pendentes (borda amarela) até você clicar em **Salvar**; com várias mudanças, o botão vira **Salvar tudo** e aplica todas de uma vez. **Cancelar** desfaz.
- **Concluir:** clique no nome da tarefa ou escolha o status "Concluída". O nome fica riscado na hora; ao salvar, a tarefa vai para o fim da lista.
- **Timer:** digite os minutos e pressione Enter para iniciar. Use Pausar/Continuar e Reiniciar.
- **Lembretes rápidos:** o bloco de notas à esquerda salva sozinho enquanto você digita.
- **Resumo:** mostra quantas tarefas há em cada status, com os nomes e o progresso.
- **Largura das colunas:** em telas largas, lembretes, tarefas e resumo ficam em 3 colunas. Arraste as divisórias entre elas para os lados (duplo clique na divisória restaura a largura padrão). A largura escolhida fica salva.

### Configurações
O botão fica no alto, à direita.

- **Tema:** Escuro, Claro ou Cinza. Com conta, o tema acompanha você nos outros aparelhos.
- **Tamanho da interface:** aumenta ou diminui tudo de uma vez, de 70% a 250%. **Ajustar à largura da tela** escolhe o tamanho mais perto de 100% em que não sobra espaço dos lados; numa janela um pouco estreita ele pode ser menor. O tamanho fica guardado neste aparelho, um para cada tela.
- **Conta:** mudar nome, e-mail e senha, sair, sair dos outros aparelhos e excluir a conta.
- **Dados:** exportar tudo para um arquivo e importar de volta. Importar acrescenta ao que já existe, sem apagar nada.

### Várias abas e vários aparelhos
Abas abertas no mesmo navegador se mantêm iguais. Com conta, cada aparelho busca as novidades ao abrir, ao voltar para a página e a cada 30 segundos.

O que você estiver editando não se perde quando chega uma mudança de outro lugar. Se a mesma informação de uma tarefa mudar em dois lugares ao mesmo tempo, nenhuma das versões se perde: uma fica na tarefa e a outra vira uma cópia com "(conflito)" no nome, para você escolher.

Os timers usam a hora de cada aparelho. Se o relógio de um deles estiver errado, o timer termina antes ou depois da hora nele.

## Desenvolvimento
`npm test` roda os testes (não é preciso instalar nada). As páginas são `main.html` e `login.html`; o servidor fica em `server/` e usa só o que vem com o Node.js. `tasks-doc.js`, com o formato dos dados, é usado pelos dois lados.
