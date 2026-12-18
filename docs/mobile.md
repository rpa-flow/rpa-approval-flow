# Aprovações no celular

## Publicação

1. Aplicar a migration `20261218010000_mobile_push` com `npx prisma migrate deploy` no ambiente de destino antes de publicar a aplicação. Ela acrescenta uma tabela de inscrições, uma flag e índices. Tarefas antigas começam sem aviso pendente.
2. Para habilitar avisos, gerar uma vez o par VAPID em terminal privado com `npx web-push generate-vapid-keys`. Configurar no servidor `WEB_PUSH_PUBLIC_KEY`, `WEB_PUSH_PRIVATE_KEY` e `WEB_PUSH_SUBJECT` (por exemplo `mailto:suporte@example.com`). Não versionar as chaves. Manter o par estável para preservar inscrições. Sem configuração, a lista e as decisões continuam disponíveis.
3. Publicar em HTTPS. Conferir o processamento habitual de `/api/workflows/notifications/process`. O envio usa esse ciclo e as chamadas existentes de `processWorkflowNotifications`. Não há polling pelo celular.
4. Para suspender o envio, remover a configuração VAPID e republicar. As tarefas ainda ativas com envio pendente poderão ser processadas quando o serviço voltar.

## Instalação e uso

O ADMIN encontra as próprias tarefas em **Minhas pendências** e pode consultar **Aprovadas** e **Processadas**. ADMIN e GESTOR podem ativar avisos e decidir as próprias pendências pelas regras do fluxo.

### Teste de push do SA

Entre com o ADMIN definido em `SA_MANAGER_ID`. Em **Avisos neste aparelho**, ative os avisos e toque em **Enviar notificação de teste**. Confira a mensagem de teste no aparelho. A aceitação pelo serviço não garante exibição. A rota `POST /api/mobile/push/test` exige sessão SA e o cabeçalho `x-push-id` com o SHA-256 hexadecimal do endpoint da própria inscrição. Não cria tarefa, não processa a fila e não envia e-mails.

Abrir `/mobile` com a conta de gestor ou administrador. No Chrome Android, usar o menu para adicionar à tela inicial e escolher instalar. No iPhone, abrir no Safari, compartilhar e adicionar à Tela de Início. Manter a opção de abrir como aplicativo quando disponível. Abrir pelo ícone, entrar e ativar os avisos no fim da lista. A permissão é individual por aparelho. Usar **Sair** no aplicativo antes de trocar de conta. A expiração da sessão não cancela avisos. É preciso conexão para listar e decidir.

## Validação em homologação

Ao voltar ao aplicativo, o navegador consulta `/mobile/version`, gerado no build. Se a versão mudou, a página recarrega automaticamente. Com uma nota aberta, a atualização espera o retorno à lista. Durante o preenchimento do login, aguarda a autenticação. Sem conexão, a próxima retomada permite uma nova tentativa. Não há consulta periódica.

- Inscrever dois aparelhos de um gestor. Atribuir uma nova tarefa a ele, processar notificações e conferir o aviso genérico nos dois. O segundo processamento da mesma tarefa não deve reenviar. Falhas transitórias não têm repetição automática. Respostas 404 e 410 removem a inscrição.
- Tocar no aviso com sessão válida e expirada. Conferir a nota correta após login. Tentar outra conta sem a atribuição e conferir que a tarefa não abre.
- Verificar campos obrigatórios, escolha de grupo quando exigida, aprovação, recusa com justificativa e retirada da pendência. Reabrir ou reatribuir para testar novo aviso.
- Desativar os avisos em um aparelho e atribuir outra tarefa. Conferir que apenas o outro recebe. Validar também permissão negada, lista vazia e indisponibilidade de rede.
- Conferir os e-mails habituais. O resultado do processador de notificações continua descrevendo os e-mails e não confirma entrega push.
