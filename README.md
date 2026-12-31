# Placetech Gestão (placegestao)

Sistema de gestão para assistência técnica e loja de celulares. Inclui acesso com Supabase Auth, painel, cadastro de clientes, serviços, estoque, PDV e fluxo preparado para NFC-e.

## Rodar localmente

1. Instale o Node.js (18 ou superior).
2. Copie `.env.example` para `.env.local` e informe a URL do projeto Supabase e a chave publicável (`anon`).
3. Execute `npm install` e, em seguida, `npm run dev`.

Não use a chave `service_role` no navegador nem a envie para o repositório.

## Preparar o Supabase

1. Aplique as migrations pendentes em `supabase/migrations` em ordem cronológica, incluindo `20261228150000_purchase_receipts.sql`, `20261228160000_suppliers.sql` e `20261228170000_product_images.sql`. Antes da migration de documentos, verifique e resolva eventuais CPFs/CNPJs duplicados: ela será recusada se houver duplicidades. Se migrations foram executadas manualmente pelo SQL Editor, confira e sincronize o histórico do Supabase antes de usar a CLI; não execute novamente migrations já aplicadas.
2. Em **Authentication → Users**, crie os usuários da equipe. O perfil é criado automaticamente quando o usuário é criado; o acesso ao sistema usa e-mail e senha do Supabase Auth.
3. Configure a URL local/de produção em **Authentication → URL Configuration** conforme seu ambiente.
4. As tabelas ficam protegidas por RLS e só usuários autenticados podem consultar os dados. O registro de venda usa uma função transacional que confere e baixa o estoque compartilhado e cria as parcelas a receber.

## Configurações

O módulo **Configurações** permite cadastrar uma matriz e suas filiais após aplicar `20261230200000_company_establishments.sql`. Todos os usuários autenticados podem consultar os dados; somente administradores e gerentes podem cadastrar ou editar. O CNPJ é enviado à BrasilAPI para buscar dados públicos, mas os regimes devem ser informados e revisados com a contabilidade. A opção IBS/CBS no Simples inclui a data de início informada; o cadastro não mantém histórico e não formaliza a opção perante órgãos fiscais.

A migration `20261230210000_require_headquarters_state_registration.sql` torna obrigatória a inscrição estadual da matriz. Uma matriz já cadastrada sem inscrição continua disponível, mas deverá ser corrigida ao salvar alterações; a inscrição estadual das filiais permanece opcional.

Em **Configurações**, a seção WhatsApp informa o funcionamento atual: mensagens de OS são abertas para envio manual no WhatsApp. Não há conexão por QR Code nem envio automático. Uma conexão compartilhada para avisos de OS e financeiro, incluindo cobranças, pagamentos e comprovantes, fica para implementação futura; o módulo financeiro permanece experimental.

