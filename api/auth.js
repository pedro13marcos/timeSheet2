import { sql } from '@vercel/postgres';
import crypto from 'crypto';
import {
    ensureSchema,
    getSession,
    hashPassword,
    verifyPassword,
    setSessionCookie,
    clearSessionCookie,
    DEFAULT_EMPLOYEES,
    DEFAULT_CLOSINGS
} from './_lib/auth.js';

async function getUserAmbients(usuarioId) {
    const { rows } = await sql`
        SELECT a.id, a.nome, m.role
        FROM membros_ambiente m
        JOIN ambientes a ON a.id = m.ambiente_id
        WHERE m.usuario_id = ${usuarioId}
        ORDER BY a.id ASC;
    `;
    return rows;
}

export default async function handler(req, res) {
    try {
        await ensureSchema();

        if (req.method === 'GET') {
            const session = await getSession(req);
            if (!session) {
                return res.status(401).json({ authenticated: false });
            }
            const ambients = await getUserAmbients(session.usuario_id);
            return res.status(200).json({
                authenticated: true,
                user: {
                    id: session.usuario_id,
                    username: session.username,
                    nome: session.usuario_nome,
                    staff_config: Array.isArray(session.staff_config) ? session.staff_config : []
                },
                ambient: {
                    id: session.ambiente_id,
                    nome: session.ambiente_nome,
                    role: session.role,
                    funcionarios_config: Array.isArray(session.funcionarios_config) ? session.funcionarios_config : [],
                    fechamentos_config: session.fechamentos_config || DEFAULT_CLOSINGS
                },
                ambients
            });
        }

        if (req.method === 'POST') {
            const { action } = req.body || {};

            if (action === 'logout') {
                const session = await getSession(req);
                if (session?.token) {
                    await sql`DELETE FROM sessoes WHERE token = ${session.token};`;
                }
                clearSessionCookie(res);
                return res.status(200).json({ success: true });
            }

            if (action === 'login') {
                const rawUser = (req.body.username || '').trim().toLowerCase();
                const password = req.body.password || '';
                if (!rawUser || !password) {
                    return res.status(400).json({ erro: 'Username and password are required.' });
                }

                const { rows: users } = await sql`
                    SELECT id, username, nome, senha_hash, staff_config
                    FROM usuarios
                    WHERE username = ${rawUser};
                `;
                if (users.length === 0 || !verifyPassword(password, users[0].senha_hash)) {
                    return res.status(401).json({ erro: 'Invalid username or password.' });
                }

                const user = users[0];
                let ambients = await getUserAmbients(user.id);

                if (ambients.length === 0) {
                    const { rows: newAmb } = await sql`
                        INSERT INTO ambientes (nome, criador_id, funcionarios_config, fechamentos_config)
                        VALUES (${`${user.nome}'s Ambient`}, ${user.id}, '[]'::jsonb, ${JSON.stringify(DEFAULT_CLOSINGS)}::jsonb)
                        RETURNING id, nome;
                    `;
                    await sql`
                        INSERT INTO membros_ambiente (ambiente_id, usuario_id, role)
                        VALUES (${newAmb[0].id}, ${user.id}, 'admin');
                    `;
                    ambients = await getUserAmbients(user.id);
                }

                const activeAmbId = ambients[0].id;
                const { rows: ambRows } = await sql`
                    SELECT id, nome, funcionarios_config, fechamentos_config
                    FROM ambientes WHERE id = ${activeAmbId};
                `;

                const token = crypto.randomBytes(32).toString('hex');
                await sql`
                    INSERT INTO sessoes (token, usuario_id, ambiente_id, expires_at)
                    VALUES (${token}, ${user.id}, ${activeAmbId}, NOW() + INTERVAL '30 days');
                `;

                setSessionCookie(res, token);
                const activeAmb = ambients.find(a => a.id === activeAmbId);
                return res.status(200).json({
                    authenticated: true,
                    user: {
                        id: user.id,
                        username: user.username,
                        nome: user.nome,
                        staff_config: Array.isArray(user.staff_config) ? user.staff_config : []
                    },
                    ambient: {
                        id: ambRows[0].id,
                        nome: ambRows[0].nome,
                        role: activeAmb ? activeAmb.role : 'admin',
                        funcionarios_config: Array.isArray(ambRows[0].funcionarios_config) ? ambRows[0].funcionarios_config : [],
                        fechamentos_config: ambRows[0].fechamentos_config || DEFAULT_CLOSINGS
                    },
                    ambients
                });
            }

            if (action === 'register') {
                const rawUser = (req.body.username || '').trim().toLowerCase();
                const password = req.body.password || '';
                const nome = (req.body.nome || rawUser).trim();
                const ambienteNome = (req.body.ambiente_nome || '').trim();

                if (!rawUser || !password) {
                    return res.status(400).json({ erro: 'Username and password are required.' });
                }
                if (rawUser.length < 2 || /\s/.test(rawUser)) {
                    return res.status(400).json({ erro: 'Username must be at least 2 characters with no spaces.' });
                }
                if (password.length < 4) {
                    return res.status(400).json({ erro: 'Password must be at least 4 characters.' });
                }

                const { rows: existing } = await sql`SELECT id FROM usuarios WHERE username = ${rawUser};`;
                if (existing.length > 0) {
                    return res.status(409).json({ erro: 'Username already exists.' });
                }

                const senhaHash = hashPassword(password);
                const { rows: inserted } = await sql`
                    INSERT INTO usuarios (username, nome, senha_hash)
                    VALUES (${rawUser}, ${nome}, ${senhaHash})
                    RETURNING id, username, nome;
                `;
                const newUser = inserted[0];

                const finalName = ambienteNome || `${newUser.nome}'s Ambient`;
                const { rows: createdAmb } = await sql`
                    INSERT INTO ambientes (nome, criador_id, funcionarios_config, fechamentos_config)
                    VALUES (${finalName}, ${newUser.id}, '[]'::jsonb, ${JSON.stringify(DEFAULT_CLOSINGS)}::jsonb)
                    RETURNING id;
                `;
                const activeAmbId = createdAmb[0].id;
                await sql`
                    INSERT INTO membros_ambiente (ambiente_id, usuario_id, role)
                    VALUES (${activeAmbId}, ${newUser.id}, 'admin');
                `;

                const ambients = await getUserAmbients(newUser.id);
                const { rows: ambRows } = await sql`
                    SELECT id, nome, funcionarios_config, fechamentos_config
                    FROM ambientes WHERE id = ${activeAmbId};
                `;

                const token = crypto.randomBytes(32).toString('hex');
                await sql`
                    INSERT INTO sessoes (token, usuario_id, ambiente_id, expires_at)
                    VALUES (${token}, ${newUser.id}, ${activeAmbId}, NOW() + INTERVAL '30 days');
                `;

                setSessionCookie(res, token);
                return res.status(201).json({
                    authenticated: true,
                    user: { ...newUser, staff_config: [] },
                    ambient: {
                        id: ambRows[0].id,
                        nome: ambRows[0].nome,
                        role: 'admin',
                        funcionarios_config: Array.isArray(ambRows[0].funcionarios_config) ? ambRows[0].funcionarios_config : [],
                        fechamentos_config: ambRows[0].fechamentos_config || DEFAULT_CLOSINGS
                    },
                    ambients
                });
            }

            if (action === 'switch_ambient') {
                const session = await getSession(req);
                if (!session) return res.status(401).json({ erro: 'Unauthorized' });

                const targetId = Number(req.body.ambiente_id);
                const { rows: member } = await sql`
                    SELECT ambiente_id FROM membros_ambiente
                    WHERE ambiente_id = ${targetId} AND usuario_id = ${session.usuario_id};
                `;
                if (member.length === 0) {
                    return res.status(403).json({ erro: 'Access denied to this ambient.' });
                }

                await sql`
                    UPDATE sessoes SET ambiente_id = ${targetId}
                    WHERE token = ${session.token};
                `;

                const ambients = await getUserAmbients(session.usuario_id);
                const { rows: ambRows } = await sql`
                    SELECT id, nome, funcionarios_config, fechamentos_config
                    FROM ambientes WHERE id = ${targetId};
                `;
                const switchedAmb = ambients.find(a => a.id === targetId);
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
                        role: switchedAmb ? switchedAmb.role : 'non-admin',
                        funcionarios_config: Array.isArray(ambRows[0].funcionarios_config) ? ambRows[0].funcionarios_config : [],
                        fechamentos_config: ambRows[0].fechamentos_config || DEFAULT_CLOSINGS
                    },
                    ambients
                });
            }

            if (action === 'create_ambient') {
                const session = await getSession(req);
                if (!session) return res.status(401).json({ erro: 'Unauthorized' });

                const nome = (req.body.nome || '').trim();
                if (!nome) return res.status(400).json({ erro: 'Ambient name is required.' });

                const { rows: createdAmb } = await sql`
                    INSERT INTO ambientes (nome, criador_id, funcionarios_config, fechamentos_config)
                    VALUES (${nome}, ${session.usuario_id}, '[]'::jsonb, ${JSON.stringify(DEFAULT_CLOSINGS)}::jsonb)
                    RETURNING id, nome, funcionarios_config, fechamentos_config;
                `;
                const newAmb = createdAmb[0];

                await sql`
                    INSERT INTO membros_ambiente (ambiente_id, usuario_id, role)
                    VALUES (${newAmb.id}, ${session.usuario_id}, 'admin');
                `;
                await sql`
                    UPDATE sessoes SET ambiente_id = ${newAmb.id}
                    WHERE token = ${session.token};
                `;

                const ambients = await getUserAmbients(session.usuario_id);
                return res.status(201).json({
                    authenticated: true,
                    user: {
                        id: session.usuario_id,
                        username: session.username,
                        nome: session.usuario_nome,
                        staff_config: Array.isArray(session.staff_config) ? session.staff_config : []
                    },
                    ambient: { ...newAmb, role: 'admin' },
                    ambients
                });
            }

            return res.status(400).json({ erro: 'Invalid action.' });
        }

        return res.status(405).json({ erro: 'Method not allowed' });
    } catch (error) {
        console.error('Auth API error:', error);
        return res.status(500).json({ erro: error.message });
    }
}
