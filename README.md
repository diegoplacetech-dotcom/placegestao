# Placetech Gestão (placegestao)

Sistema de gestão para assistência técnica e loja de celulares. Esta primeira versão inclui acesso com Supabase Auth, painel, cadastro de clientes, catálogo/estoque e consulta da equipe.

## Rodar localmente

1. Instale o Node.js (18 ou superior).
2. Copie `.env.example` para `.env.local` e informe a URL do projeto Supabase e a chave publicável (`anon`).
3. Execute `npm install` e, em seguida, `npm run dev`.

Não use a chave `service_role` no navegador nem a envie para o repositório.

## Preparar o Supabase

1. No SQL Editor do seu projeto, execute `supabase/migrations/20261224000000_initial_schema.sql`.
2. Em **Authentication → Users**, crie os usuários da equipe. O perfil é criado automaticamente quando o usuário é criado; o acesso ao sistema usa e-mail e senha do Supabase Auth.
3. Configure a URL local/de produção em **Authentication → URL Configuration** conforme seu ambiente.
4. As tabelas ficam protegidas por RLS e só usuários autenticados podem consultar ou alterar clientes e produtos. Os perfis da equipe são somente leitura nesta versão.

## Publicar na Vercel

Importe o repositório GitHub como um projeto Vite e adicione `VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY` nas variáveis de ambiente da Vercel (Production, Preview e Development, conforme necessário). O comando de build é `npm run build` e a pasta de saída é `dist`.

## Próximos módulos

Ordens de serviço, vendas/caixa e financeiro ainda não fazem parte desta primeira versão.