**Atenção:** cadastrar filiais não separa estoque, clientes ou operações. A aplicação ainda não usa esses cadastros para cálculo de tributos ou emissão de NF-e, NFC-e ou NFS-e e não recebe certificados digitais ou senhas. Configurações de clientes, estoque e emissão fiscal permanecem futuras. Não utilize o cadastro como comprovação de conformidade fiscal. Referências: [Receita Federal — IBS e CBS](https://www.gov.br/receitafederal/pt-br/assuntos/noticias/2025/dezembro/comunicado-conjunto) e [orientação sobre a opção no Simples Nacional](https://www.gov.br/memp/pt-br/assuntos/noticias/receita-federal-alerta-comeca-hoje-o-prazo-para-opcao-pelo-simples-nacional-e-para-a-escolha-do-modelo-de-recolhimento-do-ibs-e-da-cbs-em-2027).

Novos clientes exigem CPF válido para pessoa física ou CNPJ válido para pessoa jurídica, sem duplicidades. Clientes antigos sem documento válido devem ser atualizados antes de serem usados em novas OS ou vendas. Vendas sem cliente identificado continuam permitidas, exceto nas formas que já exigem cliente.

Na página **Clientes**, é possível consultar os dados e o histórico de vendas PDV/NFC-e, rascunhos de NF-e e ordens de serviço, editar o cadastro e marcar o cliente como inativo. Inativos não podem ser usados em novas vendas ou OS; reative-os no cadastro quando necessário. Clientes com vendas, OS, rascunhos de NF-e ou contas vinculadas não podem ser excluídos. O histórico de OS respeita as permissões de acesso do usuário.

Na listagem de clientes, as abas separam pessoas físicas e jurídicas. A busca pode abranger todos os dados ou ser limitada a nome, CPF/CNPJ e inscrições, telefone, e-mail ou endereço; documentos e telefones podem ser pesquisados com ou sem pontuação.

Ao digitar o CEP no cadastro ou edição de clientes, o número do CEP é enviado ao ViaCEP para preencher endereço, bairro, cidade, UF e código IBGE. Informe número e complemento e confira os dados; CEPs genéricos podem não trazer todos os campos. Se a consulta falhar ou o CEP não for encontrado, preencha o endereço manualmente.

## Imagens de produtos

A migration `20261230190000_restrict_product_edits.sql` deve ser aplicada antes de usar esta versão. Na página **Estoque**, somente gerentes e administradores podem editar os dados comerciais, fiscais e a imagem de um produto. A quantidade existente não é alterada pela edição; continua sendo movimentada por compras, vendas e OS. Se o produto for alterado durante a edição, atualize a lista antes de tentar novamente.

Cada produto pode ter uma imagem JPEG, PNG ou WebP de até 5 MB. Gerentes e administradores podem selecionar a imagem ao cadastrar o produto ou usar **Adicionar imagem / Alterar imagem** para produtos existentes. Outros perfis continuam podendo cadastrar produtos, mas precisam de um gerente ou administrador para adicionar a imagem. A imagem pode ser substituída ou removida; o arquivo fica no bucket privado `product-images`. Usuários autenticados geram links temporários, que podem ser usados por quem os possuir durante uma hora.

O produto é cadastrado antes do envio da imagem. Se o envio ou vínculo falhar, o sistema informa o erro: consulte o estoque e tente adicionar a imagem ao produto existente, sem cadastrá-lo novamente. Em caso de falha de conexão ou limpeza, pode ser necessário remover arquivos não utilizados do bucket após verificar os vínculos.

## Compras — entrada no estoque

Em **Fornecedores**, cadastre pessoas físicas ou jurídicas com CPF/CNPJ válido e único, consulte e edite dados de contato e endereço, ou inative o cadastro. Fornecedores com compras não podem ser excluídos. A migration cria cadastros a partir dos fornecedores das entradas já existentes, preservando o nome e documento originais de cada nota.

Ao informar um CNPJ, os dados públicos são consultados na BrasilAPI para auxiliar no preenchimento do fornecedor. Ao digitar o CEP, de pessoa física ou jurídica, o ViaCEP fornece os dados de endereço disponíveis; número e complemento devem ser conferidos. Os dados podem ser ajustados manualmente, inclusive se a consulta falhar ou retornar informações incompletas.

O módulo permite entrada avulsa ou importação manual de XML completo de NF-e modelo 55. Na entrada avulsa, selecione um fornecedor ativo previamente cadastrado. No XML, o fornecedor é localizado pelo CPF/CNPJ; se ainda não existir, nome e documento são cadastrados automaticamente na mesma transação da confirmação, e os demais dados podem ser completados em Fornecedores. O cadastro existente não é sobrescrito pelo XML e fornecedores inativos precisam ser reativados. A leitura do XML não comprova a identidade do emitente: confira os dados antes de confirmar.

Informe número e série da nota; revise cada associação sugerida pelo GTIN ou SKU, ou cadastre um novo produto durante a conferência. Para unidades diferentes, informe o fator de conversão; o resultado precisa ser inteiro porque o estoque atual trabalha com unidades inteiras.

A confirmação registra os itens e atualiza o estoque em uma transação, impedindo repetição por chave da NF-e ou por fornecedor, número e série. Ela não altera os preços de venda nem os custos já cadastrados. A leitura do XML não verifica sua assinatura nem sua autorização na SEFAZ: confirme a autenticidade pelos canais oficiais antes de lançar.

**A busca automática na SEFAZ e a manifestação do destinatário ainda não foram implementadas.** A integração direta exigirá um serviço seguro no servidor, certificado A1, controle de NSU e homologação; não envie certificado ou senha pelo navegador ou ao repositório.

Para testar a lógica e a transação de compras em um banco isolado, execute `node --test src/purchase.test.mjs src/purchase-db.test.mjs`.

Na prévia financeira (`VITE_FINANCE_DRAFT=true`), a entrada manual usa quatro etapas: fornecedor e nota, itens, pagamento e conferência. Administradores, gerentes e financeiro podem confirmar. O total soma os itens, arredondados ao final, mais frete e acréscimos, menos desconto. Pagamentos à vista são registrados como quitados; boletos geram parcelas mensais cujos valores e vencimentos podem ser alterados antes da confirmação. Compra, estoque e financeiro são confirmados juntos. A importação XML mantém o fluxo anterior.

O script incremental `supabase/purchase_manual_finance.sql` depende do esquema financeiro e deve ser executado uma única vez. Após a atualização, o cliente precisa de `VITE_FINANCE_DRAFT=true` para registrar entradas manuais. Recarregue abas antigas antes de lançar compras. Na edição dos boletos, confira a soma e a diferença em relação ao total. Testes locais com `node --test src/purchase-manual-finance-db.test.mjs src/finance-existing-schema-db.test.mjs`.

## Financeiro — em desenvolvimento

Existe uma interface experimental para contas a pagar e receber, recorrências, baixas, estornos, rateios e anexos. Ela fica oculta por padrão. A variável `VITE_FINANCE_DRAFT=true` deve ser usada apenas para desenvolvimento e homologação em ambiente isolado, com o esquema financeiro correspondente.

Os arquivos `supabase/finance_*_draft.sql` ainda são rascunhos, não migrations prontas para produção. **Não os aplique ao banco de produção**: ainda é necessária a consolidação da migration e a homologação dos fluxos com o Supabase real. Operações financeiras não são excluídas fisicamente; contas manuais ou de compras podem ser canceladas após o estorno das baixas. O cancelamento da conta não altera a compra ou o estoque, e uma nova conta poderá ser criada após revisão explícita se não houver contas ativas. No esquema financeiro original é permitida apenas uma conta ativa por compra; a prévia de compra manual permite parcelas distintas. Recorrências sem prazo exigem que o usuário solicite a geração até uma data.

Se uma operação ficar sem confirmação de rede, a interface preserva a tentativa na sessão do navegador. Tente novamente ou confira o histórico antes de liberá-la, para evitar duplicidades. Os anexos ficam em um bucket privado; arquivos enviados cujo vínculo não seja concluído podem precisar de verificação administrativa posterior.

O vencimento de ocorrências já geradas pode ser remarcado para depois do fim da recorrência. A data final continua limitando a geração de novas ocorrências.

As telas de vendas e OS exibem saldos financeiros quando a prévia está habilitada. Parcelas de venda ajustadas ou parcialmente recebidas devem ser quitadas no módulo financeiro, não pelo botão antigo. O valor das parcelas de OS já registradas não pode ser alterado no financeiro, embora baixas, estornos e alteração de vencimento sejam permitidos. A redução do orçamento da OS abaixo das parcelas originais também é bloqueada.

Os testes locais incluem `node --test src/finance.test.mjs src/finance-ui.test.mjs src/finance-db.test.mjs src/finance-integration-db.test.mjs src/finance-existing-schema-db.test.mjs`. Eles usam um banco isolado e não substituem a homologação em PostgreSQL/Supabase.

O arquivo `supabase/finance_preflight.sql` contém verificações somente de leitura e retorna contagens de possíveis bloqueios; resultados zerados não substituem a homologação. O arquivo `supabase/finance_candidate.sql` foi preparado para testes e reúne os rascunhos em uma única transação, fora do histórico formal de migrations. Cenários de concorrência também foram exercitados em PostgreSQL local isolado, mas não nos serviços reais do Supabase.

No projeto de produção do Placetech Gestão, o candidato foi executado manualmente em 28/12/2026 e não deve ser reaplicado. A execução manual não registra uma versão no histórico de migrations do Supabase. O módulo continua sem homologação nos serviços reais. Uma cópia local do banco de 31/12/2026 foi restaurada em PostgreSQL isolado, com conferência das tabelas e permissões principais; um papel do Supabase ausente precisou ser recriado sem login, sem comprovação de seus atributos e vínculos originais. A cópia não é criptografada e não inclui os arquivos do Storage, que existem no projeto. A recuperação completa ainda não foi comprovada.

## NF-e — rascunhos

A página **NF-e** salva rascunhos de venda e devolução de entrada ou saída, avulsos ou vinculados a uma venda identificada da pessoa selecionada. Os itens podem ser informados manualmente, selecionados do catálogo ou importados da venda; a chave de acesso da nota original pode ser informada em devoluções. Pessoas, inclusive fornecedores, devem estar cadastradas em Clientes. Vendas anônimas não podem ser vinculadas a um cliente automaticamente.

**Rascunhos não são notas fiscais**, não são transmitidos à SEFAZ e não alteram vendas nem estoque. A estimativa dos itens não inclui tributos, frete ou descontos; dados e regras fiscais ainda precisam ser completados e revisados pela contabilidade. A emissão real depende da escolha e integração de um provedor, configuração segura do emitente e certificado, credenciamento na SEFAZ e testes antes do uso em produção. Nenhum certificado ou senha deve ser cadastrado no navegador.

## PDV e NFC-e

- **PDV** registra uma venda comum. **NFC-e** registra a venda no estoque e deixa seu status fiscal como `Aguardando integração` até conectar um provedor.
- A tela NFC-e não transmite nem autoriza documentos na SEFAZ ainda. Para habilitar emissão real, falta integrar a API/provedor fiscal e configurar os dados do estabelecimento e do ambiente de homologação no servidor.
- O caixa aceita dinheiro, Pix, cartões, boleto a receber e fiado, inclusive pagamento dividido. Boleto e fiado exigem cliente e vencimento; o fiado pode ser parcelado mensalmente. O boleto fica registrado como recebível, sem geração bancária nesta etapa.
- As parcelas podem ser marcadas como recebidas pelo caixa. O sistema não armazena certificado A1, CSC nem chaves de provedor no navegador.

## Ordens de Serviço

- As migrations `20261225143000_create_work_orders.sql` e `20261225160000_extend_work_order_intake.sql` criam as tabelas/funções, o cadastro atômico de cliente com a OS, a classificação das fotos por face, políticas RLS e o bucket privado de fotos. A migration `20261225163000_fix_work_order_crypto_search_path.sql` configura com segurança o caminho das funções de token da OS. Aplique-as no Supabase antes de usar esses fluxos.
- Aplique também a migration `20261230180000_work_order_device_access.sql` antes de usar o novo cadastro.
- A migration `20261230183000_create_cell_phone_brands.sql` habilita o cadastro compartilhado de marcas de celular na etapa de aparelho da OS. A marca adicionada fica selecionada e disponível para as próximas ordens; marcas de outros equipamentos continuam sendo preenchidas livremente.
- Em **Configurações → Ordens de serviço**, administradores e gerentes podem alterar **Permitir avançar sem fotos do dispositivo**. A opção vem ativada para toda a equipe. Desativada, exige as seis faces. A abertura tem três etapas (cliente, aparelho e defeitos). Se uma foto selecionada falhar no envio, a OS não é criada.
- Para celulares com IMEI informado, a etapa do aparelho oferece cópia dos 14 primeiros dígitos e acesso ao site da ABR Telecom. A consulta é manual e pode exigir reCAPTCHA; a equipe informa o resultado, que fica registrado nas observações internas da OS. Para impedimento, indisponibilidade ou ausência de consulta, é preciso confirmar que deseja continuar. A consulta mostra bloqueios por perda, roubo, furto ou extravio, não toda a procedência; não é verificada automaticamente pelo sistema.
- Com autorização do cliente, a senha ou padrão do aparelho é guardado em tabela separada com acesso por função restrita a administradores, gerentes e ao técnico responsável. O registro é removido automaticamente na entrega; cópias de segurança do banco seguem a política de retenção do provedor. A senha é recuperável no banco e por administradores do banco; proteja o acesso administrativo e os backups. Não registre a senha do iCloud.
- Ao criar a OS ou reimprimir as etiquetas Zebra, uma fileira de 103 × 21 mm contém três cópias de 33 × 21 mm separadas por 2 mm, com QR de identificação interna, número da OS e telefone. Configure essa largura e altura no driver, escala 100%, sem margens, cabeçalhos ou rodapés. O intervalo vertical entre fileiras depende do rolo e da calibração da impressora.
- Na aba **Peças e serviços**, associe produtos usados e serviços cadastrados; também é possível cadastrar um serviço pelo nome e valor sem sair da OS. A página **Serviços** mantém o catálogo compartilhado.
- A aba **Fotos e anexos** permite tirar foto pela câmera traseira do celular ou escolher imagens, classificando cada imagem por face do aparelho e etapa. O QR de identificação interna é único e permanece disponível na OS; o QR do link de acompanhamento continua protegido por token.
- O link de acompanhamento pode ser gerado novamente pela OS; isso invalida o link anterior. O QR Code e os documentos são impressos pelo navegador (use “Salvar como PDF” na janela de impressão).
- As funções de acesso da equipe incluem administrador, atendente, técnico e financeiro; a atribuição é feita pela área de equipe por um administrador/gerente.
- Os pagamentos da OS são registrados em tabelas próprias e não são lançados como recebíveis de vendas do PDV. A integração com o financeiro geral está em prévia e ainda não está liberada.
- O envio pelo WhatsApp abre uma mensagem preenchida para conferência e envio manual. O acompanhamento público não expõe IMEI, telefone ou dados financeiros.

## Painéis, devoluções e crédito do fornecedor

Na Visão geral, técnicos acompanham OS em aberto atribuídas a eles e OS sem técnico. O financeiro vê os saldos a pagar e a receber, com vencimentos de hoje e atrasados. Administradores e gerentes têm a visão completa. Os demais perfis preservam a visão operacional. O filtro da página não substitui as permissões dos módulos nem as políticas de acesso no banco.

Em **Peças e serviços**, a peça recebida permanece no estoque até a baixa ou devolução. Para devolver, escolha a entrega, a quantidade, o motivo e o destino. A reserva reduz a disponibilidade. Confirme o envio físico apenas depois da entrega ao fornecedor. A lista de WhatsApp e o PDF não movimentam estoque. Devoluções recusadas só voltam ao estoque após confirmação do retorno físico.

Em **Fornecedores → Devoluções e créditos**, selecione o fornecedor para incluir saldo inicial ou ajuste com justificativa. A confirmação do crédito exige o valor reconhecido e aceita um print opcional. O alerta aparece após sete dias. No lançamento manual ou na conferência por nota, informe custos antes do abatimento, o desconto comercial separado e o crédito efetivamente descontado. Se o crédito quitar a nota, não há parcelas. A importação XML continua com o fluxo anterior.

Para esta atualização em bancos que já têm o financeiro e a compra manual, aplique em ordem as migrations de conferência por nota e devoluções (`20261231180000_part_invoice.sql` e `20261231190000_supplier_returns.sql`), depois `supabase/purchase_supplier_credit.sql` em transação única, antes de ativar o cliente. Esse último arquivo depende das funções de `purchase_manual_finance.sql` e substitui a confirmação manual e a criação posterior de conta vinculada. Não reaplique os scripts financeiros anteriores em produção. Use `VITE_FINANCE_DRAFT=true` para o fluxo financeiro.

## Publicar na Vercel

Importe o repositório GitHub como um projeto Vite e adicione `VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY` nas variáveis de ambiente da Vercel (Production, Preview e Development, conforme necessário). O comando de build é `npm run build` e a pasta de saída é `dist`.

## Limitações de integração

A emissão fiscal real da NFC-e depende de integrar e configurar um provedor/SEFAZ. A prévia financeira não substitui um módulo contábil.
