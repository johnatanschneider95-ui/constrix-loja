// Vercel Serverless Function — criação de pedido Pix CONSTRIX
// As chaves privadas são lidas apenas no servidor.
const CATALOG = {
  1: { name: "Cimento CP II 50 kg", unit: 3990, pallet: 40 },
  2: { name: "Argamassa AC-II 20 kg", unit: 2790, pallet: 54 },
  3: { name: "Fio elétrico rígido rolo", unit: 28900 },
  4: { name: "Fita isolante 20 m rolo", unit: 2590 },
  5: { name: "Conexões PVC esgoto kit", unit: 4990 },
  6: { name: "Furadeira de impacto 500 W", unit: 24900 },
  7: { name: "Caixa de ferramentas", unit: 6990 },
  8: { name: "Desempenadeira 18x30 cm", unit: 2990 },
  9: { name: "Martelo de unha 25 mm", unit: 2990 },
  10: { name: "Tinta acrílica fosca 18 L", unit: 38900, pallet: 24 },
  11: { name: "Parafuso sextavado pacote 50 un", unit: 1850, pallet: 100 },
  12: { name: "Rolo de lã 23 cm", unit: 1990 }
};

const reply = (res, status, body) => res.status(status).json(body);
const onlyDigits = value => String(value || "").replace(/\D/g, "");

module.exports = async (req, res) => {
  if (req.method !== "POST") return reply(res, 405, { error: "Método não permitido." });

  const stoneKey = process.env.STONE_SECRET_KEY;
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SECRET_KEY;
  if (!stoneKey || !supabaseUrl || !supabaseKey) {
    return reply(res, 500, { error: "Configuração do pagamento indisponível." });
  }

  const input = req.body || {};
  const name = String(input.name || "").trim().slice(0, 120);
  const email = String(input.email || "").trim().toLowerCase().slice(0, 160);
  const document = onlyDigits(input.document);
  const phone = onlyDigits(input.phone);
  const rows = Array.isArray(input.items) ? input.items : [];

  if (name.length < 3 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return reply(res, 400, { error: "Informe nome completo e e-mail válido." });
  }
  if (![11, 14].includes(document.length)) return reply(res, 400, { error: "Informe CPF ou CNPJ." });
  if (phone.length < 10 || phone.length > 13) return reply(res, 400, { error: "Informe telefone com DDD." });
  if (!rows.length || rows.length > 30) return reply(res, 400, { error: "Carrinho inválido." });

  const items = [];
  let subtotal = 0;
  for (const row of rows) {
    const id = Number(row.product_id);
    const quantity = Number(row.quantity);
    const pallet = row.pallet === true;
    const product = CATALOG[id];
    if (!product || !Number.isInteger(quantity) || quantity < 1 || quantity > 100 ||
        (pallet && !product.pallet)) {
      return reply(res, 400, { error: "Um dos itens do carrinho é inválido." });
    }
    const unit = pallet ? Math.round(product.unit * product.pallet * 0.95) : product.unit;
    const total = unit * quantity;
    subtotal += total;
    items.push({
      product_id: String(id),
      product_name: product.name + (pallet ? " — pallet fechado" : ""),
      quantity,
      unit_price_cents: unit,
      total_price_cents: total
    });
  }
  if (!Number.isSafeInteger(subtotal) || subtotal < 100) {
    return reply(res, 400, { error: "Valor total do pedido inválido." });
  }

  const base = supabaseUrl.replace(/\/$/, "");
  const dbHeaders = {
    apikey: supabaseKey,
    Authorization: "Bearer " + supabaseKey,
    "Content-Type": "application/json"
  };
  let orderId = null;
  const markFailed = async () => {
    if (!orderId) return;
    await fetch(base + "/rest/v1/orders?id=eq." + encodeURIComponent(orderId), {
      method: "PATCH",
      headers: dbHeaders,
      body: JSON.stringify({ payment_status: "failed" })
    }).catch(() => {});
  };

  try {
    const inserted = await fetch(base + "/rest/v1/orders?select=id", {
      method: "POST",
      headers: { ...dbHeaders, Prefer: "return=representation" },
      body: JSON.stringify({
        customer_name: name,
        customer_email: email,
        customer_phone: phone,
        customer_document: document,
        shipping_address: { method: "pickup" },
        subtotal_cents: subtotal,
        shipping_cents: 0,
        total_cents: subtotal,
        payment_method: "pix",
        payment_status: "pending",
        installments: 1
      })
    });
    const orderRows = await inserted.json().catch(() => []);
    if (!inserted.ok || !Array.isArray(orderRows) || !orderRows[0]?.id) {
      throw new Error("Não foi possível registrar o pedido no banco de dados.");
    }
    orderId = orderRows[0].id;

    const insertedItems = await fetch(base + "/rest/v1/order_items", {
      method: "POST",
      headers: { ...dbHeaders, Prefer: "return=minimal" },
      body: JSON.stringify(items.map(item => ({ ...item, order_id: orderId })))
    });
    if (!insertedItems.ok) {
      await markFailed();
      return reply(res, 502, { error: "Não foi possível registrar os produtos do pedido." });
    }

    const nationalPhone = phone.length > 11 && phone.startsWith("55") ? phone.slice(2) : phone;
    const areaCode = nationalPhone.slice(0, 2);
    const number = nationalPhone.slice(2);
    const stone = await fetch("https://api.pagar.me/core/v5/orders", {
      method: "POST",
      headers: {
        Authorization: "Basic " + Buffer.from(stoneKey + ":").toString("base64"),
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({
        code: String(orderId),
        items: items.map(item => ({
          amount: item.unit_price_cents,
          description: item.product_name,
          quantity: item.quantity
        })),
        customer: {
          name,
          email,
          type: document.length === 11 ? "individual" : "company",
          document,
          phones: {
            mobile_phone: { country_code: "55", area_code: areaCode, number }
          }
        },
        payments: [{ payment_method: "pix", pix: { expires_in: 1800 } }],
        closed: true,
        metadata: { constrix_order_id: String(orderId) }
      })
    });
    const payment = await stone.json().catch(() => ({}));
    if (!stone.ok) {
      await markFailed();
      return reply(res, 502, { error: "A Stone não conseguiu gerar o Pix. Confira os dados e tente novamente." });
    }

    const charge = payment.charges?.[0];
    const transaction = charge?.last_transaction;
    if (!payment.id || !transaction?.qr_code) {
      await markFailed();
      return reply(res, 502, { error: "A Stone não retornou o QR Code Pix. Entre em contato com o suporte." });
    }

    const updated = await fetch(base + "/rest/v1/orders?id=eq." + encodeURIComponent(orderId), {
      method: "PATCH",
      headers: { ...dbHeaders, Prefer: "return=minimal" },
      body: JSON.stringify({ pagarme_order_id: payment.id })
    });
    if (!updated.ok) {
      return reply(res, 502, { error: "O Pix foi gerado, mas houve uma falha ao atualizar o pedido. Contate o suporte antes de pagar." });
    }

    return reply(res, 200, {
      order_id: orderId,
      status: payment.status || "pending",
      qr_code: transaction.qr_code,
      qr_code_url: transaction.qr_code_url || null,
      expires_at: transaction.expires_at || null,
      amount_cents: subtotal
    });
  } catch (error) {
    await markFailed();
    return reply(res, 500, { error: error.message || "Não foi possível criar o pedido." });
  }
};
