"use strict";
// Regras dos campos de uma conta, iguais no cadastro e nos comandos do
// admin.js. Devolvem o valor arrumado ou recusam com uma mensagem.
const { domainToASCII } = require("node:url");
const { HttpError } = require("./http-util.js");

const max_email_length = 254;
// A regra do campo de e-mail dos navegadores (a do HTML): com um endereço que
// ela recusa, criado pelo admin.js, a pessoa não conseguiria entrar.
const email_pattern = /^[\w.!#$%&'*+/=?^`{|}~-]+@[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
// Um domínio com acentos.
const accented_domain = /(?<=@)(?=.*\P{ASCII})[\p{L}\p{M}\p{N}.-]+$/u;

function readName(value) {
    // Caracteres de controle bagunçariam o terminal no "admin.js listar".
    const name = typeof value === "string" ? value.replace(/\p{Cc}/gu, " ").trim() : "";
    if (name === "" || name.length > 60) {
        throw new HttpError(400, "Informe um nome de até 60 caracteres.");
    }
    return name;
}

function readEmail(value) {
    const typed_email = typeof value === "string" ? value.trim().toLowerCase() : "";
    // O tamanho vem antes: num texto enorme, a troca abaixo prenderia o servidor.
    const is_too_long = typed_email.length > max_email_length;
    // O Chrome manda o domínio com acentos já convertido ("xn--..."); o Firefox,
    // como a pessoa digitou.
    const email = is_too_long ? "" : typed_email.replace(accented_domain, domainToASCII);
    if (!email_pattern.test(email) || email.length > max_email_length) {
        throw new HttpError(400, "Informe um e-mail válido.");
    }
    return email;
}

function readNewPassword(value) {
    if (typeof value !== "string" || value.length < 8 || value.length > 200) {
        throw new HttpError(400, "A senha deve ter de 8 a 200 caracteres.");
    }
    return value;
}

module.exports = { readName, readEmail, readNewPassword };
