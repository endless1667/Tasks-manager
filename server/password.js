"use strict";
// Senhas guardadas com scrypt e sal aleatório. O custo vai junto no texto
// guardado, para poder aumentar no futuro sem invalidar as senhas atuais.
const crypto = require("node:crypto");
const { promisify } = require("node:util");

const scrypt = promisify(crypto.scrypt);
const cost = { N: 2 ** 15, r: 8, p: 3 };
const key_length = 32;

function deriveKey(password, salt, { N, r, p }) {
    // NFC: a mesma letra acentuada pode chegar escrita de dois jeitos.
    return scrypt(password.normalize("NFC"), salt, key_length, { N, r, p, maxmem: 256 * N * r });
}

async function hashPassword(password) {
    const salt = crypto.randomBytes(16);
    const key = await deriveKey(password, salt, cost);
    return ["scrypt", cost.N, cost.r, cost.p, salt.toString("base64"), key.toString("base64")].join("$");
}

async function verifyPassword(password, stored_hash) {
    const [, N, r, p, salt, key] = stored_hash.split("$");
    const expected_key = Buffer.from(key, "base64");
    const actual_key = await deriveKey(password, Buffer.from(salt, "base64"), {
        N: Number(N),
        r: Number(r),
        p: Number(p)
    });
    return crypto.timingSafeEqual(actual_key, expected_key);
}

module.exports = { hashPassword, verifyPassword };
