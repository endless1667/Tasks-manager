"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const tasksDoc = require("../tasks-doc.js");
const { readEmail } = require("../server/account-fields.js");
const { loadConfig } = require("../server/config.js");
const { RateLimiter } = require("../server/rate-limit.js");
const { startServer } = require("./helper.js");

const day_ms = 24 * 60 * 60 * 1000;
const megabyte = 1024 * 1024;

test("páginas: sem sessão vai para a entrada; com sessão a página leva o id da conta", async (t) => {
    const { createBrowser } = await startServer(t);
    const browser = createBrowser();
    for (const path of ["/", "/main.html"]) {
        const page = await browser.request("GET", path);
        assert.deepEqual([page.status, page.headers.get("location")], [303, "login.html"]);
    }
    assert.match((await browser.request("GET", "/login.html")).text, /login-card/);

    const { data } = await browser.register("ana@exemplo.com");
    for (const path of ["/", "/main.html"]) {
        const page = await browser.request("GET", path);
        assert.equal(page.status, 200);
        assert.ok(page.text.includes(`<meta name="tasks-account" content="${data.account.id}">`));
        assert.equal(page.headers.get("cache-control"), "no-store");
    }
    const login_page = await browser.request("GET", "/login.html");
    assert.deepEqual([login_page.status, login_page.headers.get("location")], [303, "main.html"]);
});

test("arquivos: só saem os da página, com os cabeçalhos de segurança", async (t) => {
    const { createBrowser } = await startServer(t);
    const browser = createBrowser();
    const page_text = fs.readFileSync(path.join(__dirname, "../main.html"), "utf8")
        + (await browser.request("GET", "/login.html")).text;
    const files = [...page_text.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)].map((match) => match[1]);
    assert.ok(files.length > 10);
    for (const file of files) {
        const { status, headers } = await browser.request("GET", `/${file}`);
        assert.equal(status, 200, file);
        assert.match(headers.get("content-type"), file.endsWith(".js") ? /^text\/javascript/ : /^text\/css/);
        assert.match(headers.get("content-security-policy"), /default-src 'none'.*script-src 'self'.*frame-ancestors 'none'/);
        assert.equal(headers.get("x-content-type-options"), "nosniff");
        assert.equal(headers.get("x-frame-options"), "DENY");
        assert.equal(headers.get("cache-control"), "no-cache", "uma atualização do app vale na hora");
    }
    for (const path of [
        "/package.json", "/README.md", "/server/app.js", "/server/store.js", "/test/helper.js", "/.git/config",
        "/..%2fpackage.json", "/%2e%2e/package.json", "/style.css/", "/STYLE.CSS", "//style.css", "/api/nada", "/%"
    ]) {
        const { status, headers } = await browser.request("GET", path);
        assert.equal(status, 404, path);
        assert.ok(headers.get("content-security-policy"));
    }
    assert.equal((await browser.request("HEAD", "/style.css")).status, 200);
    assert.equal((await browser.request("DELETE", "/style.css")).status, 404);
    assert.equal((await browser.request("GET", "/api/login")).status, 404);
});

test("cadastro: confere os campos e não repete e-mail", async (t) => {
    const { createBrowser } = await startServer(t);
    const browser = createBrowser();
    for (const fields of [
        { name: "  " }, { name: "x".repeat(61) }, { name: 5 },
        { email: "sem-arroba" }, { email: "a b@exemplo.com" }, { email: "joão@exemplo.com" }, { email: null }, { email: `${"x".repeat(250)}@exemplo.com` },
        { email: "<ana@exemplo.com>" }, { email: "mailto:ana@exemplo.com" }, { email: "ana@exemplo..com" }, { email: "ana@exemplo.com," },
        { email: "ana@ação.com/x" }, { email: "a@b@ação.com" },
        { password: "1234567" }, { password: "x".repeat(201) }, { password: 12345678 }
    ]) {
        const { status, data } = await browser.register("ana@exemplo.com", fields);
        assert.equal(status, 400, JSON.stringify(fields));
        assert.ok(data.error);
    }
    assert.equal((await browser.register("a\u001b[2J@exemplo.com")).status, 400);
    const { status, data } = await browser.register(" Ana@Exemplo.com ", { name: " Ana\u001bÇedilha\n" });
    assert.equal(status, 201);
    assert.deepEqual({ ...data.account, id: "" }, { id: "", name: "Ana Çedilha", email: "ana@exemplo.com" });
    assert.ok(tasksDoc.isValidId(data.account.id));
    assert.equal((await createBrowser().register("ANA@exemplo.com")).status, 409);
});

