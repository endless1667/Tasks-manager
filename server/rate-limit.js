"use strict";
// Limite de tentativas por chave (endereço de rede, conta) numa janela de
// tempo. Fica na memória: reiniciar o servidor zera as contagens.
class RateLimiter {
    constructor({ max, minutes }) {
        this.max = max;
        this.window_ms = minutes * 60 * 1000;
        this.entries = new Map();
    }

    // Conta uma tentativa. Devolve 0 se pode seguir, ou quantos minutos esperar.
    hit(key, now = Date.now()) {
        let entry = this.entries.get(key);
        if (!entry || now >= entry.resets_at) {
            this.removeExpired(now);
            entry = { count: 0, resets_at: now + this.window_ms };
            this.entries.set(key, entry);
        }
        entry.count += 1;
        return entry.count <= this.max ? 0 : Math.ceil((entry.resets_at - now) / 60000);
    }

    reset(key) {
        this.entries.delete(key);
    }

    removeExpired(now) {
        for (const [key, entry] of this.entries) {
            if (now >= entry.resets_at) {
                this.entries.delete(key);
            }
        }
    }
}

module.exports = { RateLimiter };
