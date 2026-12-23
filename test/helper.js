"use strict";
// Servidor de teste: banco em memória, porta livre e um "navegador" que guarda
// o cookie da sessão.
const { once } = require("node:events");
const http = require("node:http");
const { createApp } = require("../server/app.js");
const { loadConfig } = require("../server/config.js");
const { openStore } = require("../server/store.js");

async function startServer(t, { env = {}, limits } = {}) {
    const store = openStore(":memory:");
    const logs = [];
    const server = createApp({ store, config: loadConfig(env), limits, log: (entry) => logs.push(entry) });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    t.after(() => {
        server.closeAllConnections();
        server.close();
        store.close();
    });

    function createBrowser() {
        const browser = {
            cookie: "",
            // Pedido como o que as páginas do app fazem; `headers` troca ou
            // acrescenta cabeçalhos (null tira).
            async request(method, path, body, headers = {}) {
                const all_headers = {
                    origin: url,
                    cookie: browser.cookie,
                    "content-type": "application/json",
                    ...headers
                };
                const response = await fetch(url + path, {
                    method: method,
                    headers: Object.fromEntries(Object.entries(all_headers).filter(([, value]) => value)),
                    body: body === undefined || typeof body === "string" ? body : JSON.stringify(body),
                    redirect: "manual"
                });
                const set_cookie = response.headers.get("set-cookie") || "";
                if (set_cookie) {
                    browser.cookie = set_cookie.split(";")[0];
                }
                const text = await response.text();
                return {
                    status: response.status,
                    headers: response.headers,
                    setCookie: set_cookie,
                    text: text,
                    data: /json/.test(response.headers.get("content-type")) ? JSON.parse(text) : null
                };
            },
            // Pedido que para no meio: só o primeiro caractere do corpo chega.
            // finish() manda o resto e devolve o status da resposta.
            async startRequest(method, path, body) {
                const text = JSON.stringify(body);
                const request = http.request(url + path, {
                    method: method,
                    headers: {
                        origin: url,
                        cookie: browser.cookie,
                        "content-type": "application/json",
                        "content-length": Buffer.byteLength(text),
                        expect: "100-continue"
                    }
                });
                request.flushHeaders();
                // O servidor já recebeu os cabeçalhos e espera o corpo.
                await once(request, "continue");
                request.write(text.slice(0, 1));
                return {
                    abort() {
                        request.on("error", () => {});
                        request.destroy();
                    },
                    async finish() {
                        request.end(text.slice(1));
                        const [response] = await once(request, "response");
                        response.resume();
                        return response.statusCode;
                    }
                };
            },
            register: (email, fields = {}) =>
                browser.request("POST", "/api/register", { name: "Pessoa", email, password: "senha-correta", ...fields }),
            login: (email, password = "senha-correta", headers = {}) =>
                browser.request("POST", "/api/login", { email, password }, headers)
        };
        return browser;
    }

    return { url, store, logs, createBrowser };
}

module.exports = { startServer };
