import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';
import { fileURLToPath } from 'url';
import { ensureStateExists, getStatePath } from '../utils/auth.js';
import { encryptFile } from '../utils/crypto.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ASSETS_BIN_PATH = path.join(__dirname, '../../assets/state.bin');

interface Cookie {
    name: string;
    value: string;
    domain: string;
    path: string;
    expires: number;
    httpOnly: boolean;
    secure: boolean;
    sameSite: 'Strict' | 'Lax' | 'None';
}

interface StorageState {
    cookies: Cookie[];
    origins: unknown[];
}

function promptToken(): Promise<string> {
    if (process.env.DUOLINGO_JWT) {
        return Promise.resolve(process.env.DUOLINGO_JWT.trim());
    }

    const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
    });

    return new Promise((resolve) => {
        rl.question('Paste your Duolingo jwt_token cookie value: ', (answer) => {
            rl.close();
            resolve(answer.trim().replace(/^["']|["']$/g, ''));
        });
    });
}

function decodeJwtPayload(token: string): { sub?: number | string; exp?: number } {
    const parts = token.split('.');
    if (parts.length !== 3) {
        throw new Error('Invalid JWT format (expected 3 dot-separated parts).');
    }
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
}

async function verifyToken(token: string, userId: number | string): Promise<{ username?: string; streak?: number }> {
    const response = await fetch(`https://www.duolingo.com/2017-06-30/users/${userId}?fields=streak,username`, {
        headers: {
            Authorization: `Bearer ${token}`,
            'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        },
    });

    if (!response.ok) {
        throw new Error(`Duolingo API rejected token (HTTP ${response.status}).`);
    }

    return response.json() as Promise<{ username?: string; streak?: number }>;
}

function upsertCookie(cookies: Cookie[], cookie: Cookie): void {
    const index = cookies.findIndex((c) => c.name === cookie.name && c.domain === cookie.domain);
    if (index >= 0) {
        cookies[index] = { ...cookies[index], ...cookie };
    } else {
        cookies.push(cookie);
    }
}

(async () => {
    try {
        const token = await promptToken();
        if (!token) {
            console.error('❌ No token provided.');
            process.exit(1);
        }

        const payload = decodeJwtPayload(token);
        if (!payload.sub) {
            throw new Error('JWT payload is missing "sub" user ID.');
        }

        console.log('Verifying token with Duolingo...');
        const user = await verifyToken(token, payload.sub);
        console.log(`✅ Token verified! User: ${user.username ?? payload.sub}, Streak: ${user.streak ?? 'unknown'}`);

        const existingStatePath = ensureStateExists();
        const statePath = getStatePath();
        const state: StorageState = existingStatePath
            ? JSON.parse(fs.readFileSync(existingStatePath, 'utf8'))
            : { cookies: [], origins: [] };

        const oneYearFromNow = Math.floor(Date.now() / 1000) + 365 * 24 * 60 * 60;

        upsertCookie(state.cookies, {
            name: 'jwt_token',
            value: token,
            domain: '.duolingo.com',
            path: '/',
            expires: oneYearFromNow,
            httpOnly: false,
            secure: true,
            sameSite: 'Lax',
        });

        upsertCookie(state.cookies, {
            name: 'logged_in',
            value: 'true',
            domain: '.duolingo.com',
            path: '/',
            expires: oneYearFromNow,
            httpOnly: false,
            secure: true,
            sameSite: 'Lax',
        });

        fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
        console.log(`✅ Updated ${statePath}`);

        encryptFile(statePath, ASSETS_BIN_PATH);
        console.log(`✅ Encrypted to ${ASSETS_BIN_PATH}`);
        console.log('Next: run `pnpm run login-verify` (optional), then commit and push `assets/state.bin`.');
    } catch (error) {
        console.error('❌ Failed to import token:', error instanceof Error ? error.message : error);
        process.exit(1);
    }
})();
