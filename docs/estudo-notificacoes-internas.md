# Notificações internas de aprovação

Estudo para decisão de produto e implementação. Base local em `codex/approval-groups`. O comportamento em produção ainda precisa ser conferido.

## Recomendação inicial para reduzir uso do banco

Manter os e-mails. Começar com um sino de pendências no painel, sem consultas periódicas, tabela nova ou gravações de leitura. Reaproveitar o total myApprovalsTotal já calculado por `src/app/api/notas/minhas/route.ts` quando o painel carrega. Esse total segue os filtros da tela. Usar o número como indicador geral apenas para uma consulta sem filtros restritivos. Com filtros ativos ou sem total válido, mostrar o sino sem número. Conferir a exclusão de tarefas revogadas e etapas anteriores antes de usar a contagem.

Ao clicar, abrir Minhas aprovações sem filtros restritivos usando a navegação e paginação do painel. Reutilizar os resultados quando já estiver nessa visão. A troca de visão pode gerar as consultas normais da listagem. O contador representa notas pendentes, inclusive as já vistas. Uma tarefa nova aparece na próxima atualização do painel. A lista paginada atual não permite inferir as cinco atribuições mais recentes de todo o usuário.

Verificar no piloto que deixar a aba aberta e ociosa não dispara requisições do sino e que carregar o painel mantém a quantidade de consultas SQL. Comparar o consumo observado com o período anterior em horários de uso semelhantes. Não há estimativa de economia monetária sem medições.

As seções seguintes descrevem uma opção futura com histórico e leitura individual caso esses recursos justifiquem o custo adicional.

## Experiência com histórico individual

Ana recebe uma tarefa. O sistema mantém o e-mail e exibe um sino com contador no cabeçalho. Ao abrir o sino, Ana vê “NF 1234 aguarda sua aprovação”, fornecedor, etapa e tempo desde a atribuição. Ao selecionar o aviso, abre a nota no contexto de aprovação. Se voltar sem decidir, a tarefa continua em Minhas aprovações e o aviso já consta como lido.

- Exibir os cinco avisos mais recentes, com opção de ver todos, filtrar não lidos e marcar todos como lidos até o momento exibido.
- No celular, abrir uma lista que ocupe a largura disponível. Permitir navegação por teclado, indicar leitura também por texto e anunciar a contagem no nome acessível do sino.
- Contar avisos pessoais não lidos ainda válidos. Resolver o aviso automaticamente quando a tarefa terminar. Retirar avisos de atribuições revogadas, inclusive do histórico pessoal. Preservar a auditoria existente.
- Se o acesso mudar enquanto a lista estiver aberta, revalidar no servidor e informar “Esta tarefa não está mais disponível” sem revelar detalhes da nota.

## Cobertura

| Evento | Destinatário interno | Comportamento |
| --- | --- | --- |
| Primeira atribuição ou avanço de etapa | Cada responsável efetivamente atribuído | Um aviso por atribuição |
| Entrada em grupo com tarefa aberta | Novo responsável | Avisar apenas quem recebeu uma tarefa nova |
| Reabertura por dados inconsistentes | Responsáveis válidos da etapa reaberta | Novo aviso por revisão, mesmo com a mesma tarefa |
| Reenvio ou falha do e-mail | Nenhum aviso adicional | Manter o aviso original |

Começar pelos fluxos configuráveis. Em uma segunda fase, mapear comunicações de revisão, recusas, mudanças de status e fluxos legados. Definir o público de cada evento antes de habilitá-lo. Contatos externos continuam recebendo apenas e-mail. Push no dispositivo fica fora deste escopo.

## Como integrar

Em `prisma/schema.prisma`, WorkflowNotification controla a entrega por tarefa e NoteNotification registra o resultado do envio para uma lista de endereços. Nenhum deles guarda leitura individual. A consulta em `src/app/api/workflows/notifications/route.ts` é administrativa e deve permanecer restrita.

Para um piloto limitado às atribuições, seria possível registrar apenas recibos de leitura vinculados a WorkflowNotification. Isso acoplaria a caixa pessoal à retenção da fila de e-mail e dificultaria incorporar comunicações com vários destinatários. Recomenda-se uma tabela própria.

1. Adicionar UserNotification por migration aditiva, com id, managerId, tipo, invoiceId, taskId opcional, eventKey, createdAt, readAt e resolvedAt. Usar unicidade por managerId e eventKey e índice por destinatário, resolução, leitura e data. Consultar os dados da nota após validar acesso, sem copiar XML ou corpo do e-mail.
2. Em `src/lib/workflow/assignees.ts` e `src/lib/workflow/reopen.ts`, centralizar o registro dos dois canais na mesma transação da atribuição. Reutilizar a deduplicationKey do evento. A entrega posterior em `src/lib/workflow/notifications.ts` continua independente. Uma falha de gravação transacional pode bloquear a atribuição, por isso testar rollback e habilitar gradualmente.
3. Conferir conclusão, revogação, troca de etapa e sincronização de grupos. A reabertura atual busca todas as tarefas da última etapa. Validar revokedAt e elegibilidade antes de gerar avisos. Uma tarefa pode ser reutilizada, então encerrar o aviso da atribuição anterior sem reativá-lo.
4. Criar GET /api/notificacoes com cursor, filtro e total não lido, PATCH /api/notificacoes/[id]/leitura e POST /api/notificacoes/ler-todas. Derivar managerId da sessão em todas as operações, inclusive para ADMIN. Aplicar as mesmas permissões da nota e verificar tarefa atual, execução ativa, conclusão e revogação. Tornar leitura idempotente e limitar a operação coletiva ao instante retornado pelo servidor.
5. Integrar em `src/app/components/app-header.tsx`. Buscar o histórico sob demanda ao abrir a central. Evitar consultas periódicas mesmo nesta opção.

## Implantação e aceite

Ativar primeiro para um grupo piloto com eventos novos, sem disparar e-mails retroativos. As pendências anteriores continuam na listagem habitual. Se for necessário incluí-las, criar uma carga inicial idempotente exclusiva para a caixa interna.

- Simular falha e repetição do envio. Esperar um único aviso acessível mesmo durante a falha.
- Testar dois gestores e um ADMIN. Ler como um deles não altera os demais. Consultar ou marcar um ID alheio não revela dados nem altera registros.
- Testar saída e retorno ao grupo, conclusão por outro responsável e reabertura. Conferir contador, lista e acesso pelo link antigo.
- Validar que rollback não deixa avisos órfãos e que marcar todos preserva avisos recebidos depois da abertura.
- Conferir desktop e celular, atualização entre abas, teclado, lista vazia, indisponibilidade da API e abertura direta da nota. Medir latência da atribuição e custo das consultas no piloto.
