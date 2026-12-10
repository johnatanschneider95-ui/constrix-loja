// Webhook Pagar.me v5 — valida o pedido/cobrança na API antes de atualizar a loja.
const crypto = require("crypto");
const reply = (res, status, body) => res.status(status).json(body);

module.exports = async (req, res) => {
  if (req.method !== "POST") return reply(res, 405, { error: "Método não permitido." });

  const expectedToken = process.env.PAGARME_WEBHOOK_TOKEN;
  const receivedToken = String(req.query?.token || "");
  if (!expectedToken || !receivedToken) return reply(res, 401, { error: "Não autorizado." });
  const expected = Buffer.from(expectedToken);
  const received = Buffer.from(receivedToken);
  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) {
    return reply(res, 401, { error: "Não autorizado." });
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SECRET_KEY;
  const pagarmeKey = process.env.STONE_SECRET_KEY;
  if (!supabaseUrl || !supabaseKey || !pagarmeKey) {
    return reply(res, 500, { error: "Configuração indisponível." });
  }

  const event = req.body || {};
  const eventType = String(event.type || "");
  const isNewChargebackEvent = eventType === "chargeback.received";
  const isChargeEvent = [
    "charge.paid",
    "charge.payment_failed",
    "charge.refunded",
    "charge.chargedback"
  ].includes(eventType);

  const targetStatus =
    ["order.paid", "charge.paid"].includes(eventType) ? "paid" :
    ["order.payment_failed", "order.canceled", "charge.payment_failed"].includes(eventType) ? "failed" :
    eventType === "charge.refunded" ? "refunded" :
    ["charge.chargedback", "chargeback.received"].includes(eventType) ? "chargedback" :
    null;

  if (!targetStatus) return reply(res, 200, { received: true, ignored: true });

  const data = event.data || {};
  const base = supabaseUrl.replace(/\/$/, "");
  const auth = "Basic " + Buffer.from(pagarmeKey + ":").toString("base64");
  const dbHeaders = {
    apikey: supabaseKey,
    Authorization: "Bearer " + supabaseKey,
    "Content-Type": "application/json"
  };

  try {
    let pagarmeOrderId = "";
    let orderId = "";
    let chargeId = "";

    if (isNewChargebackEvent) {
      // No evento novo, a disputa pode trazer a cobrança relacionada.
      const chargeback = data.chargeback || data;
      chargeId = String(
        chargeback.charge?.id ||
        chargeback.charge_id ||
        chargeback.chargeId ||
        data.charge?.id ||
        data.charge_id ||
        (String(data.id || "").startsWith("ch_") ? data.id : "")
      );

      if (!chargeId) {
        return reply(res, 400, { error: "O evento de contestação não trouxe o identificador da cobrança." });
      }

      const chargeResponse = await fetch(
        "https://api.pagar.me/core/v5/charges/" + encodeURIComponent(chargeId),
        { headers: { Authorization: auth, Accept: "application/json" } }
      );
      const chargeData = await chargeResponse.json().catch(() => ({}));
      if (!chargeResponse.ok) {
        return reply(res, 502, { error: "Não foi possível validar a cobrança da contestação na adquirente." });
      }

      pagarmeOrderId = String(chargeData.order?.id || chargeData.order_id || "");
      if (!pagarmeOrderId || chargeData.id !== chargeId || String(chargeData.status || "").toLowerCase() !== "chargedback") {
        return reply(res, 409, { received: true, verified: false });
      }
    } else if (isChargeEvent) {
      const charge = data;
      chargeId = String(charge.id || "");
      pagarmeOrderId = String(charge.order?.id || "");
      orderId = String(charge.order?.code || "");
    } else {
      pagarmeOrderId = String(data.id || "");
      orderId = String(data.code || "");
    }

    if (!pagarmeOrderId) return reply(res, 400, { error: "Identificador do pedido inválido." });

    const providerResponse = await fetch(
      "https://api.pagar.me/core/v5/orders/" + encodeURIComponent(pagarmeOrderId),
      { headers: { Authorization: auth, Accept: "application/json" } }
    );
    const providerOrder = await providerResponse.json().catch(() => ({}));
    if (!providerResponse.ok) {
      return reply(res, 502, { error: "Não foi possível validar o pedido na adquirente." });
    }

    if (isNewChargebackEvent) {
      orderId = String(providerOrder.code || "");
    }

    if (!orderId || !/^[0-9a-f-]{36}$/i.test(orderId)) {
      return reply(res, 400, { error: "Dados do pedido inválidos." });
    }

    const charges = providerOrder.charges || [];
    const charge = chargeId
      ? charges.find(item => item.id === chargeId)
      : isChargeEvent
        ? charges.find(item => item.id === data.id)
        : charges[0];

    const method = charge?.payment_method;
    const chargeStatus = String(charge?.status || "").toLowerCase();
    const providerStatus = String(providerOrder.status || "").toLowerCase();

    const validStatus =
      targetStatus === "refunded"
        ? chargeStatus === "refunded" && Number(charge.amount) === Number(providerOrder.amount)
        : targetStatus === "chargedback"
          ? chargeStatus === "chargedback"
          : targetStatus === "paid"
            ? providerStatus === "paid" && chargeStatus === "paid"
            : ["failed", "canceled"].includes(providerStatus) || ["failed", "canceled"].includes(chargeStatus);

    if (
      providerOrder.id !== pagarmeOrderId ||
      String(providerOrder.code || "") !== orderId ||
      !validStatus ||
      !["credit_card", "debit_card"].includes(method)
    ) {
      return reply(res, 409, { received: true, verified: false });
    }

    const lookup = await fetch(
      base + "/rest/v1/orders?id=eq." + encodeURIComponent(orderId) +
      "&select=id,total_cents,pagarme_order_id,payment_status,payment_method",
      { headers: dbHeaders }
    );
    const rows = await lookup.json().catch(() => []);
    if (!lookup.ok) return reply(res, 502, { error: "Não foi possível consultar o pedido na loja." });

    const order = Array.isArray(rows) ? rows[0] : null;
    if (!order || order.pagarme_order_id !== pagarmeOrderId) {
      return reply(res, 404, { error: "Pedido da loja não encontrado." });
    }
    if (order.payment_method !== method) {
      return reply(res, 409, { error: "A forma de pagamento validada não corresponde ao pedido." });
    }
    if (Number(providerOrder.amount) !== Number(order.total_cents)) {
      return reply(res, 409, { error: "O valor validado não corresponde ao pedido." });
    }

    if (["refunded", "chargedback"].includes(order.payment_status) && ["paid", "failed"].includes(targetStatus)) {
      return reply(res, 200, { received: true, ignored: true });
    }
    if (order.payment_status === targetStatus) {
      return reply(res, 200, { received: true, updated: false, status: targetStatus });
    }

    const update = await fetch(
      base + "/rest/v1/orders?id=eq." + encodeURIComponent(orderId) +
      "&pagarme_order_id=eq." + encodeURIComponent(pagarmeOrderId) +
      "&payment_status=eq." + encodeURIComponent(order.payment_status),
      {
        method: "PATCH",
        headers: { ...dbHeaders, Prefer: "return=minimal" },
        body: JSON.stringify({ payment_status: targetStatus, updated_at: new Date().toISOString() })
      }
    );
    if (!update.ok) return reply(res, 502, { error: "Não foi possível atualizar o pagamento no banco." });

    return reply(res, 200, { received: true, updated: true, status: targetStatus });
  } catch (_error) {
    return reply(res, 500, { error: "Falha ao processar a confirmação do pagamento." });
  }
};