test("e-mail com acento no domínio: entra pelo Chrome e pelo Firefox", async (t) => {
    const { createBrowser } = await startServer(t);
    const chrome_email = "bia@xn--ao-siap.com.br";
    const firefox_email = "bia@Ação.com.br";
    assert.equal((await createBrowser().register(chrome_email)).status, 201);
    assert.equal((await createBrowser().login(firefox_email)).status, 200);
    assert.equal((await createBrowser().register(firefox_email)).status, 409);
});

test("e-mail enorme é recusado na hora, sem prender o servidor", () => {
    const started_at = performance.now();
    assert.throws(() => readEmail("@".repeat(40000)), /e-mail válido/);
    assert.ok(performance.now() - started_at < 1000);
});

test("cadastro: aberto só neste computador, a não ser que se diga o contrário", async (t) => {
    const local = loadConfig({});
    assert.deepEqual(local, {
        host: "127.0.0.1", port: 8420, publicOrigin: null,
        registrationOpen: true, databaseFile: path.join(os.homedir(), ".tasks-manager", "tasks.db")
    });
    assert.equal(loadConfig({ TASKS_REGISTRATION: "closed" }).registrationOpen, false);
    assert.equal(loadConfig({ TASKS_HOST: "0.0.0.0" }).registrationOpen, false);
    assert.equal(loadConfig({ TASKS_PUBLIC_URL: "https://tarefas.exemplo.com/" }).registrationOpen, false);
    assert.equal(loadConfig({ TASKS_HOST: "0.0.0.0", TASKS_REGISTRATION: "open" }).registrationOpen, true);
    for (const env of [
        { TASKS_PORT: "abc" }, { TASKS_PORT: "70000" }, { TASKS_REGISTRATION: "sim" },
        { TASKS_PUBLIC_URL: "tarefas" }, { TASKS_PUBLIC_URL: "tarefas.exemplo.com:8443" }
    ]) {
        assert.throws(() => loadConfig(env), /TASKS_/);
    }
    // No cmd do Windows, "set TASKS_HOST=0.0.0.0 && node ..." deixa um espaço no fim.
    const spaced = loadConfig({
        TASKS_HOST: "0.0.0.0 ", TASKS_PORT: "80 ", TASKS_REGISTRATION: "open ",
        TASKS_PUBLIC_URL: "https://tarefas.exemplo.com ", TASKS_DATA_DIR: `${__dirname} `
    });
    assert.deepEqual(spaced, {
        host: "0.0.0.0", port: 80, publicOrigin: "https://tarefas.exemplo.com",
        registrationOpen: true, databaseFile: path.join(__dirname, "tasks.db")
    });
    assert.equal(loadConfig({ TASKS_HOST: " ", TASKS_PORT: " " }).port, 8420);

    const { createBrowser } = await startServer(t, { env: { TASKS_REGISTRATION: "closed" } });
    const { status, data } = await createBrowser().register("ana@exemplo.com");
    assert.equal(status, 403);
    assert.match(data.error, /cadastro está fechado/);
    // A página de entrada já mostra se dá para criar conta (ver ui.css).
    assert.match((await createBrowser().request("GET", "/login.html")).text, /<body data-registration="closed">/);
    const { createBrowser: createLocalBrowser } = await startServer(t);
    assert.match((await createLocalBrowser().request("GET", "/login.html")).text, /<body data-registration="open">/);
});

