import { sql } from '@vercel/postgres';
import webpush from 'web-push';
import { requireSession, requireAdmin } from './_lib/auth.js';

// Configuração das chaves VAPID usando as variáveis de ambiente da Vercel
webpush.setVapidDetails(
  'mailto:pedromarcos212@gmail.com',
  process.env.VAPID_PUBLIC_KEY,
  process.env.VAPID_PRIVATE_KEY
);

export default async function handler(req, res) {
  try {
    const session = await requireSession(req, res);
    if (!session) return;

    const ambienteId = session.ambiente_id;

    if (req.method === 'GET') {
      const { rows } = await sql`
        SELECT * FROM escalas
        WHERE ambiente_id = ${ambienteId};
      `;
      return res.status(200).json(rows);
    }

    if (req.method === 'POST') {
      if (!requireAdmin(session, res)) return;
      const { nome, data_turno, turno_texto } = req.body;

      // Verifica se já existiam registros para esta semana neste ambiente
      const { rows: existingRows } = await sql`
        SELECT * FROM escalas
        WHERE ambiente_id = ${ambienteId} AND data_turno = ${data_turno};
      `;
      const jaExistia = existingRows.length > 0;

      // Salva ou atualiza o turno
      await sql`
        INSERT INTO escalas (ambiente_id, nome, data_turno, turno_texto)
        VALUES (${ambienteId}, ${nome}, ${data_turno}, ${turno_texto})
        ON CONFLICT (ambiente_id, nome, data_turno) DO UPDATE SET turno_texto = ${turno_texto};
      `;

      // Prepara a notificação push
      const mensagemTitulo = `${session.ambiente_nome} - Atualização de Escala`;
      const mensagemTexto = jaExistia
        ? `O roster da semana começando em ${data_turno} foi alterado.`
        : `O roster da semana começando em ${data_turno} já está disponível.`;

      // Busca inscrições push apenas deste ambiente
      try {
        const { rows: subs } = await sql`
          SELECT * FROM push_subscriptions
          WHERE ambiente_id = ${ambienteId};
        `;
        const payload = JSON.stringify({ title: mensagemTitulo, body: mensagemTexto });

        subs.forEach(sub => {
          const pushSub = {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth }
          };
          webpush.sendNotification(pushSub, payload).catch(async (err) => {
            if (err.statusCode === 410 || err.statusCode === 404) {
              await sql`DELETE FROM push_subscriptions WHERE endpoint = ${sub.endpoint};`;
            }
          });
        });
      } catch (pushErr) {
        console.log("Aviso: Tabela push_subscriptions ainda não criada ou sem inscritos.");
      }

      return res.status(200).json({ success: true });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (error) {
    console.error("Erro na API de escala:", error);
    return res.status(500).json({ error: error.message });
  }
}
