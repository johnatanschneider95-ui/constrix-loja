// Consulta do status do pagamento, validando novamente na Pagar.me antes de atualizar o banco.
const reply = (res, status, body) => res.status(status).json(body);
module.exports = async (req, res) => {
  if (req.method !== "GET") return reply(res, 405, { error: "Método não permitido." });
  const orderId = String(req.query?.id || "");
  if (!/^[0-9a-f-]{36}$/i.test(orderId)) return reply(res, 400, { error: "Pedido inválido." });
  const supabaseUrl = process.env.SUPABASE_URL, supabaseKey = process.env.SUPABASE_SECRET_KEY, pagarmeKey = process.env.STONE_SECRET_KEY;
  if (!supabaseUrl || !supabaseKey || !pagarmeKey) return reply(res, 500, { error: "Configuração indisponível." });
  const base = supabaseUrl.replace(/\/$/, "");
  const headers = { apikey: supabaseKey, Authorization: "Bearer " + supabaseKey, "Content-Type": "application/json" };
  try {
    const lookup = await fetch(base + "/rest/v1/orders?id=eq." + encodeURIComponent(orderId) +
      "&select=id,total_cents,pagarme_order_id,payment_status,payment_method", { headers });
    const rows = await lookup.json().catch(() => []);
    if (!lookup.ok) return reply(res, 502, { error: "Não foi possível consultar o pedido." });
    const order = Array.isArray(rows) ? rows[0] : null;
    if (!order) return reply(res, 404, { error: "Pedido não encontrado." });
    if (["paid", "failed", "refunded", "chargedback"].includes(order.payment_status)) return reply(res, 200, { order_id: orderId, status: order.payment_status });
    if (!order.pagarme_order_id) return reply(res, 200, { order_id: orderId, status: "pending" });
    const providerResponse = await fetch("https://api.pagar.me/core/v5/orders/" + encodeURIComponent(order.pagarme_order_id), {
      headers: { Authorization: "Basic " + Buffer.from(pagarmeKey + ":").toString("base64"), Accept: "application/json" }
    });
    const providerOrder = await providerResponse.json().catch(() => ({}));
    if (!providerResponse.ok) return reply(res, 502, { error: "Não foi possível consultar a confirmação na adquirente." });
    const method = providerOrder.charges?.[0]?.payment_method;
    if (providerOrder.id !== order.pagarme_order_id || String(providerOrder.code || "") !== orderId ||
        Number(providerOrder.amount) !== Number(order.total_cents) || method !== order.payment_method) {
      return reply(res, 409, { error: "Os dados do pagamento não correspondem ao pedido da loja." });
    }
    const providerStatus = String(providerOrder.status || "").toLowerCase();
    const matchingCharge = (providerOrder.charges || []).find(charge => charge.payment_method === order.payment_method);
    const chargeStatus = String(matchingCharge?.status || "").toLowerCase();
    console.info("[CONSTRIX][payment_status_checked]", {
      order_id: orderId,
      provider_order_id: String(providerOrder.id || ""),
      provider_order_status: providerStatus,
      charge_status: chargeStatus,
      payment_method: order.payment_method
    });
    const status = providerStatus === "paid" && chargeStatus === "paid"
      ? "paid"
      : ["failed", "canceled"].includes(providerStatus) || ["failed", "canceled"].includes(chargeStatus)
        ? "failed"
        : "pending";
    if (status !== order.payment_status) {
      const update = await fetch(base + "/rest/v1/orders?id=eq." + encodeURIComponent(orderId) +
        "&pagarme_order_id=eq." + encodeURIComponent(order.pagarme_order_id) + "&payment_status=eq." + encodeURIComponent(order.payment_status), {
          method: "PATCH", headers: { ...headers, Prefer: "return=minimal" }, body: JSON.stringify({ payment_status: status })
        });
      if (!update.ok) return reply(res, 502, { error: "Não foi possível atualizar o status do pedido." });
    }
    return reply(res, 200, { order_id: orderId, status });
  } catch (_error) { return reply(res, 500, { error: "Falha ao consultar o pagamento." }); }
};
