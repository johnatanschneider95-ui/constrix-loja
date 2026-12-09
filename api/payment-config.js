// Publica somente a chave pública necessária para tokenização no navegador.
module.exports = (req, res) => {
  if (req.method !== "GET") return res.status(405).json({ error: "Método não permitido." });
  const publicKey = process.env.STONE_PUBLIC_KEY;
  if (!publicKey) return res.status(503).json({ error: "Chave pública não configurada." });
  res.setHeader("Cache-Control", "public, max-age=300, s-maxage=300");
  return res.status(200).json({ public_key: publicKey });
};
