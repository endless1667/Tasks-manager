"use strict";
// Corpo em JSON, respostas, cookies e cabeçalhos de segurança.

// Erro com resposta própria: status, mensagem para o usuário e dados a mais.
class HttpError extends Error {
    constructor(status, message, data = {}) {
        super(message);
        this.status = status;
        this.data = data;
    }
}

async function readJson(req, limit_bytes, too_large_message = "Os dados enviados são grandes demais.") {
    // Formulários de outros sites não conseguem enviar JSON sem autorização.
    if (!/^application\/json\s*(;|$)/i.test(req.headers["content-type"] || "")) {
        throw new HttpError(415, "Envie os dados em JSON.");
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        size += chunk.length;
        // Passou do limite: lê o resto sem guardar, para a resposta chegar.
        if (size <= limit_bytes) {
            chunks.push(chunk);
        } else if (size > limit_bytes * 10) {
            req.destroy();
        }
    }
    if (size > limit_bytes) {
        throw new HttpError(413, too_large_message);
    }
    let body = null;
    try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch (error) {
        // Cai na recusa abaixo.
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new HttpError(400, "Os dados enviados não puderam ser lidos.");
    }
    return body;
}

function sendJson(res, status, data) {
    res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store"
    });
    res.end(JSON.stringify(data));
}

function readCookie(req, name) {
    const cookies = (req.headers.cookie || "").split(";").map((part) => part.trim());
    const cookie = cookies.find((part) => part.startsWith(`${name}=`));
    return cookie ? cookie.slice(name.length + 1) : "";
}

// A página só carrega scripts e estilos deste servidor e não abre dentro de
// outros sites.
const security_headers = {
    "Content-Security-Policy": [
        "default-src 'none'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self' data:",
        "connect-src 'self'",
        "base-uri 'none'",
        "form-action 'self'",
        "frame-ancestors 'none'"
    ].join("; "),
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "same-origin",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin"
};

module.exports = { HttpError, readJson, sendJson, readCookie, security_headers };