test("entrar: a resposta não revela se o e-mail existe", async (t) => {
    const { createBrowser } = await startServer(t);
    await createBrowser().register("ana@exemplo.com");
    const browser = createBrowser();
    const wrong_password = await browser.login("ana@exemplo.com", "senha-errada");
    const unknown_email = await browser.login("outra@exemplo.com");
    assert.equal(wrong_password.status, 403);
    assert.deepEqual(unknown_email.data, wrong_password.data);
    // Nem pelo tempo: sem conta, uma senha é conferida do mesmo jeito. O menor
    // de três tempos descarta uma demora por acaso.
    const measure = async (email) => {
        const times = [];
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const started = performance.now();
            await browser.login(email, "senha-errada");
            times.push(performance.now() - started);
        }
        return Math.min(...times);
    };
    const known_ms = await measure("ana@exemplo.com");
    const unknown_ms = await measure("outra@exemplo.com");
    assert.ok(unknown_ms > known_ms / 3, `com conta: ${known_ms} ms; sem conta: ${unknown_ms} ms`);
    assert.equal(browser.cookie, "");
    assert.equal((await browser.login("ANA@exemplo.com")).status, 200);
    assert.equal((await browser.request("GET", "/api/account")).data.account.email, "ana@exemplo.com");
});

test("a mesma senha acentuada, digitada de dois jeitos, entra", async (t) => {
    const { createBrowser } = await startServer(t);
    await createBrowser().register("ana@exemplo.com", { password: "coração-1".normalize("NFC") });
    assert.equal((await createBrowser().login("ana@exemplo.com", "coração-1".normalize("NFD"))).status, 200);
});

test("a senha mais comprida que o cadastro aceita entra inteira", async (t) => {
    const { createBrowser } = await startServer(t);
    const password = "x".repeat(200);
    assert.equal((await createBrowser().register("ana@exemplo.com", { password })).status, 201);
    assert.equal((await createBrowser().login("ana@exemplo.com", password)).status, 200);
    assert.equal((await createBrowser().login("ana@exemplo.com", password.slice(1))).status, 403);
});

test("cookie: protegido, e só dura além do navegador se a pessoa pedir", async (t) => {
    const { createBrowser } = await startServer(t, {
        env: { TASKS_PUBLIC_URL: "https://tarefas.exemplo.com", TASKS_REGISTRATION: "open" }
    });
    const browser = createBrowser();
    const { setCookie: temporary } = await browser.register("ana@exemplo.com");
    assert.match(temporary, /^tasks_session=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax$/);
    const { setCookie: remembered } = await browser.request(
        "POST", "/api/login",
        { email: "ana@exemplo.com", password: "senha-correta", remember: "on" },
        { origin: "https://tarefas.exemplo.com" }
    );
    assert.match(remembered, /; Max-Age=15552000; Secure$/);
    assert.match((await createBrowser().register("bia@exemplo.com", { remember: "on" })).setCookie, /; Max-Age=15552000$/);

    // Trocar a senha abre outra sessão, que dura o mesmo que a anterior.
    const changePassword = async (password, newPassword) =>
        (await browser.request("POST", "/api/account/password", { password, newPassword })).setCookie;
    assert.match(await changePassword("senha-correta", "outra-senha"), /; Max-Age=15552000$/);
    await browser.login("ana@exemplo.com", "outra-senha");
    assert.match(await changePassword("outra-senha", "senha-correta"), /; SameSite=Lax$/);

    // Outro programa neste computador pode ter o próprio cookie.
    const cookie = `outro=1; ${browser.cookie}`;
    assert.equal((await browser.request("GET", "/api/account", undefined, { cookie })).status, 200);
    assert.match((await browser.request("POST", "/api/logout", {})).setCookie, /^tasks_session=; .*; Max-Age=0$/);
});

test("pedidos de outros sites são recusados", async (t) => {
    const { createBrowser, logs } = await startServer(t);
    const browser = createBrowser();
    await browser.register("ana@exemplo.com");
    for (const origin of [null, "null", "https://outro.exemplo.com", "http://127.0.0.1"]) {
        for (const [method, path] of [["POST", "/api/login"], ["POST", "/api/logout"], ["PUT", "/api/data"]]) {
            assert.equal((await browser.request(method, path, {}, { origin })).status, 403, `${origin} ${path}`);
        }
    }
    assert.match(logs[0], /TASKS_PUBLIC_URL/);
    assert.equal(logs.length, 4, "um aviso por endereço");
    for (let index = 0; index < 30; index += 1) {
        await browser.request("POST", "/api/logout", {}, { origin: `http://${index}.${"x".repeat(5000)}` });
    }
    assert.ok(logs.length <= 20 && logs.join("").length < 6000, "ninguém de fora enche o terminal");
    assert.equal((await browser.request("GET", "/api/account")).status, 200, "a sessão continua");
    assert.equal((await browser.request("GET", "/api/account", undefined, { origin: "https://outro.exemplo.com" }))
        .headers.get("access-control-allow-origin"), null);
});

