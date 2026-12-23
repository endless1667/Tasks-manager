"use strict";
// Banco de dados (SQLite embutido no Node): contas, sessões e o documento de
// cada conta (tarefas, lembretes, histórico e tema; ver tasks-doc.js).
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const tasksDoc = require("../tasks-doc.js");

const day_ms = 24 * 60 * 60 * 1000;
// Com "Manter conectado", a sessão acaba depois de 30 dias sem uso; sem isso,
// depois de 12 horas. Em qualquer caso, dura no máximo 180 dias.
const session_max_age_ms = 180 * day_ms;
const idle_limit_ms = { remember: 30 * day_ms, temporary: day_ms / 2 };
// Um aparelho que ficou mais tempo que isto sem abrir o app ainda junta os
// dados, mas sem saber o que foi excluído nesse meio-tempo.
const revision_max_age_ms = 400 * day_ms;

// Cada item leva o banco de uma versão para a seguinte. Não mude um item já
// publicado: acrescente outro.
const migrations = [
    // AUTOINCREMENT: o id de uma conta excluída nunca passa para outra.
    `CREATE TABLE accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        public_id TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY,
        account_id INTEGER NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
        remember INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX sessions_by_account ON sessions (account_id);
    CREATE TABLE docs (
        account_id INTEGER PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
        rev TEXT NOT NULL,
        doc TEXT NOT NULL
    ) STRICT;
    -- Versões por que o documento de cada conta já passou (só os ids).
    CREATE TABLE revisions (
        account_id INTEGER NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
        rev TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (account_id, rev)
    ) STRICT, WITHOUT ROWID;`
];

// O banco guarda só o resumo do token: uma cópia do banco não abre sessões.
function hashToken(token) {
    return crypto.createHash("sha256").update(token).digest("hex");
}

function loadDatabaseSync() {
    try {
        return require("node:sqlite").DatabaseSync;
    } catch (error) {
        throw new Error(`O servidor precisa do Node 22.13 ou mais novo. Este é o ${process.version}: instale um novo em https://nodejs.org.`);
    }
}

