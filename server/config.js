"use strict";
// Configuração por variáveis de ambiente (explicadas no README). Sem nenhuma,
// o servidor atende só este computador.
const os = require("node:os");
const path = require("node:path");

// Endereços que só este computador alcança.
const local_hosts = ["127.0.0.1", "localhost", "::1"];

// Sem URL.parse, que um Node antigo não tem: ele precisa chegar até o aviso da
// versão (store.js).
function parseUrl(text) {
    try {
        return new URL(text);
    } catch (error) {
        return null;
    }
}

function loadConfig(env = process.env) {
    // No cmd do Windows, "set VARIAVEL=valor && node ..." deixa um espaço no fim.
    const read = (name) => (env[name] || "").trim();
    const host = read("TASKS_HOST") || "127.0.0.1";
    const port = Number(read("TASKS_PORT") || 8420);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new Error(`TASKS_PORT deve ser um número de porta, como 8420 (recebido: ${env.TASKS_PORT}).`);
    }

    let public_origin = null;
    if (read("TASKS_PUBLIC_URL")) {
        const url = parseUrl(read("TASKS_PUBLIC_URL"));
        // Sem o "https://", "exemplo.com:8443" também é lido como um endereço,
        // de um tipo que não serve ("exemplo.com:").
        if (!url || !["https:", "http:"].includes(url.protocol)) {
            throw new Error(`TASKS_PUBLIC_URL deve ser um endereço completo, como https://tarefas.exemplo.com (recebido: ${env.TASKS_PUBLIC_URL}).`);
        }
        public_origin = url.origin;
    }

    // Só neste computador qualquer um pode criar conta; aberto para a rede ou
    // para a internet, o cadastro fecha, a não ser que alguém o libere.
    const is_local = local_hosts.includes(host) && !public_origin;
    const registration = read("TASKS_REGISTRATION") || (is_local ? "open" : "closed");
    if (!["open", "closed"].includes(registration)) {
        throw new Error(`TASKS_REGISTRATION deve ser open ou closed (recebido: ${env.TASKS_REGISTRATION}).`);
    }

    return {
        host: host,
        port: port,
        publicOrigin: public_origin,
        registrationOpen: registration === "open",
        databaseFile: path.resolve(read("TASKS_DATA_DIR") || path.join(os.homedir(), ".tasks-manager"), "tasks.db")
    };
}

module.exports = { loadConfig, local_hosts };
