import { sql } from '@vercel/postgres';
import crypto from 'crypto';

const DEFAULT_EMPLOYEES = [
    { nome: 'Pedro', cor: '#2196F3' },
    { nome: 'Max', cor: '#9c27b0' },
    { nome: 'Carlos', cor: '#ff9800' },
    { nome: 'Sanny', cor: '#009688' }
];

const DEFAULT_CLOSINGS = {
    Monday: '23:00',
    Tuesday: '23:00',
    Wednesday: '23:00',
    Thursday: '23:00',
    Friday: '01:00 ND',
    Saturday: '01:00 ND',
    Sunday: '22:00'
};

let schemaPromise = null;

export function hashPassword(password) {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(password, salt, 64).toString('hex');
    return `${salt}:${derived}`;
}

export function verifyPassword(password, storedHash) {
    if (!storedHash || !storedHash.includes(':')) return false;
    const [salt, keyHex] = storedHash.split(':');
    const keyBuf = Buffer.from(keyHex, 'hex');
    const derivedBuf = crypto.scryptSync(password, salt, 64);
    if (keyBuf.length !== derivedBuf.length) return false;
    return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

export function parseCookies(req) {
    const header = req.headers?.cookie || '';
    const cookies = {};
    header.split(';').forEach(part => {
        const idx = part.indexOf('=');
        if (idx > -1) {
            const k = part.slice(0, idx).trim();
            const v = part.slice(idx + 1).trim();
            cookies[k] = decodeURIComponent(v);
        }
    });
    return cookies;
}

export function setSessionCookie(res, token) {
    const maxAge = 60 * 60 * 24 * 30; // 30 days
    res.setHeader(
        'Set-Cookie',
        `bouttime_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`
    );
}

export function clearSessionCookie(res) {
    res.setHeader(
        'Set-Cookie',
        'bouttime_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'
    );
}

export async function ensureSchema() {
    if (!schemaPromise) {
        schemaPromise = runSchemaMigration().catch(err => {
            schemaPromise = null;
            throw err;
        });
    }
    return schemaPromise;
}

async function runSchemaMigration() {
    // 1. Users table
    await sql`
        CREATE TABLE IF NOT EXISTS usuarios (
            id SERIAL PRIMARY KEY,
            username VARCHAR(100) UNIQUE NOT NULL,
            nome VARCHAR(100) NOT NULL,
            senha_hash TEXT NOT NULL,
            staff_config JSONB DEFAULT '[]'::jsonb,
            created_at TIMESTAMP DEFAULT NOW()
        );
    `;
    await sql`ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS staff_config JSONB DEFAULT '[]'::jsonb;`;

    // 2. Ambients table
    await sql`
        CREATE TABLE IF NOT EXISTS ambientes (
            id SERIAL PRIMARY KEY,
            nome VARCHAR(100) NOT NULL,
            criador_id INT REFERENCES usuarios(id) ON DELETE SET NULL,
            funcionarios_config JSONB,
            fechamentos_config JSONB,
            created_at TIMESTAMP DEFAULT NOW()
        );
    `;

    // 3. Ambient memberships
    await sql`
        CREATE TABLE IF NOT EXISTS membros_ambiente (
            id SERIAL PRIMARY KEY,
            ambiente_id INT NOT NULL REFERENCES ambientes(id) ON DELETE CASCADE,
            usuario_id INT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
            role VARCHAR(30) DEFAULT 'admin',
            UNIQUE(ambiente_id, usuario_id)
        );
    `;

    // 4. Sessions table
    await sql`
        CREATE TABLE IF NOT EXISTS sessoes (
            token TEXT PRIMARY KEY,
            usuario_id INT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
            ambiente_id INT NOT NULL REFERENCES ambientes(id) ON DELETE CASCADE,
            created_at TIMESTAMP DEFAULT NOW(),
            expires_at TIMESTAMP NOT NULL
        );
    `;

    // 5. Ensure default Main Ambient (id=1) exists for legacy data
    const { rows: existingAmb } = await sql`SELECT id FROM ambientes WHERE id = 1;`;
    if (existingAmb.length === 0) {
        await sql`
            INSERT INTO ambientes (id, nome, criador_id, funcionarios_config, fechamentos_config)
            VALUES (1, 'Main Ambient', NULL, ${JSON.stringify(DEFAULT_EMPLOYEES)}::jsonb, ${JSON.stringify(DEFAULT_CLOSINGS)}::jsonb)
            ON CONFLICT (id) DO NOTHING;
        `;
        await sql`
            SELECT setval(pg_get_serial_sequence('ambientes', 'id'), COALESCE((SELECT MAX(id) FROM ambientes), 1));
        `;
    }

    // 6. Migrate existing 'ponto' table
    await sql`
        CREATE TABLE IF NOT EXISTS ponto (
            id SERIAL PRIMARY KEY,
            nome VARCHAR(100) NOT NULL,
            evento VARCHAR(50) NOT NULL,
            hora_local VARCHAR(50) NOT NULL,
            data_completa TIMESTAMP NOT NULL,
            resumo VARCHAR(255),
            deleted_at TIMESTAMP DEFAULT NULL,
            ambiente_id INT DEFAULT 1
        );
    `;
    await sql`ALTER TABLE ponto ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP DEFAULT NULL;`;
    await sql`ALTER TABLE ponto ADD COLUMN IF NOT EXISTS ambiente_id INT DEFAULT 1;`;
    await sql`UPDATE ponto SET ambiente_id = 1 WHERE ambiente_id IS NULL;`;

    // 7. Migrate existing 'escalas' table
    await sql`
        CREATE TABLE IF NOT EXISTS escalas (
            id SERIAL PRIMARY KEY,
            nome TEXT NOT NULL,
            data_turno DATE NOT NULL,
            turno_texto TEXT NOT NULL,
            ambiente_id INT DEFAULT 1
        );
    `;
    await sql`ALTER TABLE escalas ADD COLUMN IF NOT EXISTS ambiente_id INT DEFAULT 1;`;
    await sql`UPDATE escalas SET ambiente_id = 1 WHERE ambiente_id IS NULL;`;
    await sql`ALTER TABLE escalas DROP CONSTRAINT IF EXISTS escalas_nome_data_turno_key;`;
    try {
        await sql`ALTER TABLE escalas ADD CONSTRAINT escalas_ambiente_nome_data_unique UNIQUE(ambiente_id, nome, data_turno);`;
    } catch (e) {
        // Constraint already exists
    }

    // 8. Migrate existing 'push_subscriptions' table
    await sql`
        CREATE TABLE IF NOT EXISTS push_subscriptions (
            id SERIAL PRIMARY KEY,
            endpoint TEXT UNIQUE NOT NULL,
            p256dh TEXT NOT NULL,
            auth TEXT NOT NULL,
            ambiente_id INT DEFAULT 1,
            usuario_id INT
        );
    `;
    await sql`ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS ambiente_id INT DEFAULT 1;`;
    await sql`ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS usuario_id INT;`;
    await sql`UPDATE push_subscriptions SET ambiente_id = 1 WHERE ambiente_id IS NULL;`;

    // 9. Seed 'test' user (username: test, password: test) with its own isolated Test Ambient
    const { rows: testUsers } = await sql`SELECT id FROM usuarios WHERE username = 'test';`;
    if (testUsers.length === 0) {
        const testHash = hashPassword('test');
        const { rows: insertedUser } = await sql`
            INSERT INTO usuarios (username, nome, senha_hash)
            VALUES ('test', 'Test User', ${testHash})
            RETURNING id;
        `;
        const testUserId = insertedUser[0].id;
        const { rows: insertedAmb } = await sql`
            INSERT INTO ambientes (nome, criador_id, funcionarios_config, fechamentos_config)
            VALUES ('Test Ambient', ${testUserId}, '[]'::jsonb, ${JSON.stringify(DEFAULT_CLOSINGS)}::jsonb)
            RETURNING id;
        `;
        await sql`
            INSERT INTO membros_ambiente (ambiente_id, usuario_id, role)
            VALUES (${insertedAmb[0].id}, ${testUserId}, 'admin')
            ON CONFLICT (ambiente_id, usuario_id) DO NOTHING;
        `;
    }
}

export async function getSession(req) {
    await ensureSchema();

    const cookies = parseCookies(req);
    let token = cookies.bouttime_session;

    if (!token && req.headers?.authorization?.startsWith('Bearer ')) {
        token = req.headers.authorization.slice(7).trim();
    }

    if (!token) return null;

    const { rows } = await sql`
        SELECT
            s.token,
            s.usuario_id,
            s.ambiente_id,
            s.expires_at,
            u.username,
            u.nome AS usuario_nome,
            u.staff_config,
            a.nome AS ambiente_nome,
            a.funcionarios_config,
            a.fechamentos_config,
            COALESCE(m.role, 'non-admin') AS role
        FROM sessoes s
        JOIN usuarios u ON u.id = s.usuario_id
        JOIN ambientes a ON a.id = s.ambiente_id
        LEFT JOIN membros_ambiente m ON m.ambiente_id = s.ambiente_id AND m.usuario_id = s.usuario_id
        WHERE s.token = ${token} AND s.expires_at > NOW();
    `;

    if (rows.length === 0) return null;
    return rows[0];
}

export async function requireSession(req, res) {
    const session = await getSession(req);
    if (!session) {
        res.status(401).json({ erro: 'Unauthorized. Please log in.' });
        return null;
    }
    return session;
}

export function requireAdmin(session, res) {
    if (!session || session.role !== 'admin') {
        res.status(403).json({ erro: 'Admin permission required for this action.' });
        return false;
    }
    return true;
}

export { DEFAULT_EMPLOYEES, DEFAULT_CLOSINGS };
