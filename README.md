# CONSTRIX · Construção e materiais

Protótipo da vitrine da loja virtual CONSTRIX (materiais de construção com retirada em distribuidores).

Este é um **protótipo visual para apresentação**. Ele não é o sistema final.

## O que já funciona

- Página inicial responsiva (celular e computador), com modo claro e escuro automático
- Busca e menu de categorias
- Visual baseado no layout aprovado (barra azul-marinho, banner com foto de obra, ofertas e categorias)
- Produtos avulsos ou em **pallet fechado**
- Carrinho sem limite de quantidade (a loja não bloqueia por estoque), 
- Informação de retirada: o local é confirmado após o pedido

## O que ainda é exemplo

- Produtos, preços e o desconto do pallet são dados fictícios
- As imagens vêm do layout de referência e são provisórias; as avaliações (estrelas) também são de exemplo
- O botão "Finalizar compra" ainda não paga: a integração com a Stone/Pagar.me é a próxima etapa
- O carrinho vive só na página e zera ao recarregar

## Como publicar

Este projeto é um único arquivo (`index.html`), sem instalação.

### GitHub Pages

1. Crie um repositório no GitHub e envie `index.html` e `README.md`.
2. Vá em **Settings → Pages**.
3. Em **Branch**, escolha `main` e a pasta `/ (root)`, e salve.
4. Em alguns minutos o site fica em `https://SEU-USUARIO.github.io/NOME-DO-REPOSITORIO/`.

### Vercel

1. Em vercel.com, clique em **Add New → Project** e importe o repositório.
2. Deixe o framework como **Other** e clique em **Deploy**.

## Próximos passos

1. Migrar para Next.js + TypeScript + Tailwind
2. Catálogo, pedidos e estoque no Supabase (PostgreSQL)
3. Painel administrativo com login para funcionários
4. Pagamento (Pix e cartão) e webhooks via Stone/Pagar.me
5. Código de retirada, status do pedido e LGPD
