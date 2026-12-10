// Webhook Pagar.me v5 — valida o estado do pedido na API antes de atualizar a loja.
const crypto = require("crypto");
const reply = (res, status, body) => res.status(status).json(body);
module.exports = async (req, res) => {
  if (req.method !== "POST") return reply(res, 405, { error: "Método não permitido." });
  const expectedToken = process.env.PAGARME_WEBHOOK_TOKEN;
  const receivedToken = String(req.query?.token || "");
  if (!expectedToken || !receivedToken) return reply(res, 401, { error: "Não autorizado." });
  const expected = Buffer.from(expectedToken), received = Buffer.from(receivedToken);
  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) return reply(res, 401, { error: "Não autorizado." });
  const supabaseUrl = process.env.SUPABASE_URL, supabaseKey = process.env.SUPABASE_SECRET_KEY, pagarmeKey = process.env.STONE_SECRET_KEY;
  if (!supabaseUrl || !supabaseKey || !pagarmeKey) return reply(res, 500, { error: "Configuração indisponível." });
  const event = req.body || {};
  const chargeEvent = ["charge.paid", "charge.payment_failed", "charge.refunded", "charge.chargedback"].includes(event.type);
  const targetStatus = ["order.paid", "charge.paid"].includes(event.type) ? "paid" : ["order.payment_failed", "order.canceled", "charge.payment_failed"].includes(event.type) ? "failed" : event.type === "charge.refunded" ? "refunded" : event.type === "charge.chargedback" ? "chargedback" : null;
  if (!targetStatus) return reply(res, 200, { received: true, ignored: true });
  const data = event.data || {};
  const pagarmeOrderId = String(chargeEvent ? data.order?.id || "" : data.id || "");
  const orderId = String(chargeEvent ? data.order?.code || "" : data.code || "");
  if (!pagarmeOrderId || !/^[0-9a-f-]{36}$/i.test(orderId)) return reply(res, 400, { error: "Dados do pedido inválidos." });
  const base = supabaseUrl.replace(/\/$/, "");
  const dbHeaders = { apikey: supabaseKey, Authorization: "Bearer " + supabaseKey, "Content-Type": "application/json" };
  try {
    const providerResponse = await fetch("https://api.pagar.me/core/v5/orders/" + encodeURIComponent(pagarmeOrderId), {
      headers: { Authorization: "Basic " + Buffer.from(pagarmeKey + ":").toString("base64"), Accept: "application/json" }
    });
    const providerOrder = await providerResponse.json().catch(() => ({}));
    if (!providerResponse.ok) return reply(res, 502, { error: "Não foi possível validar o pedido na adquirente." });
    const providerStatus = String(providerOrder.status || "").toLowerCase();
    const charges = providerOrder.charges || [];
    const charge = chargeEvent ? charges.find(c => c.id === data.id) : charges[0];
    const method = charge?.payment_method;
    const chargeStatus = String(charge?.status || "").toLowerCase();
    const validStatus = targetStatus === "refunded" ? chargeStatus === "refunded" && Number(charge.amount) === Number(providerOrder.amount) : targetStatus === "chargedback" ? chargeStatus === "chargedback" : targetStatus === "paid" ? providerStatus === "paid" && chargeStatus === "paid" : ["failed", "canceled"].includes(providerStatus);
    if (providerOrder.id !== pagarmeOrderId || String(providerOrder.code || "") !== orderId || !validStatus ||
        !["credit_card", "debit_card"].includes(method)) return reply(res, 409, { received: true, verified: false });
    const lookup = await fetch(base + "/rest/v1/orders?id=eq." + encodeURIComponent(orderId) +
      "&select=id,total_cents,pagarme_order_id,payment_status,payment_method", { headers: dbHeaders });
    const rows = await lookup.json().catch(() => []);
    if (!lookup.ok) return reply(res, 502, { error: "Não foi possível consultar o pedido na loja." });
    const order = Array.isArray(rows) ? rows[0] : null;
    if (!order || order.pagarme_order_id !== pagarmeOrderId) return reply(res, 404, { error: "Pedido da loja não encontrado." });
    if (order.payment_method !== method) return reply(res, 409, { error: "A forma de pagamento validada não corresponde ao pedido." });
    if (Number(providerOrder.amount) !== Number(order.total_cents)) return reply(res, 409, { error: "O valor validado não corresponde ao pedido." });
    if (["refunded", "chargedback"].includes(order.payment_status) && ["paid", "failed"].includes(targetStatus)) return reply(res, 200, { received: true, ignored: true });
    if (order.payment_status === targetStatus) return reply(res, 200, { received: true, updated: false, status: targetStatus });
    const update = await fetch(base + "/rest/v1/orders?id=eq." + encodeURIComponent(orderId) +
      "&pagarme_order_id=eq." + encodeURIComponent(pagarmeOrderId) + "&payment_status=eq." + encodeURIComponent(order.payment_status), {
        method: "PATCH", headers: { ...dbHeaders, Prefer: "return=minimal" }, body: JSON.stringify({ payment_status: targetStatus, updated_at: new Date().toISOString() })
      });
    if (!update.ok) return reply(res, 502, { error: "Não foi possível atualizar o pagamento no banco." });
    return reply(res, 200, { received: true, updated: true, status: targetStatus });
  } catch (_error) { return reply(res, 500, { error: "Falha ao processar a confirmação do pagamento." }); }
};
