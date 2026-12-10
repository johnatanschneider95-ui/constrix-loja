// Vercel Serverless Function — criação de pedido com cartão via Pagar.me v5.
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
const safeProviderDiagnostics = body => ({
  provider_error_code: String(body?.code || "").slice(0, 80),
  provider_error_type: String(body?.type || "").slice(0, 80),
  provider_message: String(body?.message || "").slice(0, 250),
  provider_errors: Array.isArray(body?.errors) ? body.errors.slice(0, 5).map(item => ({
    code: String(item?.code || "").slice(0, 80),
    type: String(item?.type || "").slice(0, 80),
    message: String(item?.message || "").slice(0, 250)
  })) : []
});

module.exports = async (req, res) => {
  if (req.method !== "POST") return reply(res, 405, { error: "Método não permitido." });
  const pagarmeKey = process.env.STONE_SECRET_KEY;
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SECRET_KEY;
  if (!pagarmeKey || !supabaseUrl || !supabaseKey) {
    return reply(res, 500, { error: "Configuração do pagamento indisponível." });
  }

  const input = req.body || {};
  const attemptId = String(input.attempt_id || "");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(attemptId)) return reply(res, 400, { error: "Identificador de tentativa inválido." });
  const name = String(input.name || "").trim().slice(0, 120);
  const email = String(input.email || "").trim().toLowerCase().slice(0, 160);
  const document = onlyDigits(input.document);
  const phone = onlyDigits(input.phone);
  const cardToken = String(input.card_token || "");
  const method = input.payment_method;
  const installments = Number(input.installments || 1);
  const address = input.billing_address || {};
  const rows = Array.isArray(input.items) ? input.items : [];

  if (name.length < 3 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return reply(res, 400, { error: "Informe nome completo e e-mail válido." });
  }
  if (![11, 14].includes(document.length)) return reply(res, 400, { error: "Informe CPF ou CNPJ." });
  if (phone.length < 10 || phone.length > 13) return reply(res, 400, { error: "Informe telefone com DDD." });
  if (!/^token_[A-Za-z0-9]+$/.test(cardToken)) return reply(res, 400, { error: "Token do cartão inválido ou expirado. Tente novamente." });
  if (!["credit_card", "debit_card"].includes(method)) return reply(res, 400, { error: "Forma de pagamento inválida." });
  if (method === "credit_card" && (!Number.isInteger(installments) || installments < 1 || installments > 12)) {
    return reply(res, 400, { error: "Quantidade de parcelas inválida." });
  }

  const zip = onlyDigits(address.zip_code);
  const state = String(address.state || "").trim().toUpperCase();
  const city = String(address.city || "").trim();
  const line1 = String(address.line_1 || "").trim().slice(0, 200);
  if (zip.length !== 8 || !/^[A-Z]{2}$/.test(state) || !city || !line1) {
    return reply(res, 400, { error: "Informe o endereço completo de cobrança." });
  }
  if (!rows.length || rows.length > 30) return reply(res, 400, { error: "Carrinho inválido." });

  const items = [];
  let subtotal = 0;
  for (const row of rows) {
    const id = Number(row.product_id);
    const quantity = Number(row.quantity);
    const pallet = row.pallet === true;
    const product = CATALOG[id];
    if (!product || !Number.isInteger(quantity) || quantity < 1 || quantity > 100 || (pallet && !product.pallet)) {
      return reply(res, 400, { error: "Um dos itens do carrinho é inválido." });
    }
    const unit = pallet ? Math.round(product.unit * product.pallet * 0.95) : product.unit;
    const total = unit * quantity;
    subtotal += total;
    items.push({ product_id: String(id), product_name: product.name + (pallet ? " — pallet fechado" : ""), quantity, unit_price_cents: unit, total_price_cents: total });
  }
  if (!Number.isSafeInteger(subtotal) || subtotal < 100) return reply(res, 400, { error: "Valor total do pedido inválido." });

  const base = supabaseUrl.replace(/\/$/, "");
  const dbHeaders = { apikey: supabaseKey, Authorization: "Bearer " + supabaseKey, "Content-Type": "application/json" };
  let orderId = null;
  let paymentSent = false;
  const markFailed = async () => {
    if (!orderId) return;
    await fetch(base + "/rest/v1/orders?id=eq." + encodeURIComponent(orderId), {
      method: "PATCH", headers: dbHeaders, body: JSON.stringify({ payment_status: "failed" })
    }).catch(() => {});
  };

  try {
    const inserted = await fetch(base + "/rest/v1/orders?select=id", {
      method: "POST", headers: { ...dbHeaders, Prefer: "return=representation" },
      body: JSON.stringify({
        id: attemptId, customer_name: name, customer_email: email, customer_phone: phone, customer_document: document,
        shipping_address: { method: "pickup" }, subtotal_cents: subtotal, shipping_cents: 0, total_cents: subtotal,
        payment_method: method, payment_status: "pending", installments: method === "credit_card" ? installments : 1
      })
    });
    if (inserted.status === 409) return reply(res, 409, { error: "Esta tentativa já foi registrada. Consulte o pedido antes de tentar novamente.", order_id: attemptId, status: "pending" });
    const orderRows = await inserted.json().catch(() => []);
    if (!inserted.ok || !Array.isArray(orderRows) || !orderRows[0]?.id) throw new Error("Não foi possível registrar o pedido no banco de dados.");
    orderId = orderRows[0].id;

    const insertedItems = await fetch(base + "/rest/v1/order_items", {
      method: "POST", headers: { ...dbHeaders, Prefer: "return=minimal" },
      body: JSON.stringify(items.map(item => ({ ...item, order_id: orderId })))
    });
    if (!insertedItems.ok) {
      await markFailed();
      return reply(res, 502, { error: "Não foi possível registrar os produtos do pedido." });
    }

    const nationalPhone = phone.length > 11 && phone.startsWith("55") ? phone.slice(2) : phone;
    const areaCode = nationalPhone.slice(0, 2);
    const number = nationalPhone.slice(2);
    const billingAddress = { line_1: line1, zip_code: zip, city, state, country: "BR" };
    const cardDetails = method === "credit_card"
      ? { card_token: cardToken, installments, operation_type: "auth_and_capture", statement_descriptor: "CONSTRIX", billing_address: billingAddress }
      : { card_token: cardToken, installments: 1, capture: true, statement_descriptor: "CONSTRIX", billing_address: billingAddress };
    const cardPayment = method === "credit_card"
      ? { payment_method: "credit_card", credit_card: cardDetails }
      : { payment_method: "debit_card", debit_card: cardDetails };

    paymentSent = true;
    const providerResponse = await fetch("https://api.pagar.me/core/v5/orders", {
      method: "POST",
      headers: { Authorization: "Basic " + Buffer.from(pagarmeKey + ":").toString("base64"), "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        code: String(orderId),
        items: items.map(item => ({ amount: item.unit_price_cents, description: item.product_name, quantity: item.quantity })),
        customer: { name, email, type: document.length === 11 ? "individual" : "company", document, phones: { mobile_phone: { country_code: "55", area_code: areaCode, number } } },
        payments: [cardPayment],
        closed: true,
        metadata: { constrix_order_id: String(orderId), payment_method: method }
      })
    });
    const providerOrder = await providerResponse.json().catch(() => ({}));
    if (!providerResponse.ok || !providerOrder.id) {
      console.error("[CONSTRIX][pagarme_order_rejected]", {
        order_id: orderId, payment_method: method,
        installments: method === "credit_card" ? installments : 1,
        http_status: providerResponse.status, ...safeProviderDiagnostics(providerOrder)
      });
      if (providerResponse.status >= 500 || !providerOrder.id) return reply(res, 502, { order_id: orderId, status: "pending", error: "Pagamento não confirmado. Consulte o suporte antes de tentar novamente." });
      await markFailed();
      return reply(res, 502, { error: "A Stone/Pagar.me não autorizou o pagamento. Confira os dados ou tente outro cartão." });
    }
    if (!["paid", "failed", "canceled"].includes(String(providerOrder.status || "").toLowerCase())) {
      console.info("[CONSTRIX][pagarme_order_pending]", {
        order_id: orderId,
        provider_order_id: String(providerOrder.id || ""),
        provider_order_status: String(providerOrder.status || "missing"),
        payment_method: method,
        installments: method === "credit_card" ? installments : 1,
        charge_statuses: Array.isArray(providerOrder.charges) ? providerOrder.charges.slice(0, 3).map(charge => ({
          payment_method: String(charge.payment_method || ""),
          status: String(charge.status || "")
        })) : []
      });
    }
    if (providerOrder.status === "failed" || providerOrder.status === "canceled") {
      await markFailed();
      return reply(res, 402, { order_id: orderId, status: "failed", error: "O cartão não foi aprovado. Confira os dados ou tente outro cartão." });
    }

    const updated = await fetch(base + "/rest/v1/orders?id=eq." + encodeURIComponent(orderId), {
      method: "PATCH", headers: { ...dbHeaders, Prefer: "return=minimal" },
      body: JSON.stringify({ pagarme_order_id: providerOrder.id, updated_at: new Date().toISOString() })
    });
    if (!updated.ok) {
      return reply(res, 502, { error: "O pagamento foi enviado, mas houve falha ao vincular o pedido. Contate o suporte antes de tentar novamente." });
    }
    if (providerOrder.status === "paid") {
      const verified = Number(providerOrder.amount) === subtotal && String(providerOrder.code) === orderId && providerOrder.charges?.some(charge => charge.status === "paid" && charge.payment_method === method && Number(charge.amount) === subtotal);
      if (!verified) return reply(res, 502, { order_id: orderId, status: "pending", error: "Pagamento aguardando confirmação." });
      const saved = await fetch(base + "/rest/v1/orders?id=eq." + encodeURIComponent(orderId) + "&payment_status=eq.pending", {
        method: "PATCH", headers: { ...dbHeaders, Prefer: "return=representation" }, body: JSON.stringify({ payment_status: "paid", updated_at: new Date().toISOString() })
      });
      const rows = await saved.json().catch(() => []);
      if (!saved.ok || !rows.some?.(row => row.payment_status === "paid")) return reply(res, 502, { order_id: orderId, status: "pending", error: "Pagamento aguardando sincronização." });
    }
    return reply(res, 200, { order_id: orderId, status: providerOrder.status || "pending", payment_method: method, installments: method === "credit_card" ? installments : 1 });
  } catch (error) {
    if (paymentSent) return reply(res, 502, { order_id: orderId, status: "pending", error: "Pagamento não confirmado. Consulte o suporte antes de tentar novamente." });
    await markFailed();
    return reply(res, 500, { error: error.message || "Não foi possível criar o pedido." });
  }
};
