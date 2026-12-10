# CONSTRIX · Construção e materiais

Loja virtual de materiais de construção com retirada em distribuidores parceiros.

## O que já existe

- Página inicial responsiva, busca e categorias
- Produtos avulsos ou em pallet fechado
- Carrinho de compras e retirada gratuita
- Checkout com cartão de crédito (1x a 12x) e cartão de débito via Stone/Pagar.me v5
- Tokenização do cartão diretamente no navegador com a chave pública Pagar.me
- Criação de pedidos e itens no Supabase
- Webhook autenticado que consulta o pedido na API Pagar.me antes de marcar o pedido como pago

## Pagamentos

- Pix foi retirado do checkout.
- São aceitos cartões de crédito e débito.
- Crédito permite selecionar de 1x a 12x; débito é processado à vista (1x).
- As taxas do cartão são absorvidas pela CONSTRIX; o checkout não acrescenta juros ao preço mostrado.
- Os dados abertos do cartão não são enviados ao servidor da loja. O navegador os envia diretamente à API de tokenização Pagar.me e somente o token é enviado ao backend.
- O pedido só deve ser separado após a confirmação segura pelo webhook.

## Variáveis de ambiente na Vercel

Configure as variáveis nos ambientes em que o projeto será executado:

- `STONE_PUBLIC_KEY`: chave pública da conta Pagar.me, usada exclusivamente para tokenização no navegador.
- `STONE_SECRET_KEY`: chave secreta, usada somente nas funções serverless.
- `SUPABASE_URL`
- `SUPABASE_SECRET_KEY`
- `PAGARME_WEBHOOK_TOKEN`

A chave pública pode ser exposta ao navegador. Nunca exponha `STONE_SECRET_KEY`, `SUPABASE_SECRET_KEY` ou `PAGARME_WEBHOOK_TOKEN`.

## Antes de liberar vendas reais

1. Confirmar que o domínio de produção está liberado na conta Pagar.me para tokenização.
2. Conferir se as variáveis estão configuradas em Preview e Production na Vercel, conforme o ambiente de teste.
3. Confirmar o webhook `order.paid` apontando para `/api/pagarme-webhook?token=...`.
4. Testar uma compra de cartão de crédito em ambiente de teste.
5. Confirmar no Supabase que pedidos só mudam para `paid` após validação do webhook.
6. Validar as parcelas e as taxas comerciais habilitadas pela Stone antes de publicar a versão de produção.

## Publicação

O site é servido por `index.html` e as rotas em `api/` são funções serverless da Vercel. O projeto usa Supabase para registrar pedidos e itens.
