// Pedidos ao servidor do app e os formulários de conta que os fazem.
(function () {
    "use strict";

    const timeout_ms = 30000;
    const account_meta = document.querySelector('meta[name="tasks-account"]');
    // Id da conta aberta nesta página; vazio quando o app roda sem servidor.
    const account_id = account_meta ? account_meta.content : "";
    // Cada conta tem as próprias chaves no navegador, para duas contas não se
    // misturarem. Sem conta não há prefixo: os nomes são os de sempre.
    const storage_prefix = account_id ? `${account_id}/` : "";

    // Não lança erros: devolve { ok, status, data, message }. O status é 0
    // quando o servidor não respondeu.
    async function request(method, path, body, options = {}) {
        const headers = {};
        if (account_id) {
            // Se outra conta entrou neste navegador, o servidor recusa o pedido
            // em vez de misturar as duas.
            headers["X-Tasks-Account"] = account_id;
        }
        if (body !== undefined) {
            headers["Content-Type"] = "application/json";
        }
        try {
            const response = await fetch(path, {
                method: method,
                headers: headers,
                body: body === undefined ? undefined : JSON.stringify(body),
                cache: "no-store",
                signal: AbortSignal.timeout(timeout_ms),
                ...options
            });
            const data = await response.json().catch((error) => {
                // Um proxy no caminho pode recusar com uma página dele. Com 5xx,
                // ele não alcançou o servidor do app.
                if (response.status === 413) {
                    return { error: "Os dados desta conta são grandes demais para o servidor. Exclua tarefas antigas ou encurte os lembretes." };
                }
                if (response.status >= 400 && response.status < 500) {
                    return { error: `O servidor recusou o pedido (código ${response.status}).` };
                }
                throw error;
            });
            return { ok: response.ok, status: response.status, data: data, message: data.error || "" };
        } catch (error) {
            return { ok: false, status: 0, data: {}, message: "Sem conexão com o servidor. Tente de novo." };
        }
    }

    function showMessage(element, text, is_error = false) {
        element.textContent = text;
        element.classList.toggle("is-error", is_error);
    }

    // Resposta a algo que a pessoa acabou de fazer: precisa estar à vista.
    function showResult(element, text, is_error = false) {
        showMessage(element, text, is_error);
        element.scrollIntoView({ block: "nearest" });
    }

    // Apaga deste navegador a cópia de uma conta. A base da sincronização sai
    // primeiro: é por ela que as outras abas percebem a saída (sync.js).
    function forgetAccount(prefix) {
        const keys = Object.keys(window.localStorage).filter((key) => key.startsWith(prefix));
        [`${prefix}checklist.sync.base`, ...keys].forEach((key) => window.localStorage.removeItem(key));
    }

    // Liga um formulário ao servidor. No HTML: data-endpoint é o endereço,
    // data-confirm a pergunta antes de enviar e data-done o aviso de sucesso.
    function connectForm(form, onSuccess) {
        const message = form.querySelector(".form-message");
        const password_inputs = form.querySelectorAll('input[type="password"]');
        const show_password = form.querySelector("[data-show-password]");
        let is_busy = false;

        form.addEventListener("submit", async (event) => {
            event.preventDefault();
            if (is_busy) {
                return;
            }
            is_busy = true;
            if (form.dataset.confirm && !(await window.tasksApp.askConfirm(form.dataset.confirm))) {
                is_busy = false;
                return;
            }
            showMessage(message, "Aguarde…");
            const fields = Object.fromEntries(new FormData(form));
            const result = await request("POST", form.dataset.endpoint, fields);
            is_busy = false;
            if (!result.ok) {
                showResult(message, result.message, true);
                return;
            }
            form.reset();
            showResult(message, form.dataset.done || "");
            onSuccess(result.data, fields);
        });

        const updatePasswords = () => {
            password_inputs.forEach((input) => {
                input.type = show_password && show_password.checked ? "text" : "password";
            });
        };
        if (show_password) {
            show_password.addEventListener("change", updatePasswords);
        }
        form.addEventListener("reset", () => {
            showMessage(message, "");
            // O evento vem antes de os campos voltarem ao valor inicial.
            window.setTimeout(updatePasswords, 0);
        });
    }

    window.tasksApi = {
        accountId: account_id,
        storagePrefix: storage_prefix,
        request,
        showMessage,
        showResult,
        connectForm,
        forgetAccount
    };
})();