test("limite de tentativas: senha errada demais bloqueia só aquele e-mail naquele endereço", async (t) => {
    const { createBrowser } = await startServer(t, {
        env: { TASKS_PUBLIC_URL: "https://tarefas.exemplo.com", TASKS_REGISTRATION: "open" },
        limits: {
            login: { max: 3, minutes: 15 },
            login_address: { max: 8, minutes: 15 },
            register: { max: 2, minutes: 60 },
            password: { max: 2, minutes: 15 }
        }
    });
    const ana = createBrowser();
    await ana.register("ana@exemplo.com");
    await createBrowser().register("bia@exemplo.com");
    assert.equal((await createBrowser().register("caio@exemplo.com")).status, 429);

    const from = (address) => ({ "x-forwarded-for": `10.9.9.9, ${address}` });
    const browser = createBrowser();
    for (let attempt = 0; attempt < 3; attempt += 1) {
        assert.equal((await browser.login("ana@exemplo.com", "errada", from("10.0.0.1"))).status, 403);
    }
    const blocked = await browser.login("ana@exemplo.com", "senha-correta", from("10.0.0.1"));
    assert.equal(blocked.status, 429);
    assert.match(blocked.data.error, /15 min/);
    assert.equal((await browser.login("ana@exemplo.com", "senha-correta", from("10.0.0.2"))).status, 200);
    assert.equal((await browser.login("bia@exemplo.com", "senha-correta", from("10.0.0.1"))).status, 200);
    for (let attempt = 0; attempt < 3; attempt += 1) {
        await browser.login(`x${attempt}@exemplo.com`, "errada", from("10.0.0.1"));
    }
    assert.equal((await browser.login("bia@exemplo.com", "senha-correta", from("10.0.0.1"))).status, 429);

    const wrong = { email: "nova@exemplo.com", password: "errada" };
    assert.equal((await ana.request("POST", "/api/account/email", wrong)).status, 403);
    assert.equal((await ana.request("POST", "/api/account/email", wrong)).status, 403);
    assert.equal((await ana.request("POST", "/api/account/email", { ...wrong, password: "senha-correta" })).status, 429);
});

test("limite de tentativas: a senha certa zera a contagem, e o prazo recomeça depois de vencer", async (t) => {
    const { createBrowser } = await startServer(t);
    const browser = createBrowser();
    await browser.register("ana@exemplo.com");
    const tryPasswords = async (tryPassword) => {
        const wrong = await Promise.all(Array.from({ length: 9 }, () => tryPassword("errada")));
        return [...wrong, await tryPassword("senha-correta"), await tryPassword("errada")].map(({ status }) => status);
    };
    const expected = [...Array(9).fill(403), 200, 403];
    assert.deepEqual(await tryPasswords((password) => createBrowser().login("ana@exemplo.com", password)), expected);
    assert.deepEqual(await tryPasswords((password) =>
        browser.request("POST", "/api/account/email", { email: "ana@exemplo.com", password })), expected);

    await Promise.all(Array.from({ length: 9 }, () => createBrowser().login("ana@exemplo.com", "errada")));
    const { status, data } = await createBrowser().login("ana@exemplo.com");
    assert.equal(status, 429, "dez erradas seguidas");
    assert.match(data.error, /15 min/);

    const limiter = new RateLimiter({ max: 2, minutes: 15 });
    const minute_ms = 60 * 1000;
    assert.deepEqual([0, 1, 2, 14.5, 15, 16, 17].map((minutes) => limiter.hit("ana", minutes * minute_ms)), [0, 0, 13, 1, 0, 0, 13]);
});

test("limite de tentativas: em IPv6 conta a rede, não cada endereço dela", async (t) => {
    const { createBrowser } = await startServer(t, {
        env: { TASKS_PUBLIC_URL: "https://tarefas.exemplo.com" },
        limits: {
            login: { max: 3, minutes: 15 }, login_address: { max: 9, minutes: 15 },
            register: { max: 9, minutes: 60 }, password: { max: 9, minutes: 15 }
        }
    });
    const tryFrom = async (address) =>
        (await createBrowser().login("ana@exemplo.com", "x", { "x-forwarded-for": address })).status;
    assert.equal(await tryFrom("2001:db8:0:2::1"), 403);
    assert.equal(await tryFrom("2001:db8:0:2:aaaa:bbbb:cccc:dddd"), 403);
    assert.equal(await tryFrom("2001:db8::2:0:0:0:5"), 403, "a mesma rede, escrita de outro jeito");
    assert.equal(await tryFrom("2001:db8:0:2::9"), 429);
    assert.equal(await tryFrom("2001:db8:0:3::9"), 403, "outra rede");
});

