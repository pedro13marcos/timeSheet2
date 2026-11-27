import { sql } from '@vercel/postgres';
import { requireSession, requireAdmin } from './_lib/auth.js';

export default async function handler(req, res) {
    try {
        const session = await requireSession(req, res);
        if (!session) return;

        const ambienteId = session.ambiente_id;

        if (req.method === 'GET') {
            const ativos = await sql`
                SELECT * FROM ponto
                WHERE ambiente_id = ${ambienteId} AND deleted_at IS NULL
                ORDER BY data_completa DESC;
            `;
            const excluidos = await sql`
                SELECT * FROM ponto
                WHERE ambiente_id = ${ambienteId} AND deleted_at IS NOT NULL
                ORDER BY deleted_at DESC;
            `;
            return res.status(200).json({ ativos: ativos.rows, excluidos: excluidos.rows });
        }

        if (req.method === 'POST') {
            const { nome, evento, hora_local, data_completa, resumo } = req.body;
            await sql`
                INSERT INTO ponto (ambiente_id, nome, evento, hora_local, data_completa, resumo)
                VALUES (${ambienteId}, ${nome}, ${evento}, ${hora_local}, ${data_completa}, ${resumo});
            `;
            return res.status(200).json({ sucesso: true });
        }

        if (req.method === 'DELETE') {
            if (!requireAdmin(session, res)) return;
            const { id } = req.query;
            if (!id) return res.status(400).json({ erro: 'ID não fornecido' });

            await sql`
                UPDATE ponto
                SET deleted_at = NOW()
                WHERE id = ${id} AND ambiente_id = ${ambienteId};
            `;
            return res.status(200).json({ sucesso: true });
        }

        return res.status(405).json({ erro: 'Method not allowed' });
    } catch (error) {
        console.error("Erro na API de ponto:", error);
        return res.status(500).json({ erro: error.message });
    }
}
