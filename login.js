// Página de entrada: entrar ou criar conta.
(function () {
    "use strict";

    const cards = document.querySelectorAll(".auth-card");
    // Marca a cópia de quem entrou sem "Manter conectado" ou pediu para sair
    // (sync.js).
    const temporary_suffix = "/checklist.sync.temporary";

    // Esta página só aparece quando não há sessão. A cópia marcada sai deste
    // navegador, se tudo nela já foi enviado.
    try {
        Object.keys(window.localStorage)
            .filter((key) => key.endsWith(temporary_suffix))
            .map((key) => key.slice(0, key.indexOf("/") + 1))
            .filter((prefix) => window.localStorage.getItem(`${prefix}checklist.sync.sent`) !== null)
            .forEach(window.tasksApi.forgetAccount);
    } catch (error) {
        // Quem bloqueia os dados de sites bloqueia também o cookie da sessão.
        document.querySelectorAll(".form-message").forEach((message) => {
            window.tasksApi.showMessage(
                message,
                "Este navegador está bloqueando os dados de sites. Libere este endereço para poder entrar.",
                true
            );
        });
    }

    function openApp({ account }, fields) {
        try {
            if (fields.remember) {
                window.localStorage.removeItem(account.id + temporary_suffix);
            } else {
                window.localStorage.setItem(account.id + temporary_suffix, "1");
            }
        } catch (error) {
            // Navegador sem espaço: a pessoa entra do mesmo jeito; a cópia só
            // não sai sozinha depois.
        }
        window.location.replace("main.html");
    }

    cards.forEach((card) => {
        window.tasksApi.connectForm(card.querySelector("form"), openApp);
    });

    document.querySelectorAll("[data-show-card]").forEach((button) => {
        button.addEventListener("click", () => {
            cards.forEach((card) => {
                card.hidden = card.id !== button.dataset.showCard;
            });
            document.querySelector(".auth-card:not([hidden]) input").focus();
        });
    });

    // Num clique duplo em "Criar conta", o segundo clique cai no formulário que
    // acabou de aparecer e marcaria "Manter conectado".
    document.addEventListener("click", (event) => {
        if (event.detail > 1) {
            event.preventDefault();
        }
    });
})();
