"use strict";
// Inicia o servidor: node server/server.js
const os = require("node:os");
const { createApp } = require("./app.js");
const { loadConfig, local_hosts } = require("./config.js");
const { openStore } = require("./store.js");

function findNetworkAddresses() {
    return Object.values(os.networkInterfaces())
        .flat()
        .filter(({ family, internal }) => family === "IPv4" && !internal)
        .map(({ address }) => address);
}

// O que aparece no terminal quando o servidor começa.
function describeStart(config, port, network_addresses = findNetworkAddresses()) {
    const { host, publicOrigin, databaseFile, registrationOpen } = config;
    const is_every_address = ["0.0.0.0", "::"].includes(host);
    const lines = ["O app está no ar."];
    if (is_every_address || local_hosts.includes(host)) {
        lines.push(`Neste computador:  http://localhost:${port}`);
    }
    if (!local_hosts.includes(host)) {
        // Um endereço IPv6 vai entre colchetes: http://[fd00::5]:8420
        const shown_host = host.includes(":") ? `[${host}]` : host;
        (is_every_address ? network_addresses : [shown_host]).forEach((address) => {
            lines.push(`Na sua rede:       http://${address}:${port}`);
        });
    }
    if (publicOrigin) {
        lines.push(`Na internet:       ${publicOrigin}`);
    }
    lines.push(
        `Dados:             ${databaseFile}`,
        `Cadastro:          ${registrationOpen ? "aberto (quem abrir o endereço pode criar conta)" : "fechado (crie contas com: node server/admin.js criar)"}`
    );
    if (!local_hosts.includes(host) || (publicOrigin && publicOrigin.startsWith("http:"))) {
        lines.push("Atenção: sem HTTPS, as senhas passam pela rede sem proteção. Use só em uma rede de confiança (veja o README).");
    }
    lines.push("Para parar: Ctrl+C");
    return lines.join("\n");
}

function describeStartError({ code, message }, { host, port }) {
    // EACCES: porta que o sistema reserva (Windows) ou abaixo de 1024 (Linux).
    return ["EADDRINUSE", "EACCES"].includes(code)
        ? `A porta ${port} já está em uso ou é reservada pelo sistema. Talvez o app já esteja aberto. Se não for isso, escolha outra porta com TASKS_PORT.`
        : `Não foi possível atender em ${host}, porta ${port}. Confira TASKS_HOST e TASKS_PORT. (${message})`;
}

// Ao iniciar e uma vez por dia. Se outro programa estiver usando o banco, a
// limpeza espera a próxima vez, e o servidor continua no ar.
function cleanUp(store) {
    try {
        store.removeOldRows();
    } catch (error) {
        console.error(`Não foi possível limpar os dados antigos; nova tentativa amanhã. (${error.message})`);
    }
}

function start() {
    const config = loadConfig();
    const store = openStore(config.databaseFile);
    const server = createApp({ store, config });
    cleanUp(store);
    setInterval(() => cleanUp(store), 24 * 60 * 60 * 1000).unref();

    server.on("error", (error) => {
        console.error(describeStartError(error, config));
        process.exitCode = 1;
        store.close();
    });
    server.listen(config.port, config.host, () => {
        console.log(describeStart(config, server.address().port));
    });
    ["SIGINT", "SIGTERM"].forEach((signal) => process.on(signal, () => {
        store.close();
        process.exit(0);
    }));
}

if (require.main === module) {
    try {
        start();
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}

module.exports = { describeStart, describeStartError, cleanUp };
