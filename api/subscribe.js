import { sql } from '@vercel/postgres';
import { requireSession } from './_lib/auth.js';

export default async function handler(req, res) {
  try {
    const session = await requireSession(req, res);
    if (!session) return;

    const ambienteId = session.ambiente_id;
    const usuarioId = session.usuario_id;

    if (req.method === 'POST') {
      const subscription = req.body;
      if (!subscription || !subscription.endpoint) {
        return res.status(400).json({ error: 'Inscrição inválida' });
      }

      const endpoint = subscription.endpoint;
      const p256dh = subscription.keys.p256dh;
      const auth = subscription.keys.auth;

      await sql`
        INSERT INTO push_subscriptions (endpoint, p256dh, auth, ambiente_id, usuario_id)
        VALUES (${endpoint}, ${p256dh}, ${auth}, ${ambienteId}, ${usuarioId})
        ON CONFLICT (endpoint) DO UPDATE
        SET ambiente_id = ${ambienteId}, usuario_id = ${usuarioId}, p256dh = ${p256dh}, auth = ${auth};
      `;

      return res.status(201).json({ success: true });
    }

    if (req.method === 'DELETE') {
      const { endpoint } = req.body;
      if (!endpoint) {
        return res.status(400).json({ error: 'Endpoint obrigatório' });
      }

      await sql`
        DELETE FROM push_subscriptions
        WHERE endpoint = ${endpoint} AND ambiente_id = ${ambienteId};
      `;

      return res.status(200).json({ success: true });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (error) {
    console.error("Erro na API de subscribe:", error);
    return res.status(500).json({ error: error.message });
  }
}
