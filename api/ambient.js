import { sql } from '@vercel/postgres';
import { requireSession, requireAdmin, DEFAULT_CLOSINGS } from './_lib/auth.js';

export default async function handler(req, res) {
    try {
        const session = await requireSession(req, res);
        if (!session) return;

        if (req.method === 'GET') {
            return res.status(200).json({
                id: session.ambiente_id,
                nome: session.ambiente_nome,
                role: session.role,
                funcionarios_config: Array.isArray(session.funcionarios_config) ? session.funcionarios_config : [],
                fechamentos_config: session.fechamentos_config || DEFAULT_CLOSINGS,
                staff_config: Array.isArray(session.staff_config) ? session.staff_config : []
            });
        }

        if (req.method === 'PUT') {
            const { funcionarios_config, fechamentos_config, nome, staff_config, action } = req.body || {};

            if (action === 'sync_all_staff') {
                const staffList = Array.isArray(staff_config)
                    ? staff_config
                    : (Array.isArray(session.staff_config) ? session.staff_config : []);

                await sql`
                    UPDATE usuarios
                    SET staff_config = ${JSON.stringify(staffList)}::jsonb
                    WHERE id = ${session.usuario_id};
                `;

                const { rows: updatedAmbs } = await sql`
                    UPDATE ambientes a
                    SET funcionarios_config = ${JSON.stringify(staffList)}::jsonb
                    FROM membros_ambiente m
                    WHERE m.ambiente_id = a.id
                      AND m.usuario_id = ${session.usuario_id}
                      AND m.role = 'admin'
                    RETURNING a.id;
                `;

                return res.status(200).json({
                    success: true,
                    synced_count: updatedAmbs.length,
                    staff_config: staffList
                });
            }

            if (staff_config !== undefined) {
                await sql`
                    UPDATE usuarios
                    SET staff_config = ${JSON.stringify(staff_config)}::jsonb
                    WHERE id = ${session.usuario_id};
                `;
            }

            if (funcionarios_config !== undefined || fechamentos_config !== undefined || (nome && typeof nome === 'string' && nome.trim())) {
                if (!requireAdmin(session, res)) return;
            }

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

            return res.status(200).json({ success: true, nome: nome ? nome.trim() : session.ambiente_nome });
        }

        if (req.method === 'DELETE') {
            if (!requireAdmin(session, res)) return;

            const { rows: userAmbs } = await sql`
                SELECT a.id, a.nome, m.role
                FROM membros_ambiente m
                JOIN ambientes a ON a.id = m.ambiente_id
                WHERE m.usuario_id = ${session.usuario_id}
                ORDER BY a.id ASC;
            `;

            if (userAmbs.length <= 1) {
                return res.status(400).json({ erro: 'Cannot delete your only ambient. Create another ambient first.' });
            }

            const remaining = userAmbs.filter(a => a.id !== session.ambiente_id);
            const nextAmbId = remaining[0].id;
            const nextRole = remaining[0].role;

            await sql`
                UPDATE sessoes SET ambiente_id = ${nextAmbId}
                WHERE token = ${session.token};
            `;
            await sql`
                DELETE FROM ambientes WHERE id = ${session.ambiente_id};
            `;

            const { rows: ambRows } = await sql`
                SELECT id, nome, funcionarios_config, fechamentos_config
                FROM ambientes WHERE id = ${nextAmbId};
            `;
            const ambients = await sql`
                SELECT a.id, a.nome, m.role
                FROM membros_ambiente m
                JOIN ambientes a ON a.id = m.ambiente_id
                WHERE m.usuario_id = ${session.usuario_id}
                ORDER BY a.id ASC;
            `;

            return res.status(200).json({
                authenticated: true,
                user: {
                    id: session.usuario_id,
                    username: session.username,
                    nome: session.usuario_nome,
                    staff_config: Array.isArray(session.staff_config) ? session.staff_config : []
                },
                ambient: {
                    id: ambRows[0].id,
                    nome: ambRows[0].nome,
                    role: nextRole,
                    funcionarios_config: Array.isArray(ambRows[0].funcionarios_config) ? ambRows[0].funcionarios_config : [],
                    fechamentos_config: ambRows[0].fechamentos_config || DEFAULT_CLOSINGS
                },
                ambients: ambients.rows
            });
        }

        return res.status(405).json({ erro: 'Method not allowed' });
    } catch (error) {
        console.error('Ambient API error:', error);
        return res.status(500).json({ erro: error.message });
    }
}
