# Teste da conexão Sicoob

O administrador testa uma conta ativa salva em Financeiro → Contas bancárias. A função /api/sicoob usa somente o ambiente salvo. Nenhuma operação emite, baixa ou altera boletos.

## Pendências para a reunião com a cooperativa

A empresa já tem certificado. Falta confirmar a compatibilidade dele e obter acesso ao portal.

- Solicitar acesso ao Portal de Desenvolvedores, ao Sandbox e à API de Cobrança Bancária v3 para o CNPJ da empresa. Identificar quem autoriza o aplicativo PJ.
- Confirmar se o convênio permite emissão, consulta e notificações de liquidação por webhook. Pedir o manual vigente de cadastro e validação das notificações e as etapas para homologação.
- Solicitar número do contrato, modalidade, carteira, espécie de documento e orientação sobre a geração do Nosso Número.
- Confirmar se o certificado atual atende aos requisitos de autenticação de cliente. Não compartilhar a chave privada ou a senha.
- Verificar tarifas de adesão, manutenção, emissão, liquidação, baixa e uso da API.

## Homologação

1. No [portal](https://developers.sicoob.com.br/portal/documentacao?slugItem=sandbox), faça o cadastro e entre em Sandbox. Consulte o exemplo Consultar Boleto da Cobrança Bancária v3.
2. Configure no servidor da Vercel, no ambiente da aplicação que será testada, SICOOB_SANDBOX_CLIENT_ID e SICOOB_SANDBOX_TOKEN (sem o prefixo Bearer). Use SICOOB_SANDBOX_CONTRATO e SICOOB_SANDBOX_NOSSO_NUMERO com números de teste. A consulta usa modalidade 1 conforme o exemplo. Renove o token no portal se necessário.
3. Após uma nova implantação, salve a conta como Homologação e clique em Testar Sandbox. O resultado é simulado pelo banco.

## Autenticação de produção

Confirme contrato, tarifas e escopo de consulta no [catálogo](https://developers.sicoob.com.br/portal/apis). O cooperado deve autorizar a aplicação PJ para Cobrança Bancária e associar o certificado público correspondente no portal. Verifique os [requisitos do certificado](https://developers.sicoob.com.br/portal/documentacao?slugItem=seguranca&slugSubItem=certificado-digital) e a [autenticação](https://developers.sicoob.com.br/portal/documentacao?slugItem=seguranca&slugSubItem=autenticacao).

Configure somente no servidor de produção, com variáveis sensíveis. Nunca coloque credenciais em VITE_*, no Git, no chat ou no cadastro bancário.

O teste de produção fica bloqueado por padrão. Após validar o Sandbox e obter autorização do banco, defina SICOOB_ENABLE_PRODUCTION_TEST=true no servidor para o teste. Remova a variável e refaça a implantação para bloquear novamente.

- SICOOB_ACCOUNT_ID recebe o UUID interno da conta em finance_bank_accounts.
- SICOOB_CLIENT_ID recebe o identificador da aplicação autorizada.
- SICOOB_READ_SCOPE recebe o escopo de consulta autorizado no catálogo.
- SICOOB_PFX_BASE64 recebe o certificado A1 ICP-Brasil do titular com chave privada em PKCS#12 codificado em Base64. SICOOB_PFX_PASSWORD recebe a senha do arquivo. Base64 não protege a chave. Use somente infraestrutura autorizada pela empresa para custodiar o certificado.

Após implantar, salve a conta como Produção e clique em Testar autenticação em produção. O teste solicita um token por mTLS e descarta a resposta após validação. Esse resultado não comprova a habilitação para emissão ou notificações. Se houver troca de titular ou conta, remova o vínculo e revalide a aplicação antes de testar novamente.
