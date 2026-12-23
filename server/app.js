"use strict";
// O servidor do app: entrega as páginas e responde à API de contas e dados.
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const tasksDoc = require("../tasks-doc.js");
const { readName, readEmail, readNewPassword } = require("./account-fields.js");
const { HttpError, readJson, sendJson, readCookie, security_headers } = require("./http-util.js");
const { hashPassword, verifyPassword } = require("./password.js");
const { RateLimiter } = require("./rate-limit.js");
const { session_max_age_ms } = require("./store.js");

const project_dir = path.join(__dirname, "..");
const cookie_name = "tasks_session";
// Trechos das páginas que o servidor troca antes de entregar.
const account_meta = '<meta name="tasks-account" content="">';
const registration_mark = '<body data-registration="open">';
const small_body_bytes = 10 * 1024;
const doc_body_bytes = 1024 * 1024;

// Só estes arquivos saem da pasta do projeto.
const content_types = { ".css": "text/css", ".js": "text/javascript" };
const public_files = [
    "style.css", "ui.css", "appearance.js", "tasks-doc.js", "tasks-merge.js", "api.js",
    "sync.js", "conf.js", "layout.js", "settings.js", "login.js"
];

const default_limits = {
    login: { max: 10, minutes: 15 },
    login_address: { max: 100, minutes: 15 },
    register: { max: 10, minutes: 60 },
    password: { max: 10, minutes: 15 }
};

// Em IPv6, uma casa ou um servidor alugado recebe uma rede inteira, com 2^64
// endereços: os limites de tentativas contam a rede, não cada endereço.
function networkOf(address) {
    if (!net.isIPv6(address) || address.includes(".")) {
        return address;
    }
    const [start, end] = address.split("::").map((part) => part.split(":").filter(Boolean));
    const groups = end ? [...start, ...Array(8 - start.length - end.length).fill("0"), ...end] : start;
    return groups.slice(0, 4).join(":");
}

function readPublicFile(name) {
    return fs.readFileSync(path.join(project_dir, name));
}