function openStore(file) {
    const DatabaseSync = loadDatabaseSync();
    let db = null;

    // Tudo dentro de fn vale junto ou não vale.
    function transaction(fn) {
        db.exec("BEGIN IMMEDIATE");
        try {
            const result = fn();
            db.exec("COMMIT");
            return result;
        } catch (error) {
            try {
                db.exec("ROLLBACK");
            } catch (rollback_error) {
                // Com o disco cheio, o próprio SQLite já desfez tudo.
            }
            throw error;
        }
    }

    function run(sql, ...values) {
        return db.prepare(sql).run(...values).changes;
    }

    function get(sql, ...values) {
        return db.prepare(sql).get(...values);
    }

    // Quanto esperar se outro programa estiver gravando.
    function setBusyTimeout(ms) {
        db.exec(`PRAGMA busy_timeout = ${ms}`);
    }

    try {
        if (file !== ":memory:") {
            // No Linux e no macOS, só quem roda o servidor lê o que ele grava.
            process.umask(0o077);
            fs.mkdirSync(path.dirname(file), { recursive: true });
        }
        db = new DatabaseSync(file);
        setBusyTimeout(5000);
        // secure_delete: o que é excluído não continua legível dentro do arquivo.
        db.exec("PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;");
        try {
            db.exec("PRAGMA journal_mode = WAL");
        } catch (error) {
            // Outro programa está criando este mesmo banco. O modo fica gravado no
            // arquivo: basta que um dos dois consiga.
        }
        // Lê a versão já dentro da transação: o servidor e o admin.js podem
        // abrir um banco novo ao mesmo tempo.
        transaction(() => {
            const { user_version } = get("PRAGMA user_version");
            if (user_version > migrations.length) {
                throw new Error("ele foi criado por uma versão mais nova do app. Atualize o app.");
            }
            migrations.slice(user_version).forEach((sql, index) => {
                db.exec(sql);
                db.exec(`PRAGMA user_version = ${user_version + index + 1}`);
            });
        });
    } catch (error) {
        if (db) {
            db.close();
        }
        throw new Error(`Não foi possível abrir o banco de dados (${file}): ${error.message}`);
    }

    function findAccountByEmail(email) {
        return get("SELECT * FROM accounts WHERE email = ?", email);
    }

    function hasRevision(account_id, rev) {
        return get("SELECT 1 FROM revisions WHERE account_id = ? AND rev = ?", account_id, rev) !== undefined;
    }

    function readDoc(account_id) {
        const { rev, doc } = get("SELECT rev, doc FROM docs WHERE account_id = ?", account_id);
        return { rev: rev, doc: JSON.parse(doc) };
    }

    return {
        findAccountByEmail,
        hasRevision,
        readDoc,

        listAccounts() {
            return db.prepare("SELECT name, email, created_at FROM accounts ORDER BY email").all();
        },

        // Devolve null se o e-mail já tem conta.
        createAccount({ name, email, password_hash }) {
            return transaction(() => {
                if (findAccountByEmail(email)) {
                    return null;
                }
                const now = Date.now();
                const rev = tasksDoc.createId();
                const { id } = get(
                    `INSERT INTO accounts (public_id, name, email, password_hash, created_at)
                     VALUES (?, ?, ?, ?, ?) RETURNING id`,
                    tasksDoc.createId(), name, email, password_hash, now
                );
                run("INSERT INTO docs (account_id, rev, doc) VALUES (?, ?, ?)", id, rev, JSON.stringify(tasksDoc.createDoc({})));
                run("INSERT INTO revisions (account_id, rev, created_at) VALUES (?, ?, ?)", id, rev, now);
                return findAccountByEmail(email);
            });
        },

        updateName(account_id, name) {
            run("UPDATE accounts SET name = ? WHERE id = ?", name, account_id);
        },

        // Devolve false se outra conta já usa o e-mail.
        updateEmail(account_id, email) {
            return transaction(() => {
                const owner = findAccountByEmail(email);
                if (owner && owner.id !== account_id) {
                    return false;
                }
                run("UPDATE accounts SET email = ? WHERE id = ?", email, account_id);
                return true;
            });
        },

        // Trocar a senha encerra todas as sessões da conta.
        updatePassword(account_id, password_hash) {
            transaction(() => {
                run("UPDATE accounts SET password_hash = ? WHERE id = ?", password_hash, account_id);
                run("DELETE FROM sessions WHERE account_id = ?", account_id);
            });
        },

        // Sessões, documento e versões vão junto (ON DELETE CASCADE).
        deleteAccount(account_id) {
            run("DELETE FROM accounts WHERE id = ?", account_id);
        },

        createSession(account_id, remember) {
            const token = crypto.randomBytes(32).toString("base64url");
            const now = Date.now();
            run(
                "INSERT INTO sessions (token_hash, account_id, remember, created_at, last_used_at) VALUES (?, ?, ?, ?, ?)",
                hashToken(token), account_id, remember ? 1 : 0, now, now
            );
            return token;
        },

        // Devolve { account, remember, token_hash }, ou null se a sessão não
        // existe ou venceu.
        findSession(token, now = Date.now()) {
            const session = get("SELECT * FROM sessions WHERE token_hash = ?", hashToken(token));
            if (!session) {
                return null;
            }
            const idle_limit = session.remember ? idle_limit_ms.remember : idle_limit_ms.temporary;
            if (now - session.last_used_at > idle_limit || now - session.created_at > session_max_age_ms) {
                run("DELETE FROM sessions WHERE token_hash = ?", session.token_hash);
                return null;
            }
            if (now - session.last_used_at > 5 * 60 * 1000) {
                // Com o banco ocupado ou o disco cheio, fica para a próxima visita:
                // dá para ver as tarefas do mesmo jeito.
                setBusyTimeout(0);
                try {
                    run("UPDATE sessions SET last_used_at = ? WHERE token_hash = ?", now, session.token_hash);
                } catch (error) {
                    // Nada a fazer agora.
                }
                setBusyTimeout(5000);
            }
            return {
                account: get("SELECT * FROM accounts WHERE id = ?", session.account_id),
                remember: session.remember === 1,
                token_hash: session.token_hash
            };
        },

        endSession(token_hash) {
            run("DELETE FROM sessions WHERE token_hash = ?", token_hash);
        },

        endOtherSessions(account_id, token_hash) {
            run("DELETE FROM sessions WHERE account_id = ? AND token_hash <> ?", account_id, token_hash);
        },

        // Grava o documento se ele partiu da versão atual. Repetir um envio já
        // aplicado também dá certo (a resposta pode ter se perdido no caminho).
        saveDoc(account_id, { rev, base_rev, doc }) {
            return transaction(() => {
                if (hasRevision(account_id, rev)) {
                    return true;
                }
                if (run("UPDATE docs SET rev = ?, doc = ? WHERE account_id = ? AND rev = ?", rev, doc, account_id, base_rev) === 0) {
                    return false;
                }
                // A idade de uma versão conta desde que ela deixou de ser a atual.
                const now = Date.now();
                run("UPDATE revisions SET created_at = ? WHERE account_id = ? AND rev = ?", now, account_id, base_rev);
                run("INSERT INTO revisions (account_id, rev, created_at) VALUES (?, ?, ?)", account_id, rev, now);
                return true;
            });
        },

        removeOldRows(now = Date.now()) {
            // A versão atual fica, mesmo em uma conta parada há muito tempo.
            run(
                "DELETE FROM revisions WHERE created_at < ? AND rev NOT IN (SELECT rev FROM docs)",
                now - revision_max_age_ms
            );
            run(
                "DELETE FROM sessions WHERE created_at < ? OR last_used_at < ?",
                now - session_max_age_ms, now - idle_limit_ms.remember
            );
        },

        // Cópia completa do banco, mesmo com o servidor rodando.
        copyTo(file) {
            run("VACUUM INTO ?", file);
        },

        close() {
            db.close();
        }
    };
}

module.exports = { openStore, session_max_age_ms };
