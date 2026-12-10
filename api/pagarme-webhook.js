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
  const targetStatus = event.type === "order.paid" ? "paid" : ["order.payment_failed", "order.canceled"].includes(event.type) ? "failed" : null;
  if (!targetStatus) return reply(res, 200, { received: true, ignored: true });
  const data = event.data || {}, pagarmeOrderId = String(data.id || ""), orderId = String(data.code || "");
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
    const method = providerOrder.charges?.[0]?.payment_method;
    const validStatus = targetStatus === "paid" ? providerStatus === "paid" : ["failed", "canceled"].includes(providerStatus);
    if (providerOrder.id !== pagarmeOrderId || String(providerOrder.code || "") !== orderId || !validStatus ||
        !["credit_card", "debit_card"].includes(method)) return reply(res, 202, { received: true, verified: false });
    const lookup = await fetch(base + "/rest/v1/orders?id=eq." + encodeURIComponent(orderId) +
      "&select=id,total_cents,pagarme_order_id,payment_status,payment_method", { headers: dbHeaders });
    const rows = await lookup.json().catch(() => []);
    if (!lookup.ok) return reply(res, 502, { error: "Não foi possível consultar o pedido na loja." });
    const order = Array.isArray(rows) ? rows[0] : null;
    if (!order || order.pagarme_order_id !== pagarmeOrderId) return reply(res, 404, { error: "Pedido da loja não encontrado." });
    if (order.payment_method !== method) return reply(res, 409, { error: "A forma de pagamento validada não corresponde ao pedido." });
    if (Number(providerOrder.amount) !== Number(order.total_cents)) return reply(res, 409, { error: "O valor validado não corresponde ao pedido." });
    if (order.payment_status === targetStatus) return reply(res, 200, { received: true, updated: false, status: targetStatus });
    const update = await fetch(base + "/rest/v1/orders?id=eq." + encodeURIComponent(orderId) +
      "&pagarme_order_id=eq." + encodeURIComponent(pagarmeOrderId), {
        method: "PATCH", headers: { ...dbHeaders, Prefer: "return=minimal" }, body: JSON.stringify({ payment_status: targetStatus })
      });
    if (!update.ok) return reply(res, 502, { error: "Não foi possível atualizar o pagamento no banco." });
    return reply(res, 200, { received: true, updated: true, status: targetStatus });
  } catch (_error) { return reply(res, 500, { error: "Falha ao processar a confirmação do pagamento." }); }
};