function createApp({ store, config, limits = default_limits, log = console.error }) {
    [["main.html", account_meta], ["login.html", registration_mark]].forEach(([name, text]) => {
        if (!String(readPublicFile(name)).includes(text)) {
            throw new Error(`O ${name} precisa ter a linha ${text}`);
        }
    });
    const login_limiter = new RateLimiter(limits.login);
    const login_address_limiter = new RateLimiter(limits.login_address);
    const register_limiter = new RateLimiter(limits.register);
    const password_limiter = new RateLimiter(limits.password);
    // Conferida quando o e-mail não existe, para a resposta demorar o mesmo e
    // não revelar quais e-mails têm conta.
    const unknown_account_hash = hashPassword("nenhuma conta usa esta senha");
    let has_proxy_warning = false;
    const refused_origins = new Set();

    // De onde veio o pedido. Com endereço público há um proxy na frente (é ele
    // que faz o HTTPS), que informa o endereço real no fim da lista.
    function clientNetwork(req) {
        const address = req.socket.remoteAddress || "";
        if (!config.publicOrigin || !/^(::1|(::ffff:)?127\.)/.test(address)) {
            return networkOf(address);
        }
        const forwarded = String(req.headers["x-forwarded-for"] || "").split(",").at(-1).trim();
        if (net.isIP(forwarded)) {
            return networkOf(forwarded);
        }
        if (req.headers.origin === config.publicOrigin && !has_proxy_warning) {
            has_proxy_warning = true;
            log("Atenção: o proxy não informa de onde vem cada pedido (X-Forwarded-For), e as senhas erradas de uma pessoa podem bloquear as outras. O README mostra como configurar.");
        }
        return address;
    }

    function limitAttempts(limiter, key) {
        const minutes = limiter.hit(key);
        if (minutes > 0) {
            throw new HttpError(429, `Muitas tentativas. Tente de novo em ${minutes} min.`);
        }
    }

    // Quem muda alguma coisa tem de vir de uma página deste app: o navegador
    // informa a origem, e outros sites não conseguem falsificar.
    function checkOrigin(req) {
        const { origin } = req.headers;
        if (origin && (origin === `http://${req.headers.host}` || origin === config.publicOrigin)) {
            return;
        }
        // Uma vez por endereço, e só os primeiros: senão, qualquer um encheria o
        // terminal de quem cuida do servidor.
        const shown_origin = String(origin || "origem não informada").slice(0, 100);
        if (!refused_origins.has(shown_origin) && refused_origins.size < 20) {
            refused_origins.add(shown_origin);
            log(`Pedido recusado: veio de ${shown_origin}. Se este é o endereço do app, configure TASKS_PUBLIC_URL.`);
        }
        throw new HttpError(403, "Pedido recusado: ele não veio de uma página deste app.");
    }

    function findSession(req) {
        const token = readCookie(req, cookie_name);
        return token ? store.findSession(token) : null;
    }

    function requireSession(req) {
        const session = findSession(req);
        if (!session) {
            throw new HttpError(401, "Entre na sua conta para continuar.");
        }
        // Uma aba aberta antes de trocar de conta não pode mexer na conta nova.
        const page_account = req.headers["x-tasks-account"];
        if (page_account && page_account !== session.account.public_id) {
            throw new HttpError(403, "Outra conta entrou neste navegador.", { reason: "other-account" });
        }
        return session;
    }

    function setSessionCookie(req, res, token, max_age_seconds) {
        res.setHeader("Set-Cookie", [
            `${cookie_name}=${token}`,
            "Path=/",
            "HttpOnly",
            "SameSite=Lax",
            max_age_seconds === null ? "" : `Max-Age=${max_age_seconds}`,
            String(req.headers.origin).startsWith("https:") ? "Secure" : ""
        ].filter(Boolean).join("; "));
    }

    function startSession(req, res, account, remember) {
        const token = store.createSession(account.id, remember);
        setSessionCookie(req, res, token, remember ? session_max_age_ms / 1000 : null);
    }

    function sendAccount(res, account, status = 200) {
        const { public_id, name, email } = account;
        sendJson(res, status, { account: { id: public_id, name: name, email: email } });
    }

    // Enquanto o corpo do pedido chega ou uma senha é conferida, a sessão pode
    // acabar (ex.: a pessoa trocou a senha em outro aparelho). Por isso ela é
    // conferida de novo depois de cada espera, logo antes de mudar a conta.
    async function readSessionJson(req, ...limits) {
        requireSession(req);
        const body = await readJson(req, ...limits);
        return { ...requireSession(req), body };
    }

    async function checkPassword(req, account, password) {
        limitAttempts(password_limiter, account.id);
        if (typeof password !== "string" || !(await verifyPassword(password, account.password_hash))) {
            throw new HttpError(403, "Senha atual incorreta.");
        }
        requireSession(req);
        password_limiter.reset(account.id);
    }

    // ------------------------------------------------------------- Endereços
    async function register(req, res) {
        const body = await readJson(req, small_body_bytes);
        if (!config.registrationOpen) {
            throw new HttpError(403, "O cadastro está fechado neste servidor. Peça uma conta para quem cuida dele.");
        }
        const name = readName(body.name);
        const email = readEmail(body.email);
        const password = readNewPassword(body.password);
        limitAttempts(register_limiter, clientNetwork(req));
        const account = store.createAccount({ name, email, password_hash: await hashPassword(password) });
        if (!account) {
            throw new HttpError(409, "Já existe uma conta com este e-mail.");
        }
        startSession(req, res, account, Boolean(body.remember));
        sendAccount(res, account, 201);
    }

    async function login(req, res) {
        const body = await readJson(req, small_body_bytes);
        const email = readEmail(body.email);
        const network = clientNetwork(req);
        limitAttempts(login_address_limiter, network);
        limitAttempts(login_limiter, `${network} ${email}`);
        const password = typeof body.password === "string" ? body.password.slice(0, 200) : "";
        const { password_hash } = store.findAccountByEmail(email) || {};
        const is_correct = await verifyPassword(password, password_hash || await unknown_account_hash);
        // Relida depois da espera: a senha pode ter acabado de mudar.
        const account = store.findAccountByEmail(email);
        if (!is_correct || !account || account.password_hash !== password_hash) {
            throw new HttpError(403, "E-mail ou senha incorretos.");
        }
        login_limiter.reset(`${network} ${email}`);
        startSession(req, res, account, Boolean(body.remember));
        sendAccount(res, account);
    }

    async function logout(req, res) {
        store.endSession(requireSession(req).token_hash);
        setSessionCookie(req, res, "", 0);
        sendJson(res, 200, {});
    }

    async function showAccount(req, res) {
        sendAccount(res, requireSession(req).account);
    }

    async function changeName(req, res) {
        const { account, body } = await readSessionJson(req, small_body_bytes);
        const name = readName(body.name);
        store.updateName(account.id, name);
        sendAccount(res, { ...account, name });
    }

    async function changeEmail(req, res) {
        const { account, body } = await readSessionJson(req, small_body_bytes);
        const email = readEmail(body.email);
        await checkPassword(req, account, body.password);
        if (!store.updateEmail(account.id, email)) {
            throw new HttpError(409, "Já existe uma conta com este e-mail.");
        }
        sendAccount(res, { ...account, email });
    }

    async function changePassword(req, res) {
        const { account, remember, body } = await readSessionJson(req, small_body_bytes);
        const new_password = readNewPassword(body.newPassword);
        await checkPassword(req, account, body.password);
        const password_hash = await hashPassword(new_password);
        requireSession(req);
        store.updatePassword(account.id, password_hash);
        startSession(req, res, account, remember);
        sendJson(res, 200, {});
    }

    async function endOtherSessions(req, res) {
        const { account, token_hash } = requireSession(req);
        store.endOtherSessions(account.id, token_hash);
        sendJson(res, 200, {});
    }

    async function deleteAccount(req, res) {
        const { account, body } = await readSessionJson(req, small_body_bytes);
        await checkPassword(req, account, body.password);
        store.deleteAccount(account.id);
        setSessionCookie(req, res, "", 0);
        sendJson(res, 200, {});
    }

    // Documento atual. `known` diz se a versão que o navegador tem (rev) faz
    // parte da história deste documento; se não faz (ex.: o banco voltou a uma
    // cópia antiga), o navegador junta os dados sem excluir nada.
    function currentDoc(account, client_rev) {
        return { ...store.readDoc(account.id), known: store.hasRevision(account.id, client_rev) };
    }

    async function readData(req, res, url) {
        const { account } = requireSession(req);
        const client_rev = url.searchParams.get("rev") || "";
        const current = currentDoc(account, client_rev);
        sendJson(res, 200, current.rev === client_rev ? { unchanged: true } : current);
    }

    async function saveData(req, res) {
        const { account, body: { rev, baseRev, doc } } = await readSessionJson(
            req,
            doc_body_bytes,
            "Os dados desta conta passaram de 1 MB. Exclua tarefas antigas ou encurte os lembretes."
        );
        if (!tasksDoc.isValidId(rev) || !tasksDoc.isValidId(baseRev) || !tasksDoc.isValidDoc(doc)) {
            throw new HttpError(400, "Os dados enviados têm um formato inválido. Recarregue a página.");
        }
        if (store.saveDoc(account.id, { rev, base_rev: baseRev, doc: JSON.stringify(doc) })) {
            sendJson(res, 200, {});
        } else {
            sendJson(res, 409, currentDoc(account, baseRev));
        }
    }

    const api = {
        "POST /api/register": register,
        "POST /api/login": login,
        "POST /api/logout": logout,
        "GET /api/account": showAccount,
        "POST /api/account/name": changeName,
        "POST /api/account/email": changeEmail,
        "POST /api/account/password": changePassword,
        "POST /api/account/end-other-sessions": endOtherSessions,
        "POST /api/account/delete": deleteAccount,
        "GET /api/data": readData,
        "PUT /api/data": saveData
    };

    // ---------------------------------------------------------------- Páginas
    function sendPage(res, text) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        res.end(text);
    }

    function redirect(res, location) {
        res.writeHead(303, { Location: location, "Cache-Control": "no-store" });
        res.end();
    }

    // A página do app só abre com uma sessão, e leva o id da conta.
    function sendMainPage(req, res) {
        const session = findSession(req);
        if (!session) {
            redirect(res, "login.html");
            return;
        }
        const meta = account_meta.replace('content=""', `content="${session.account.public_id}"`);
        sendPage(res, String(readPublicFile("main.html")).replace(account_meta, meta));
    }

    function sendLoginPage(req, res) {
        if (findSession(req)) {
            redirect(res, "main.html");
        } else {
            const mark = config.registrationOpen ? registration_mark : registration_mark.replace("open", "closed");
            sendPage(res, String(readPublicFile("login.html")).replace(registration_mark, mark));
        }
    }

    function sendFile(req, res, pathname) {
        const name = pathname.slice(1);
        if (pathname === "/" || pathname === "/main.html") {
            sendMainPage(req, res);
        } else if (pathname === "/login.html") {
            sendLoginPage(req, res);
        } else if (public_files.includes(name)) {
            // no-cache: o navegador confere a cada abertura, e uma atualização
            // do app vale na hora.
            res.writeHead(200, {
                "Content-Type": `${content_types[path.extname(name)]}; charset=utf-8`,
                "Cache-Control": "no-cache"
            });
            res.end(readPublicFile(name));
        } else {
            throw new HttpError(404, "Página não encontrada.");
        }
    }

    async function handleRequest(req, res) {
        const url = URL.parse(`http://localhost${req.url}`);
        if (!url) {
            throw new HttpError(400, "Endereço inválido.");
        }
        const handler = api[`${req.method} ${url.pathname}`];
        if (handler) {
            if (req.method !== "GET") {
                checkOrigin(req);
            }
            await handler(req, res, url);
        } else if (["GET", "HEAD"].includes(req.method) && !url.pathname.startsWith("/api/")) {
            sendFile(req, res, url.pathname);
        } else {
            throw new HttpError(404, "Endereço não encontrado.");
        }
    }

    return http.createServer(async (req, res) => {
        Object.entries(security_headers).forEach(([name, value]) => res.setHeader(name, value));
        try {
            await handleRequest(req, res);
        } catch (error) {
            // Quem pediu desistiu no meio: não é falha do servidor.
            const was_aborted = req.destroyed && !req.complete;
            if (!(error instanceof HttpError) && !was_aborted) {
                log(error);
            }
            if (res.headersSent) {
                res.destroy();
            } else if (error instanceof HttpError) {
                sendJson(res, error.status, { error: error.message, ...error.data });
            } else {
                sendJson(res, 500, { error: "O servidor teve um problema. Tente de novo." });
            }
        }
    });
}

module.exports = { createApp };
