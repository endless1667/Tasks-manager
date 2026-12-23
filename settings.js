// Janela de configurações: aparência, conta e dados.
(function () {
    "use strict";

    const appearance = window.tasksAppearance;
    const { request, showMessage, showResult, connectForm } = window.tasksApi;
    const dialog = document.getElementById("settings-dialog");
    const close_button = document.getElementById("settings-close");
    const scale_range = document.getElementById("scale-range");
    const scale_value = document.getElementById("scale-value");
    const scale_down = document.getElementById("scale-down");
    const scale_up = document.getElementById("scale-up");
    const scale_fit = document.getElementById("scale-fit");
    const scale_reset = document.getElementById("scale-reset");
    const import_file = document.getElementById("import-file");
    const data_message = document.getElementById("data-message");

    // ------------------------------------------------------------ Aparência
    // aria-disabled em vez de disabled: o botão no limite não perde o foco.
    function setInactive(button, is_inactive) {
        button.setAttribute("aria-disabled", String(is_inactive));
    }

    function showScale(percent) {
        // O controle deslizante já diz o próprio valor; sem isto, o leitor de tela
        // o diria duas vezes.
        const is_sliding = document.activeElement === scale_range;
        scale_value.setAttribute("aria-live", is_sliding ? "off" : "polite");
        scale_value.textContent = `${percent}%`;
        scale_range.setAttribute("aria-valuetext", `${percent}%`);
    }

    function refreshAppearance() {
        const scale = appearance.getScale();
        const max_scale = appearance.getMaxScale();
        dialog.querySelector(`input[name="theme"][value="${appearance.getTheme()}"]`).checked = true;
        scale_range.max = String(max_scale);
        scale_range.value = String(scale);
        showScale(scale);
        setInactive(scale_down, scale <= appearance.minScale);
        setInactive(scale_up, scale >= max_scale);
        setInactive(scale_fit, scale === appearance.getFitScale());
        setInactive(scale_reset, scale === 100);
    }

    dialog.querySelectorAll('input[name="theme"]').forEach((input) => {
        input.addEventListener("change", () => {
            appearance.setTheme(input.value);
            if (window.tasksSync) {
                window.tasksSync.saveTheme(input.value);
            }
        });
    });

    scale_range.min = String(appearance.minScale);
    scale_range.step = String(appearance.scaleStep);
    // Arrastando, só o número muda; o tamanho vale ao soltar.
    scale_range.addEventListener("input", () => showScale(scale_range.value));
    scale_range.addEventListener("change", () => appearance.setScale(Number(scale_range.value)));
    scale_down.addEventListener("click", () => appearance.setScale(appearance.getScale() - appearance.scaleStep));
    scale_up.addEventListener("click", () => appearance.setScale(appearance.getScale() + appearance.scaleStep));
    scale_fit.addEventListener("click", () => appearance.setScale(appearance.getFitScale()));
    scale_reset.addEventListener("click", () => appearance.setScale(100));
    if (!appearance.canScale) {
        [scale_range, scale_down, scale_up, scale_fit, scale_reset].forEach((control) => {
            control.disabled = true;
        });
        document.getElementById("scale-hint").textContent =
            "Este navegador não permite mudar o tamanho por aqui. Use o zoom dele (Ctrl + e Ctrl −).";
    }
    window.addEventListener("tasks:appearance-change", refreshAppearance);
    // O que cabe e o que sobra dependem da largura da janela.
    window.addEventListener("resize", () => {
        refreshAppearance();
        fitDialog();
    });

    // ---------------------------------------------------------------- Dados
    function exportData() {
        const now = new Date();
        const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
            .map((part) => String(part).padStart(2, "0"))
            .join("-");
        const file = new Blob([JSON.stringify(window.tasksApp.exportDoc(), null, 2)], {
            type: "application/json"
        });
        const link = document.createElement("a");
        link.href = URL.createObjectURL(file);
        link.download = `tarefas-${date}.json`;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(link.href), 10000);
        showResult(data_message, `Arquivo ${link.download} exportado.`);
    }

    async function importData(file) {
        try {
            const data = JSON.parse(await file.text());
            if (!data || !Array.isArray(data.tasks)) {
                throw new TypeError("O arquivo não tem uma lista de tarefas.");
            }
            const count = window.tasksApp.importDoc(tasksDoc.createDoc(data));
            if (!window.tasksApp.saveAgain()) {
                showResult(data_message, "Os dados não couberam no espaço deste navegador e estão só nesta aba. Libere espaço e tente de novo.", true);
                return;
            }
            const skipped = data.tasks.length - count;
            showResult(
                data_message,
                `Tarefas importadas: ${count}.${skipped > 0 ? ` Já existiam ou eram inválidas: ${skipped}.` : ""}`
            );
        } catch (error) {
            showResult(data_message, "Este arquivo não foi exportado por este app ou está danificado.", true);
        }
    }

    document.getElementById("export-button").addEventListener("click", exportData);
    document.getElementById("import-button").addEventListener("click", () => import_file.click());
    import_file.addEventListener("change", async () => {
        const [file] = import_file.files;
        if (file) {
            await importData(file);
        }
        // Permite escolher o mesmo arquivo de novo.
        import_file.value = "";
    });

    // ---------------------------------------------------------------- Conta
    const account_message = document.getElementById("account-message");

    function showAccount(account) {
        document.getElementById("account-name").textContent = account.name;
        document.getElementById("account-email").textContent = account.email;
    }

    async function loadAccount() {
        showMessage(account_message, "");
        const result = await request("GET", "api/account");
        if (result.ok) {
            showAccount(result.data.account);
        } else if (account_message.textContent === "") {
            // Um aviso mais novo ("Saindo…", por exemplo) fica.
            showMessage(account_message, result.message, true);
        }
    }

    async function logout() {
        if (
            window.tasksApp.hasUnsavedEdits() &&
            !(await window.tasksApp.askConfirm("Há alterações nas tarefas que você ainda não salvou. Sair e descartá-las?"))
        ) {
            return;
        }
        showMessage(account_message, "Saindo…");
        // Até terminar, a janela não fecha: o que fosse mudado nas tarefas nesse
        // meio-tempo se perderia.
        close_button.disabled = true;
        dialog.setAttribute("closedby", "none");
        const message = await window.tasksSync.logout();
        close_button.disabled = false;
        dialog.setAttribute("closedby", "any");
        showMessage(account_message, message, true);
    }

    if (window.tasksSync) {
        document.getElementById("account-local").hidden = true;
        document.getElementById("account-server").hidden = false;
        document.getElementById("logout-button").addEventListener("click", logout);
        document.getElementById("delete-account-form").addEventListener("submit", window.tasksSync.markTemporary);
        dialog.querySelectorAll("form").forEach((form) => {
            connectForm(form, ({ account }) => {
                if (account) {
                    showAccount(account);
                } else if (form.id === "delete-account-form") {
                    window.tasksSync.leaveAccount();
                }
            });
        });
    }

    // -------------------------------------------------------- Abrir e fechar
    // Num clique duplo o segundo clique já encontra outra coisa: fora da janela
    // que acabou de abrir (e a fecharia) ou, no celular, o botão que estava atrás
    // do × (e a abriria de novo). Por um instante ele não vale.
    const double_click_ms = 500;
    let closed_at = -double_click_ms;
    let opening_scale = appearance.getScale();

    // Aberta, a janela fica no tamanho em que abriu (ver ui.css). Só diminui se a
    // tela encolher, como num celular girado, para continuar cabendo.
    function fitDialog() {
        const scale = Math.min(opening_scale, appearance.getMaxScale());
        dialog.style.setProperty("--dialog-scale", String(scale / 100));
    }

    document.getElementById("settings-button").addEventListener("click", (event) => {
        const is_keyboard = event.detail === 0;
        if (!is_keyboard && performance.now() - closed_at < double_click_ms) {
            return;
        }
        opening_scale = appearance.getScale();
        fitDialog();
        refreshAppearance();
        // closedby: "any" fecha também com um clique fora.
        dialog.setAttribute("closedby", "closerequest");
        window.setTimeout(() => dialog.setAttribute("closedby", "any"), double_click_ms);
        dialog.showModal();
        if (window.tasksSync) {
            loadAccount();
        }
    });
    close_button.addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => {
        closed_at = performance.now();
        // Senhas digitadas e avisos não ficam para a próxima vez.
        dialog.querySelectorAll("form").forEach((form) => form.reset());
        dialog.querySelectorAll("details").forEach((details) => {
            details.open = false;
        });
        showMessage(data_message, "");
    });
})();
