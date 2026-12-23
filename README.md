# Tasks-manager
Um gerenciador de tarefas simples para organizar e gerenciar as demandas do trabalho de forma fácil, prática e organizada.

## Como usar
Abra o arquivo `main.html` no navegador. Não é preciso instalar nada.

- **Criar tarefa:** digite o nome no campo principal e pressione Enter.
- **Nomes recentes:** ao clicar no campo de nome aparecem os últimos nomes criados; clique em um para reaproveitá-lo ou no × para tirá-lo da lista (a tarefa não é apagada). Pelo teclado, a seta para baixo entra na lista e Esc volta ao campo.
- **Editar:** mude status, prioridade, urgência ou descrição. As mudanças ficam pendentes (borda amarela) até você clicar em **Salvar**; com várias mudanças, o botão vira **Salvar tudo** e aplica todas de uma vez. **Cancelar** desfaz.
- **Concluir:** clique no nome da tarefa ou escolha o status "Concluída". O nome fica riscado na hora; ao salvar, a tarefa vai para o fim da lista.
- **Timer:** digite os minutos e pressione Enter para iniciar. Use Pausar/Continuar e Reiniciar.
- **Lembretes rápidos:** o bloco de notas à esquerda salva sozinho enquanto você digita.
- **Resumo:** mostra quantas tarefas há em cada status, com os nomes e o progresso.
- **Largura das colunas:** em telas largas, lembretes, tarefas e resumo ficam em 3 colunas. Arraste as divisórias entre elas para os lados (duplo clique na divisória restaura a largura padrão). A largura escolhida fica salva.

Os dados ficam salvos no próprio navegador (localStorage). Se o app estiver aberto em mais de uma aba, elas se mantêm sincronizadas.