test("proxy que não informa de onde vem o pedido: avisa uma vez no terminal", async (t) => {
    const public_url = "https://tarefas.exemplo.com";
    const { createBrowser, logs } = await startServer(t, { env: { TASKS_PUBLIC_URL: public_url } });
    const tryFrom = (headers) => createBrowser().login("ana@exemplo.com", "x", headers);
    await tryFrom({});
    await tryFrom({ origin: public_url, "x-forwarded-for": "10.0.0.1" });
    assert.deepEqual(logs, [], "direto neste computador ou com o proxy certo, não há o que avisar");
    await tryFrom({ origin: public_url, "x-forwarded-for": "isto não é um endereço" });
    assert.equal(logs.length, 1);
    assert.match(logs[0], /X-Forwarded-For/);
    await tryFrom({ origin: public_url });
    assert.equal(logs.length, 1);
});

test("sem endereço público, o endereço informado por quem pede não vale", async (t) => {
    const { createBrowser } = await startServer(t, {
        limits: {
            login: { max: 1, minutes: 15 }, login_address: { max: 9, minutes: 15 },
            register: { max: 9, minutes: 60 }, password: { max: 9, minutes: 15 }
        }
    });
    const browser = createBrowser();
    assert.equal((await browser.login("ana@exemplo.com", "x", { "x-forwarded-for": "10.0.0.1" })).status, 403);
    assert.equal((await browser.login("ana@exemplo.com", "x", { "x-forwarded-for": "10.0.0.2" })).status, 429);
});

test("sessão: vence sem uso, acaba ao sair e não serve a uma aba de outra conta", async (t) => {
    const { createBrowser, store } = await startServer(t);
    const browser = createBrowser();
    const { data: { account } } = await browser.register("ana@exemplo.com");
    const token = browser.cookie.split("=")[1];
    assert.ok(store.findSession(token, Date.now() + day_ms / 2 - 60000));
    assert.equal((await browser.request("GET", "/api/account", undefined, { "x-tasks-account": account.id })).status, 200);
    const other = await browser.request("GET", "/api/data", undefined, { "x-tasks-account": "outra-conta" });
    assert.deepEqual([other.status, other.data.reason], [403, "other-account"]);

    const cookie = browser.cookie;
    assert.equal((await browser.request("POST", "/api/logout", {})).status, 200);
    assert.equal((await browser.request("GET", "/api/account", undefined, { cookie })).status, 401);

    await browser.login("ana@exemplo.com");
    const temporary = browser.cookie.split("=")[1];
    const { id } = store.findAccountByEmail("ana@exemplo.com");
    const remembered = store.createSession(id, true);
    assert.equal(store.findSession(temporary, Date.now() + day_ms), null);
    let now = Date.now();
    for (let step = 0; step < 6; step += 1) {
        now += 29 * day_ms;
        assert.ok(store.findSession(remembered, now), `dia ${29 * (step + 1)}`);
    }
    assert.equal(store.findSession(remembered, now + 10 * day_ms), null, "no máximo 180 dias");
    const idle = store.createSession(id, true);
    assert.equal(store.findSession(idle, Date.now() + 31 * day_ms), null);
    assert.equal((await browser.request("GET", "/api/account", undefined, { cookie: "tasks_session=inventado" })).status, 401);
});

