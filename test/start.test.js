"use strict";
// Inicia o servidor e os comandos de administração como na vida real, com o
// banco em uma pasta temporária.
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const tasksDoc = require("../tasks-doc.js");
const { loadConfig } = require("../server/config.js");
const { describeStart, describeStartError, cleanUp } = require("../server/server.js");
const { openStore } = require("../server/store.js");

const server_dir = path.join(__dirname, "..", "server");

// Pasta temporária e programas de um teste. No fim, encerra os programas antes
// de apagar a pasta: no Windows, um arquivo em uso não pode ser apagado.
function createSandbox(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tasks-manager-teste-"));
    const children = [];
    t.after(async () => {
        children.forEach((child) => child.kill());
        await Promise.all(children.map((child) => child.finished));
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });

    function run(name, args = [], env = {}) {
        const child = spawn(process.execPath, [path.join(server_dir, name), ...args], {
            env: {
                ...process.env,
                TASKS_HOST: "", TASKS_PUBLIC_URL: "", TASKS_REGISTRATION: "", TASKS_PORT: "0", TASKS_DATA_DIR: dir,
                // O Node 22 avisa, em inglês, que o SQLite embutido é experimental.
                NODE_NO_WARNINGS: "1",
                ...env
            }
        });
        child.output = "";
        child.stdout.on("data", (chunk) => (child.output += chunk));
        child.stderr.on("data", (chunk) => (child.output += chunk));
        child.finished = new Promise((resolve) => {
            child.on("close", (code) => resolve({ code: code, output: child.output }));
        });
        children.push(child);
        return child;
    }

    async function startServer(env) {
        const child = run("server.js", [], env);
        while (!child.output.includes("Ctrl+C")) {
            assert.equal(child.exitCode, null, child.output);
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
        child.port = Number(child.output.match(/localhost:(\d+)/)[1]);
        return child;
    }

    return { dir, run, startServer };
}

async function send(port, method, path_name, body, cookie = "") {
    const url = `http://localhost:${port}`;
    const response = await fetch(url + path_name, {
        method: method,
        headers: { origin: url, "content-type": "application/json", cookie: cookie },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    return {
        status: response.status,
        data: await response.json(),
        cookie: (response.headers.get("set-cookie") || "").split(";")[0]
    };
}

test("o servidor grava em arquivo e, se cair, volta com tudo", async (t) => {
    const { dir, startServer } = createSandbox(t);
    const env = { TASKS_DATA_DIR: path.join(dir, "pasta", "nova") };
    const first = await startServer(env);
    assert.match(first.output, /Cadastro: +aberto/);
    assert.ok(!first.output.includes("Atenção"));
    const account = { name: "Ana", email: "ana@exemplo.com", password: "senha-correta" };
    const { cookie } = await send(first.port, "POST", "/api/register", account);
    const { data: { rev } } = await send(first.port, "GET", "/api/data", undefined, cookie);
    const doc = tasksDoc.createDoc({ notes: "lembrete", tasks: [{ id: "tarefa-1", text: "Tarefa" }] });
    assert.equal((await send(first.port, "PUT", "/api/data", { rev: "versao-1", baseRev: rev, doc }, cookie)).status, 200);
    first.kill("SIGKILL");
    await first.finished;

    const second = await startServer(env);
    const { data } = await send(second.port, "GET", "/api/data", undefined, cookie);
    assert.deepEqual([data.rev, data.doc], ["versao-1", doc]);
});

test("porta em uso e configuração errada: explica e encerra", async (t) => {
    const { run, startServer } = createSandbox(t);
    const { port } = await startServer();
    const same_port = await run("server.js", [], { TASKS_PORT: String(port) }).finished;
    assert.equal(same_port.code, 1);
    assert.match(same_port.output, /já está em uso/);
    const wrong_port = await run("server.js", [], { TASKS_PORT: "abc" }).finished;
    assert.equal(wrong_port.code, 1);
    assert.match(wrong_port.output, /^TASKS_PORT deve ser/);
    const config = { host: "10.0.0.7", port: 80 };
    assert.match(describeStartError({ code: "EACCES" }, config), /porta 80 .*reservada.*TASKS_PORT/);
    assert.match(describeStartError({ code: "EADDRNOTAVAIL" }, config), /10\.0\.0\.7.*TASKS_HOST/);
});

test("banco que não abre: diz qual é e por quê", async (t) => {
    const { dir, run } = createSandbox(t);
    const file = path.join(dir, "tasks.db");
    fs.writeFileSync(file, "isto não é um banco de dados ".repeat(100));
    for (const [name, args] of [["server.js", []], ["admin.js", ["listar"]]]) {
        const { code, output } = await run(name, args).finished;
        assert.equal(code, 1);
        assert.ok(output.includes(`Não foi possível abrir o banco de dados (${file})`), output);
    }
});

test("Node antigo demais: diz de qual precisa", async (t) => {
    const { run } = createSandbox(t);
    for (const [name, args] of [["server.js", []], ["admin.js", ["criar", "ana@exemplo.com", "Ana"]]]) {
        // Sem o SQLite embutido nem URL.parse, um Node novo se comporta como um antigo.
        const { code, output } = await run(name, args, {
            NODE_OPTIONS: "--no-experimental-sqlite --import=data:text/javascript,delete%20URL.parse",
            TASKS_PUBLIC_URL: "https://tarefas.exemplo.com"
        }).finished;
        assert.equal(code, 1);
        assert.match(output, /^O servidor precisa do Node 22\.13/);
    }
});

test("ao iniciar, mostra os endereços e avisa quando a rede não tem HTTPS", () => {
    const describe = (env) => describeStart(loadConfig({ TASKS_DATA_DIR: "dados", ...env }), 8420, ["192.168.0.5"]);
    const local = describe({});
    assert.match(local, /http:\/\/localhost:8420/);
    assert.match(local, /Cadastro: +aberto/);
    assert.doesNotMatch(local, /192\.168|Atenção/);
    const network = describe({ TASKS_HOST: "0.0.0.0" });
    assert.match(network, /http:\/\/localhost:8420\n.*http:\/\/192\.168\.0\.5:8420/);
    assert.match(network, /Cadastro: +fechado/);
    assert.match(network, /Atenção: sem HTTPS/);
    const one_address = describe({ TASKS_HOST: "10.0.0.7" });
    assert.match(one_address, /http:\/\/10\.0\.0\.7:8420/);
    assert.doesNotMatch(one_address, /localhost/);
    assert.match(describe({ TASKS_HOST: "fd00::5" }), /http:\/\/\[fd00::5\]:8420/);
    const behind_proxy = describe({ TASKS_PUBLIC_URL: "https://tarefas.exemplo.com" });
    assert.match(behind_proxy, /Na internet: +https:\/\/tarefas\.exemplo\.com/);
    assert.doesNotMatch(behind_proxy, /Atenção/);
    assert.match(describe({ TASKS_PUBLIC_URL: "http://tarefas.exemplo.com" }), /Atenção: sem HTTPS/);
});

test("administração: criar, listar, nova senha e cópia, com o servidor ligado", async (t) => {
    const { dir, run, startServer } = createSandbox(t);
    const server = await startServer({ TASKS_REGISTRATION: "closed" });
    const admin = (...args) => run("admin.js", args).finished;
    const readPassword = ({ code, output }) => {
        assert.equal(code, 0, output);
        return output.match(/provisória: (\S+)/)[1];
    };
    const login = (password) => send(server.port, "POST", "/api/login", { email: "ana@exemplo.com", password });

    const password = readPassword(await admin("criar", "Ana@exemplo.com", "Ana"));
    const { status, cookie } = await login(password);
    assert.equal(status, 200);
    const repeated = await admin("criar", "ana@exemplo.com", "Ana");
    assert.equal(repeated.code, 1);
    assert.match(repeated.output, /Já existe/);
    assert.match((await admin("listar")).output, /^ana@exemplo\.com {2}Ana .*\nContas: 1\nDados: .*tasks\.db/);

    // Sem aspas no nome, como é fácil de digitar.
    readPassword(await admin("criar", "bia@exemplo.com", "Beatriz", "da", "Silva"));
    assert.match((await admin("listar")).output, /^bia@exemplo\.com {2}Beatriz da Silva {2}/m);

    const new_password = readPassword(await admin("nova-senha", "ANA@exemplo.com"));
    assert.equal((await send(server.port, "GET", "/api/account", undefined, cookie)).status, 401);
    assert.equal((await login(password)).status, 403);
    assert.equal((await login(new_password)).status, 200);
    const copy = path.join(dir, "copia de hoje.db");
    assert.equal((await admin("copia", ...copy.split(" "))).code, 0);
    for (const [args, message] of [
        [["nova-senha", "outra@exemplo.com"], /Nenhuma conta usa/],
        [["criar", "sem-arroba", "Ana"], /e-mail válido/],
        [["criar", "caio@exemplo.com", " "], /nome de até 60/],
        [["copia", copy], /Já existe um arquivo/],
        [["copia", path.join(dir, "nao-existe", "copia.db")], /não existe/]
    ]) {
        const { code, output } = await admin(...args);
        assert.equal(code, 1, args.join(" "));
        assert.match(output, message);
    }
    const store = openStore(copy);
    assert.equal(store.listAccounts()[0].email, "ana@exemplo.com");
    store.close();

    for (const args of [[], ["apagar-tudo"], ["constructor"], ["criar", "bia@exemplo.com"], ["nova-senha"], ["copia"]]) {
        const { code, output } = await admin(...args);
        assert.equal(code, 1);
        assert.match(output, /^Comandos:/);
    }
});

test("administração: sem banco de dados, só criar funciona, e avisa que o banco é novo", async (t) => {
    const { dir, run } = createSandbox(t);
    const env = { TASKS_DATA_DIR: path.join(dir, "outra") };
    const admin = (...args) => run("admin.js", args, env).finished;
    for (const args of [["listar"], ["nova-senha", "ana@exemplo.com"], ["copia", path.join(dir, "copia.db")]]) {
        const { code, output } = await admin(...args);
        assert.equal(code, 1);
        assert.match(output, /^Não há banco de dados em .*TASKS_DATA_DIR/);
    }
    assert.deepEqual(fs.readdirSync(dir), []);

    // Ao mesmo tempo, e com o banco ainda por criar: um espera o outro.
    const emails = ["ana@exemplo.com", "bia@exemplo.com", "caio@exemplo.com"];
    const results = await Promise.all(emails.map((email) => admin("criar", email, "Pessoa")));
    results.forEach(({ code, output }) => assert.equal(code, 0, output));
    assert.ok(results.some(({ output }) => /Atenção: não havia banco de dados/.test(output)));
    assert.match((await admin("listar")).output, /Contas: 3/);
});

test("outro programa está criando o mesmo banco: espera por ele", async (t) => {
    const file = path.join(createSandbox(t).dir, "tasks.db");
    const other = spawn(process.execPath, ["-e", `
        const { DatabaseSync } = require("node:sqlite");
        const db = new DatabaseSync(process.argv[1]);
        db.exec("BEGIN IMMEDIATE");
        console.log("pronto");
        setTimeout(() => db.close(), 500);
    `, file]);
    await once(other.stdout, "data");
    const store = openStore(file);
    assert.deepEqual(store.listAccounts(), []);
    store.close();
});

test("administração: no Windows, cópia com a hora no nome (14:30) é recusada", { skip: process.platform !== "win32" }, async (t) => {
    const { dir, run } = createSandbox(t);
    openStore(path.join(dir, "tasks.db")).close();
    const { code, output } = await run("admin.js", ["copia", path.join(dir, "copia 14:30.db")]).finished;
    assert.equal(code, 1, output);
    assert.match(output, /não pode ter ":"/);
    assert.deepEqual(fs.readdirSync(dir), ["tasks.db"]);
});

test("administração: cópia que para no meio não deixa um pedaço parecendo uma cópia", async (t) => {
    const { dir, run } = createSandbox(t);
    const file = path.join(dir, "tasks.db");
    const store = openStore(file);
    const { id } = store.createAccount({ name: "Ana", email: "ana@exemplo.com", password_hash: "" });
    const doc = JSON.stringify(tasksDoc.createDoc({ notes: "x".repeat(500000) }));
    store.saveDoc(id, { rev: "versao-1", base_rev: store.readDoc(id).rev, doc: doc });
    store.close();
    // Estraga uma parte do banco que só a cópia lê.
    const db = new DatabaseSync(file);
    const { rootpage } = db.prepare("SELECT rootpage FROM sqlite_schema WHERE name = 'revisions'").get();
    const { page_size } = db.prepare("PRAGMA page_size").get();
    db.close();
    const handle = fs.openSync(file, "r+");
    fs.writeSync(handle, Buffer.alloc(page_size, 0xff), 0, page_size, (rootpage - 1) * page_size);
    fs.closeSync(handle);

    const { code, output } = await run("admin.js", ["copia", path.join(dir, "copia.db")]).finished;
    assert.equal(code, 1);
    assert.match(output, /^A cópia não foi feita: /m);
    assert.deepEqual(fs.readdirSync(dir).filter((name) => name.startsWith("copia")), []);
});

test("banco de uma versão mais nova do app não é aberto", (t) => {
    const file = path.join(createSandbox(t).dir, "tasks.db");
    openStore(file).close();
    const db = new DatabaseSync(file);
    db.exec("PRAGMA user_version = 99");
    db.close();
    assert.throws(() => openStore(file), /versão mais nova/);
});

test("o que foi excluído não continua legível no arquivo do banco", (t) => {
    const file = path.join(createSandbox(t).dir, "tasks.db");
    const store = openStore(file);
    const { id } = store.createAccount({ name: "Nome Apagado", email: "apagada@exemplo.com", password_hash: "" });
    const doc = JSON.stringify(tasksDoc.createDoc({ notes: "lembrete apagado ".repeat(2000) }));
    store.saveDoc(id, { rev: "versao-1", base_rev: store.readDoc(id).rev, doc: doc });
    store.deleteAccount(id);
    store.close();
    const content = fs.readFileSync(file, "latin1");
    ["lembrete apagado", "Nome Apagado", "apagada@exemplo.com"].forEach((text) => {
        assert.ok(!content.includes(text), text);
    });
});

test("banco ocupado ou disco cheio: quem já entrou continua vendo as tarefas", (t) => {
    const file = path.join(createSandbox(t).dir, "tasks.db");
    const { mock } = t.mock.method(DatabaseSync.prototype, "exec");
    const store = openStore(file);
    const db = mock.calls[0].this;
    const { id } = store.createAccount({ name: "Ana", email: "ana@exemplo.com", password_hash: "" });
    const token = store.createSession(id, true);
    const { rev } = store.readDoc(id);
    const later = Date.now() + 60 * 60 * 1000;

    // Outro programa gravando: a visita não espera por ele.
    const other = new DatabaseSync(file);
    other.exec("BEGIN IMMEDIATE");
    const started_at = Date.now();
    assert.equal(store.findSession(token, later).account.id, id);
    assert.ok(Date.now() - started_at < 2000);
    other.exec("ROLLBACK");
    other.close();

    // Sem espaço para crescer: a gravação falha inteira e o erro diz por quê.
    db.exec("PRAGMA max_page_count = 1");
    const doc = JSON.stringify(tasksDoc.createDoc({ notes: "x".repeat(100000) }));
    assert.throws(() => store.saveDoc(id, { rev: "versao-1", base_rev: rev, doc: doc }), /full/);
    assert.equal(store.findSession(token, later).account.id, id);
    assert.equal(store.readDoc(id).rev, rev);
    db.exec("PRAGMA max_page_count = 100000");
    assert.equal(store.saveDoc(id, { rev: "versao-1", base_rev: rev, doc: doc }), true);
    store.close();
});

test("limpeza diária: tira sessões vencidas e versões antigas, não a conta", (t) => {
    const day_ms = 24 * 60 * 60 * 1000;
    const store = openStore(":memory:");
    const { id } = store.createAccount({ name: "Ana", email: "ana@exemplo.com", password_hash: "" });
    const token = store.createSession(id, true);
    const { rev } = store.readDoc(id);
    store.saveDoc(id, { rev: "versao-2", base_rev: rev, doc: "{}" });
    store.removeOldRows(Date.now() + 29 * day_ms);
    assert.ok(store.findSession(token));
    assert.ok(store.hasRevision(id, rev));
    store.removeOldRows(Date.now() + 401 * day_ms);
    assert.equal(store.findSession(token), null);
    assert.equal(store.readDoc(id).rev, "versao-2");
    assert.deepEqual([store.hasRevision(id, rev), store.hasRevision(id, "versao-2")], [false, true]);
    // Conta parada esse tempo todo e mudada só agora: um aparelho que estava em
    // dia até ontem ainda é reconhecido.
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 401 * day_ms });
    store.saveDoc(id, { rev: "versao-3", base_rev: "versao-2", doc: "{}" });
    store.removeOldRows();
    assert.ok(store.hasRevision(id, "versao-2"));
    store.close();
});

test("limpeza diária: a primeira é ao iniciar o servidor", async (t) => {
    const { dir, startServer } = createSandbox(t);
    const file = path.join(dir, "tasks.db");
    const store = openStore(file);
    const { id } = store.createAccount({ name: "Ana", email: "ana@exemplo.com", password_hash: "" });
    store.createSession(id, true);
    store.close();
    const db = new DatabaseSync(file);
    db.exec("UPDATE sessions SET last_used_at = 0");
    await startServer();
    const { count } = db.prepare("SELECT count(*) AS count FROM sessions").get();
    db.close();
    assert.equal(count, 0);
});

test("limpeza diária: com o banco ocupado, avisa e o servidor continua", (t) => {
    const { mock } = t.mock.method(console, "error", () => {});
    cleanUp({
        removeOldRows() {
            throw new Error("database is locked");
        }
    });
    assert.match(mock.calls[0].arguments[0], /nova tentativa amanhã/);
});
