# Placetech Gestão (placegestao)

Sistema de gestão para assistência técnica e loja de celulares. Inclui acesso com Supabase Auth, painel, cadastro de clientes, serviços, estoque, PDV e fluxo preparado para NFC-e.

## Rodar localmente

1. Instale o Node.js (18 ou superior).
2. Copie `.env.example` para `.env.local` e informe a URL do projeto Supabase e a chave publicável (`anon`).
3. Execute `npm install` e, em seguida, `npm run dev`.

Não use a chave `service_role` no navegador nem a envie para o repositório.

## Preparar o Supabase

1. No SQL Editor do seu projeto, execute as migrations em ordem cronológica, incluindo `supabase/migrations/20261224000000_initial_schema.sql`, as migrations de dados fiscais e serviços e `supabase/migrations/20261225150000_add_sales_pdv_nfce.sql`.
2. Em **Authentication → Users**, crie os usuários da equipe. O perfil é criado automaticamente quando o usuário é criado; o acesso ao sistema usa e-mail e senha do Supabase Auth.
3. Configure a URL local/de produção em **Authentication → URL Configuration** conforme seu ambiente.
4. As tabelas ficam protegidas por RLS e só usuários autenticados podem consultar os dados. O registro de venda usa uma função transacional que confere e baixa o estoque compartilhado e cria as parcelas a receber.

## PDV e NFC-e

- **PDV** registra uma venda comum. **NFC-e** registra a venda no estoque e deixa seu status fiscal como `Aguardando integração` até conectar um provedor.
- A tela NFC-e não transmite nem autoriza documentos na SEFAZ ainda. Para habilitar emissão real, falta integrar a API/provedor fiscal e configurar os dados do estabelecimento e do ambiente de homologação no servidor.
- O caixa aceita dinheiro, Pix, cartões, boleto a receber e fiado, inclusive pagamento dividido. Boleto e fiado exigem cliente e vencimento; o fiado pode ser parcelado mensalmente. O boleto fica registrado como recebível, sem geração bancária nesta etapa.
- As parcelas podem ser marcadas como recebidas pelo caixa. O sistema não armazena certificado A1, CSC nem chaves de provedor no navegador.

## Publicar na Vercel

Importe o repositório GitHub como um projeto Vite e adicione `VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY` nas variáveis de ambiente da Vercel (Production, Preview e Development, conforme necessário). O comando de build é `npm run build` e a pasta de saída é `dist`.

## Próximos módulos

Ordens de serviço e financeiro além das contas a receber de vendas ainda não fazem parte desta versão.