test("um pedido aberto antes de a sessão acabar não muda mais nada", async (t) => {
    const { createBrowser, store } = await startServer(t);
    const ana = createBrowser();
    await ana.register("ana@exemplo.com");
    const { rev } = (await ana.request("GET", "/api/data")).data;
    const doc = tasksDoc.createDoc({ notes: "de quem não devia" });
    const startRequests = (browser) => Promise.all([
        browser.startRequest("PUT", "/api/data", { rev: "versao-1", baseRev: rev, doc }),
        browser.startRequest("POST", "/api/account/name", { name: "Outro nome" }),
        browser.startRequest("POST", "/api/account/email", { email: "outro@exemplo.com", password: "senha-correta" }),
        browser.startRequest("POST", "/api/account/password", { password: "senha-correta", newPassword: "senha-tomada" }),
        browser.startRequest("POST", "/api/account/delete", { password: "senha-correta" })
    ]);
    const finishRequests = async (requests) => {
        for (const request of requests) {
            assert.equal(await request.finish(), 401);
        }
    };

    // Alguém que descobriu a senha deixa pedidos abertos; a Ana o desconecta.
    const intruder = createBrowser();
    await intruder.login("ana@exemplo.com");
    let requests = await startRequests(intruder);
    await ana.request("POST", "/api/account/end-other-sessions", {});
    await finishRequests(requests);

    await intruder.login("ana@exemplo.com");
    requests = await startRequests(intruder);
    const change = { password: "senha-correta", newPassword: "senha-nova" };
    assert.equal((await ana.request("POST", "/api/account/password", change)).status, 200);
    await finishRequests(requests);
    assert.equal((await ana.request("GET", "/api/account")).data.account.name, "Pessoa");
    assert.equal((await ana.request("GET", "/api/data")).data.rev, rev);
    assert.equal((await createBrowser().login("ana@exemplo.com", "senha-nova")).status, 200);

    // Conta excluída: o id dela não passa para a próxima a ser criada.
    const { id } = store.findAccountByEmail("ana@exemplo.com");
    requests = await startRequests(ana);
    assert.equal((await ana.request("POST", "/api/account/delete", { password: "senha-nova" })).status, 200);
    const bia = createBrowser();
    await bia.register("bia@exemplo.com");
    await finishRequests(requests);
    assert.ok(store.findAccountByEmail("bia@exemplo.com").id > id);
    assert.equal((await bia.request("GET", "/api/data")).data.doc.notes, "");
    assert.equal((await createBrowser().login("bia@exemplo.com")).status, 200);
});

test("a senha muda enquanto a antiga é conferida: a antiga não vale mais", async (t) => {
    const { createBrowser, store } = await startServer(t);
    const browser = createBrowser();
    await browser.register("ana@exemplo.com");
    const { id, password_hash } = store.findAccountByEmail("ana@exemplo.com");
    // Troca a senha logo depois da chamada `count` a store[method], quando o
    // servidor está esperando o cálculo de uma senha.
    const changePasswordDuring = (method, count) => {
        const original = store[method];
        let calls = 0;
        store[method] = (...args) => {
            calls += 1;
            if (calls === count) {
                store[method] = original;
                setImmediate(() => store.updatePassword(id, "outra"));
            }
            return original(...args);
        };
    };

    changePasswordDuring("findAccountByEmail", 1);
    const login = await createBrowser().login("ana@exemplo.com");
    assert.deepEqual([login.status, login.setCookie], [403, ""]);

    const new_password = { password: "senha-correta", newPassword: "senha-tomada" };
    for (const [path, body, count] of [
        ["/api/account/password", new_password, 2],
        ["/api/account/password", new_password, 3],
        ["/api/account/email", { email: "outro@exemplo.com", password: "senha-correta" }, 2],
        ["/api/account/delete", { password: "senha-correta" }, 2]
    ]) {
        store.updatePassword(id, password_hash);
        await browser.login("ana@exemplo.com");
        changePasswordDuring("findSession", count);
        assert.equal((await browser.request("POST", path, body)).status, 401, path);
        assert.equal(store.findAccountByEmail("ana@exemplo.com").password_hash, "outra", path);
    }
});

