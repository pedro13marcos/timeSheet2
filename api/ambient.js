import { sql } from '@vercel/postgres';
import { requireSession, DEFAULT_EMPLOYEES, DEFAULT_CLOSINGS } from './_lib/auth.js';

export default async function handler(req, res) {
    try {
        const session = await requireSession(req, res);
        if (!session) return;

        if (req.method === 'GET') {
            return res.status(200).json({
                id: session.ambiente_id,
                nome: session.ambiente_nome,
                funcionarios_config: session.funcionarios_config || DEFAULT_EMPLOYEES,
                fechamentos_config: session.fechamentos_config || DEFAULT_CLOSINGS
            });
        }

        if (req.method === 'PUT') {
            const { funcionarios_config, fechamentos_config, nome } = req.body || {};

            if (funcionarios_config !== undefined) {
                await sql`
                    UPDATE ambientes
                    SET funcionarios_config = ${JSON.stringify(funcionarios_config)}::jsonb
                    WHERE id = ${session.ambiente_id};
                `;
            }

            if (fechamentos_config !== undefined) {
                await sql`
                    UPDATE ambientes
                    SET fechamentos_config = ${JSON.stringify(fechamentos_config)}::jsonb
                    WHERE id = ${session.ambiente_id};
                `;
            }

            if (nome && typeof nome === 'string' && nome.trim()) {
                await sql`
                    UPDATE ambientes
                    SET nome = ${nome.trim()}
                    WHERE id = ${session.ambiente_id};
                `;
            }

            return res.status(200).json({ success: true });
        }

        return res.status(405).json({ erro: 'Method not allowed' });
    } catch (error) {
        console.error('Ambient API error:', error);
        return res.status(500).json({ erro: error.message });
    }
}
