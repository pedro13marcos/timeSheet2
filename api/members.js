import { sql } from '@vercel/postgres';
import { requireSession, requireAdmin } from './_lib/auth.js';

export default async function handler(req, res) {
    try {
        const session = await requireSession(req, res);
        if (!session) return;

        const ambienteId = session.ambiente_id;

        if (req.method === 'GET') {
            const { rows } = await sql`
                SELECT m.id, m.usuario_id, m.role, u.username, u.nome
                FROM membros_ambiente m
                JOIN usuarios u ON u.id = m.usuario_id
                WHERE m.ambiente_id = ${ambienteId}
                ORDER BY m.role ASC, u.nome ASC;
            `;
            return res.status(200).json({ members: rows });
        }

        if (!requireAdmin(session, res)) return;

        if (req.method === 'POST') {
            const rawUser = (req.body?.username || '').trim().toLowerCase();
            const role = req.body?.role === 'admin' ? 'admin' : 'non-admin';

            if (!rawUser) {
                return res.status(400).json({ erro: 'Username is required.' });
            }

            const { rows: users } = await sql`
                SELECT id, username, nome FROM usuarios WHERE username = ${rawUser};
            `;
            if (users.length === 0) {
                return res.status(404).json({ erro: `User "${rawUser}" not found.` });
            }

            const targetUser = users[0];
            await sql`
                INSERT INTO membros_ambiente (ambiente_id, usuario_id, role)
                VALUES (${ambienteId}, ${targetUser.id}, ${role})
                ON CONFLICT (ambiente_id, usuario_id) DO UPDATE SET role = ${role};
            `;

            const { rows } = await sql`
                SELECT m.id, m.usuario_id, m.role, u.username, u.nome
                FROM membros_ambiente m
                JOIN usuarios u ON u.id = m.usuario_id
                WHERE m.ambiente_id = ${ambienteId}
                ORDER BY m.role ASC, u.nome ASC;
            `;
            return res.status(200).json({ success: true, members: rows });
        }

        if (req.method === 'PUT') {
            const targetUserId = Number(req.body?.usuario_id);
            const role = req.body?.role === 'admin' ? 'admin' : 'non-admin';

            if (!targetUserId) {
                return res.status(400).json({ erro: 'User ID is required.' });
            }

            if (role !== 'admin') {
                const { rows: admins } = await sql`
                    SELECT usuario_id FROM membros_ambiente
                    WHERE ambiente_id = ${ambienteId} AND role = 'admin';
                `;
                if (admins.length <= 1 && admins.some(a => a.usuario_id === targetUserId)) {
                    return res.status(400).json({ erro: 'Cannot remove the last admin from this ambient.' });
                }
            }

            await sql`
                UPDATE membros_ambiente
                SET role = ${role}
                WHERE ambiente_id = ${ambienteId} AND usuario_id = ${targetUserId};
            `;

            const { rows } = await sql`
                SELECT m.id, m.usuario_id, m.role, u.username, u.nome
                FROM membros_ambiente m
                JOIN usuarios u ON u.id = m.usuario_id
                WHERE m.ambiente_id = ${ambienteId}
                ORDER BY m.role ASC, u.nome ASC;
            `;
            return res.status(200).json({ success: true, members: rows });
        }

        if (req.method === 'DELETE') {
            const targetUserId = Number(req.query?.usuario_id || req.body?.usuario_id);
            if (!targetUserId) {
                return res.status(400).json({ erro: 'User ID is required.' });
            }

            const { rows: admins } = await sql`
                SELECT usuario_id FROM membros_ambiente
                WHERE ambiente_id = ${ambienteId} AND role = 'admin';
            `;
            if (admins.length <= 1 && admins.some(a => a.usuario_id === targetUserId)) {
                return res.status(400).json({ erro: 'Cannot remove the last admin from this ambient.' });
            }

            await sql`
                DELETE FROM membros_ambiente
                WHERE ambiente_id = ${ambienteId} AND usuario_id = ${targetUserId};
            `;

            const { rows } = await sql`
                SELECT m.id, m.usuario_id, m.role, u.username, u.nome
                FROM membros_ambiente m
                JOIN usuarios u ON u.id = m.usuario_id
                WHERE m.ambiente_id = ${ambienteId}
                ORDER BY m.role ASC, u.nome ASC;
            `;
            return res.status(200).json({ success: true, members: rows });
        }

        return res.status(405).json({ erro: 'Method not allowed' });
    } catch (error) {
        console.error('Members API error:', error);
        return res.status(500).json({ erro: error.message });
    }
}