test("conta: nome, e-mail, senha e outros aparelhos", async (t) => {
    const { createBrowser } = await startServer(t);
    const here = createBrowser();
    const there = createBrowser();
    await createBrowser().register("bia@exemplo.com");
    await here.register("ana@exemplo.com");
    await there.login("ana@exemplo.com");

    assert.equal((await here.request("POST", "/api/account/name", { name: "Ana Maria" })).data.account.name, "Ana Maria");
    assert.equal((await here.request("POST", "/api/account/name", { name: "" })).status, 400);

    const changeEmail = (email, password) => here.request("POST", "/api/account/email", { email, password });
    assert.equal((await changeEmail("nova@exemplo.com", "errada")).status, 403);
    assert.equal((await changeEmail("nova@exemplo.com")).status, 403);
    assert.equal((await changeEmail("BIA@exemplo.com", "senha-correta")).status, 409);
    assert.equal((await changeEmail("Nova@exemplo.com", "senha-correta")).data.account.email, "nova@exemplo.com");
    assert.equal((await changeEmail("nova@exemplo.com", "senha-correta")).status, 200, "o mesmo e-mail não é conflito");

    const changePassword = (password, newPassword) =>
        here.request("POST", "/api/account/password", { password, newPassword });
    assert.equal((await changePassword("errada", "outra-senha")).status, 403);
    assert.equal((await changePassword("senha-correta", "curta")).status, 400);
    assert.equal((await there.request("GET", "/api/account")).status, 200);
    assert.equal((await changePassword("senha-correta", "outra-senha")).status, 200);
    assert.equal((await here.request("GET", "/api/account")).status, 200);
    assert.equal((await there.request("GET", "/api/account")).status, 401);
    assert.equal((await there.login("nova@exemplo.com", "senha-correta")).status, 403);
    assert.equal((await there.login("nova@exemplo.com", "outra-senha")).status, 200);

    assert.equal((await here.request("POST", "/api/account/end-other-sessions", {})).status, 200);
    assert.equal((await here.request("GET", "/api/account")).status, 200);
    assert.equal((await there.request("GET", "/api/account")).status, 401);
});

test("excluir a conta apaga tudo dela, e só dela", async (t) => {
    const { createBrowser, store } = await startServer(t);
    const ana = createBrowser();
    const bia = createBrowser();
    await ana.register("ana@exemplo.com");
    await bia.register("bia@exemplo.com");
    const { id } = store.findAccountByEmail("ana@exemplo.com");
    const { rev } = store.readDoc(id);
    const token = ana.cookie.split("=")[1];
    assert.equal((await ana.request("POST", "/api/account/delete", { password: "errada" })).status, 403);
    assert.equal((await ana.request("POST", "/api/account/delete", { password: "senha-correta" })).status, 200);
    assert.equal(ana.cookie, "tasks_session=");
    assert.equal(store.findSession(token), null);
    assert.equal(store.hasRevision(id, rev), false);
    assert.throws(() => store.readDoc(id));
    assert.equal((await ana.login("ana@exemplo.com")).status, 403);
    assert.equal((await bia.request("GET", "/api/data")).status, 200);
    assert.equal((await ana.register("ana@exemplo.com")).status, 201);
});

test("dados: gravar, repetir o envio, conflito e versão desconhecida", async (t) => {
    const { createBrowser } = await startServer(t);
    const browser = createBrowser();
    assert.equal((await browser.request("GET", "/api/data")).status, 401);
    assert.equal((await browser.request("PUT", "/api/data", {})).status, 401);
    await browser.register("ana@exemplo.com");

    const first = (await browser.request("GET", "/api/data?rev=")).data;
    assert.deepEqual([first.doc, first.known], [tasksDoc.createDoc({}), false]);
    assert.deepEqual((await browser.request("GET", `/api/data?rev=${first.rev}`)).data, { unchanged: true });

    const save = (rev, baseRev, notes) =>
        browser.request("PUT", "/api/data", { rev, baseRev, doc: tasksDoc.createDoc({ notes, tasks: [{ id: "tarefa-1", text: "É isto: ✔" }] }) });
    assert.equal((await save("versao-1", first.rev, "um")).status, 200);
    assert.equal((await save("versao-2", "versao-1", "dois")).status, 200);
    assert.equal((await save("versao-1", first.rev, "um")).status, 200, "repetir não dá erro");
    const current = (await browser.request("GET", "/api/data?rev=versao-1")).data;
    assert.deepEqual([current.rev, current.doc.notes, current.known], ["versao-2", "dois", true], "nem volta atrás");
    assert.equal(current.doc.tasks[0].text, "É isto: ✔");

    const conflict = await save("versao-3", "versao-1", "três");
    assert.equal(conflict.status, 409);
    assert.deepEqual([conflict.data.rev, conflict.data.doc.notes, conflict.data.known], ["versao-2", "dois", true]);
    assert.equal((await save("versao-4", "versao-que-sumiu", "quatro")).data.known, false);
    assert.equal((await browser.request("GET", "/api/data?rev=versao-que-sumiu")).data.known, false);
});

