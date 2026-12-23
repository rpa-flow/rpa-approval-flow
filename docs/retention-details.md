# Detalhamento de retenções

A consulta autenticada GET /api/notas/[id] acrescenta retentionDetails com items (label e amount decimal em string) e status complete, partial ou unavailable. A autorização da nota permanece a mesma. O XML não é enviado ao navegador para montar o hint.

O detalhamento identifica os campos federais explícitos vRetIRRF, vRetCSLL, vRetINSS, vRetCP, vRetPIS e vRetCOFINS do layout nacional. Os valores vPis e vCofins entram em items somente com tpRetPisCofins = 1 e quando não há valor explícito correspondente, evitando duplicação. Valores ausentes, inválidos ou não positivos não geram itens retidos.

A soma é comparada em centavos com o total exibido. Divergências são sinalizadas como composição não confirmada. O ISS entra na soma com tpRetISSQN 2 ou 3. Com código 1, aparece separadamente. O layout ABRASF não tem detalhamento. A consulta não altera o XML nem grava valores no banco.

## PIS e COFINS

O detalhe da nota e Lançamentos usam o mesmo componente. O controle Ver retenções usa details/summary e pode ser aberto por mouse, toque ou teclado.

- Conforme a [NT 007, página 6](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc/nt-007-se-cgnfse-v1-0.pdf/%40%40display-file/file#page=6), os códigos 0, 2 e 8 indicam que PIS e COFINS não foram retidos. Os códigos 5 e 9 indicam COFINS não retido. Os códigos 6 e 7 indicam PIS não retido.
- O campo opcional `nonWithheldContributions` lista essas contribuições separadamente. A tela mostra retenção de R$ 0,00 e, em Valor no XML, o `xmlAmount` de vPis ou vCofins. Valor ausente ou inválido aparece como “Não informado”. Zero explícito permanece R$ 0,00. Sem código reconhecido ou com retenção explícita conflitante, não se presume retenção zero.
- Para grupos em vRetCSLL, a descrição tem prioridade quando identifica todas as parcelas e a soma confere. No código 3, sem detalhamento conflitante, `socialEstimate` pode mostrar uma composição estimada sobre o serviço. A soma das parcelas deve coincidir com o grupo e a soma das retenções deve coincidir com os totais do XML e da tela.
- Nem as contribuições não retidas nem a estimativa acrescentam valores à soma de `items`. O campo `status` continua descrevendo apenas a conciliação das retenções.