test("dados: de duas gravações ao mesmo tempo, só uma entra", async (t) => {
    const { createBrowser } = await startServer(t);
    const browser = createBrowser();
    await browser.register("ana@exemplo.com");
    const { rev } = (await browser.request("GET", "/api/data")).data;
    const results = await Promise.all(Array.from({ length: 10 }, (_, index) =>
        browser.request("PUT", "/api/data", { rev: `versao-${index}`, baseRev: rev, doc: tasksDoc.createDoc({ notes: `${index}` }) })));
    assert.deepEqual(results.map(({ status }) => status).sort(), [200, ...Array(9).fill(409)]);
    const winner = results.findIndex(({ status }) => status === 200);
    assert.equal((await browser.request("GET", "/api/data")).data.doc.notes, `${winner}`);
});

test("dados: uma conta não vê nem muda os da outra", async (t) => {
    const { createBrowser } = await startServer(t);
    const ana = createBrowser();
    const bia = createBrowser();
    await ana.register("ana@exemplo.com");
    await bia.register("bia@exemplo.com");
    const { rev } = (await ana.request("GET", "/api/data")).data;
    const doc = tasksDoc.createDoc({ notes: "da Ana" });
    assert.equal((await ana.request("PUT", "/api/data", { rev: "versao-1", baseRev: rev, doc })).status, 200);
    assert.equal((await bia.request("PUT", "/api/data", { rev: "versao-2", baseRev: "versao-1", doc })).status, 409);
    const seen = (await bia.request("GET", "/api/data?rev=versao-1")).data;
    assert.deepEqual([seen.doc.notes, seen.known], ["", false]);
});

test("dados inválidos ou grandes demais são recusados sem mudar nada", async (t) => {
    const { createBrowser, logs } = await startServer(t);
    const browser = createBrowser();
    await browser.register("ana@exemplo.com");
    const { rev } = (await browser.request("GET", "/api/data")).data;
    const doc = tasksDoc.createDoc({});
    const put = (body, headers) => browser.request("PUT", "/api/data", body, headers);
    for (const body of [
        {}, { rev: "x", baseRev: rev, doc }, { rev: "versao-1", doc }, { rev: "versao-1", baseRev: rev },
        { rev: "versao-1", baseRev: rev, doc: { ...doc, extra: 1 } }, "não é json", "[]", "null"
    ]) {
        assert.equal((await put(body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await put("{}", { "content-type": "text/plain" })).status, 415);
    const large = tasksDoc.createDoc({ notes: "x".repeat(megabyte) });
    const refused = await put({ rev: "versao-1", baseRev: rev, doc: large });
    assert.equal(refused.status, 413);
    assert.match(refused.data.error, /passaram de 1 MB/);
    const huge = tasksDoc.createDoc({ notes: "x".repeat(3 * megabyte) });
    assert.equal((await put({ rev: "versao-1", baseRev: rev, doc: huge })).status, 413);
    assert.equal((await browser.request("POST", "/api/login", { email: "x".repeat(20000) })).status, 413);
    assert.deepEqual((await browser.request("GET", `/api/data?rev=${rev}`)).data, { unchanged: true });
    assert.deepEqual(logs, [], "nenhum destes é falha do servidor");
});

test("quem desiste no meio do envio não vira erro no terminal", async (t) => {
    const { createBrowser, logs } = await startServer(t);
    const browser = createBrowser();
    await browser.register("ana@exemplo.com");
    (await browser.startRequest("PUT", "/api/data", { rev: "versao-1" })).abort();
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(logs, []);
    assert.equal((await browser.request("GET", "/api/data")).status, 200);
});

test("uma falha do servidor não vaza detalhes", async (t) => {
    const { createBrowser, store, logs } = await startServer(t);
    const browser = createBrowser();
    await browser.register("ana@exemplo.com");
    store.readDoc = () => {
        throw new Error("detalhe interno");
    };
    const { status, text } = await browser.request("GET", "/api/data");
    assert.equal(status, 500);
    assert.ok(!text.includes("detalhe"));
    assert.equal(logs[0].message, "detalhe interno");
});
