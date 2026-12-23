// Larguras das colunas laterais (lembretes e resumo). Mudam arrastando as
// divisórias ou com as setas do teclado sobre elas (e pelos botões −/+, se
// existirem no HTML); ficam salvas para a próxima visita.
const app_layout = document.querySelector(".app-layout");
const width_buttons = document.querySelectorAll(".width-button");
const column_resizers = document.querySelectorAll(".column-resizer");
const panel_widths_storage_key = "checklist.panelWidths";
const default_panel_width = 280;
const min_panel_width = 200;
const max_panel_width = 560;
const width_step = 40;
const keyboard_width_step = 20;
// Espaço mínimo que sempre sobra para a coluna de tarefas.
const min_main_width = 420;

// Três colunas ou uma: quem decide é o appearance.js, porque a quebra
// acompanha o tamanho da interface.
function isThreeColumns() {
    return document.documentElement.dataset.cols !== "1";
}

function loadPanelWidths() {
    const widths = { notes: default_panel_width, summary: default_panel_width };
    try {
        const saved = JSON.parse(window.localStorage.getItem(panel_widths_storage_key) || "{}");
        for (const panel of Object.keys(widths)) {
            if (Number.isFinite(saved?.[panel])) {
                widths[panel] = saved[panel];
            }
        }
    } catch (error) {
        console.warn("Não foi possível ler as larguras salvas.", error);
    }
    return widths;
}

// Larguras escolhidas pelo usuário. Numa tela menor elas podem ser
// mostradas mais estreitas, sem perder a escolha.
const panel_widths = loadPanelWidths();

function savePanelWidths() {
    try {
        window.localStorage.setItem(panel_widths_storage_key, JSON.stringify(panel_widths));
    } catch (error) {
        console.warn("Não foi possível salvar as larguras.", error);
    }
}

function otherPanel(panel) {
    return panel === "notes" ? "summary" : "notes";
}

// Maior largura possível para um painel sem apertar demais as tarefas.
function maxWidthFor(panel, other_width) {
    const resizers_width = 2 * 28;
    const free_width = app_layout.clientWidth - resizers_width - min_main_width - other_width;
    return Math.max(min_panel_width, Math.min(max_panel_width, free_width));
}

function clampWidth(width, panel, other_width) {
    return Math.round(Math.min(Math.max(width, min_panel_width), maxWidthFor(panel, other_width)));
}

// Larguras que cabem na tela agora. Se as duas não cabem, as duas
// encolhem na mesma proporção.
function visibleWidths() {
    const available = app_layout.clientWidth - 2 * 28 - min_main_width;
    let notes = Math.max(min_panel_width, Math.min(max_panel_width, panel_widths.notes));
    let summary = Math.max(min_panel_width, Math.min(max_panel_width, panel_widths.summary));
    if (notes + summary > available) {
        const scale = Math.max(available, 2 * min_panel_width) / (notes + summary);
        notes = Math.max(min_panel_width, Math.floor(notes * scale));
        summary = Math.max(min_panel_width, Math.floor(summary * scale));
    }
    return { notes, summary };
}

function applyPanelWidths() {
    const widths = visibleWidths();
    app_layout.style.setProperty("--notes-width", `${widths.notes}px`);
    app_layout.style.setProperty("--summary-width", `${widths.summary}px`);

    for (const button of width_buttons) {
        const panel = button.dataset.panel;
        const growing = Number(button.dataset.step) > 0;
        const limit = growing
            ? maxWidthFor(panel, widths[otherPanel(panel)])
            : min_panel_width;
        button.disabled = growing ? widths[panel] >= limit : widths[panel] <= limit;
    }
    for (const resizer of column_resizers) {
        const panel = resizer.dataset.panel;
        resizer.setAttribute("aria-valuemin", String(min_panel_width));
        resizer.setAttribute("aria-valuemax", String(maxWidthFor(panel, widths[otherPanel(panel)])));
        resizer.setAttribute("aria-valuenow", String(widths[panel]));
    }
}

// Define a largura de um painel a partir da que está visível agora.
function setPanelWidth(panel, width) {
    const widths = visibleWidths();
    panel_widths[panel] = clampWidth(width, panel, widths[otherPanel(panel)]);
    // O outro painel passa a valer o que está na tela, para não "pular"
    // depois que a tela voltar a ter espaço.
    panel_widths[otherPanel(panel)] = widths[otherPanel(panel)];
    applyPanelWidths();
}

for (const button of width_buttons) {
    button.addEventListener("click", () => {
        const panel = button.dataset.panel;
        setPanelWidth(panel, visibleWidths()[panel] + Number(button.dataset.step) * width_step);
        savePanelWidths();
    });
}

for (const resizer of column_resizers) {
    const panel = resizer.dataset.panel;
    // A divisória dos lembretes fica à direita deles (arrastar para a direita
    // alarga); a do resumo fica à esquerda (arrastar para a esquerda alarga).
    const direction = panel === "notes" ? 1 : -1;

    resizer.addEventListener("pointerdown", (event) => {
        if (event.button !== 0 || !isThreeColumns()) {
            return;
        }
        // O preventDefault evita selecionar texto ao arrastar, mas também impede
        // o clique de dar foco à divisória; o foco é dado aqui para as setas do
        // teclado funcionarem logo depois.
        event.preventDefault();
        resizer.focus({ preventScroll: true });
        const start_x = event.clientX;
        const start_width = visibleWidths()[panel];
        // O mouse anda em pixels da tela; as larguras contam sem o tamanho da
        // interface (zoom).
        const zoom = resizer.currentCSSZoom || Number(getComputedStyle(document.documentElement).zoom) || 1;
        resizer.setPointerCapture(event.pointerId);
        resizer.classList.add("is-dragging");
        document.body.classList.add("is-resizing");

        function onMove(move_event) {
            setPanelWidth(panel, start_width + ((move_event.clientX - start_x) / zoom) * direction);
        }
        function onEnd() {
            resizer.removeEventListener("pointermove", onMove);
            resizer.removeEventListener("pointerup", onEnd);
            resizer.removeEventListener("pointercancel", onEnd);
            resizer.classList.remove("is-dragging");
            document.body.classList.remove("is-resizing");
            savePanelWidths();
        }
        resizer.addEventListener("pointermove", onMove);
        resizer.addEventListener("pointerup", onEnd);
        resizer.addEventListener("pointercancel", onEnd);
    });

    resizer.addEventListener("dblclick", () => {
        setPanelWidth(panel, default_panel_width);
        savePanelWidths();
    });

    resizer.addEventListener("keydown", (event) => {
        const current = visibleWidths()[panel];
        let width;
        if (event.key === "ArrowRight") {
            width = current + keyboard_width_step * direction;
        } else if (event.key === "ArrowLeft") {
            width = current - keyboard_width_step * direction;
        } else if (event.key === "Home") {
            width = min_panel_width;
        } else if (event.key === "End") {
            width = max_panel_width;
        } else if (event.key === "Enter") {
            width = default_panel_width;
        } else {
            return;
        }
        event.preventDefault();
        setPanelWidth(panel, width);
        savePanelWidths();
    });
}

window.addEventListener("resize", applyPanelWidths);
// O tamanho da interface mudou: o espaço para as colunas também.
window.addEventListener("tasks:appearance-change", applyPanelWidths);

// Outra aba mudou as larguras: aplica aqui também.
window.addEventListener("storage", (event) => {
    if (event.storageArea !== window.localStorage) {
        return;
    }
    if (event.key === panel_widths_storage_key || event.key === null) {
        Object.assign(panel_widths, loadPanelWidths());
        applyPanelWidths();
    }
});

applyPanelWidths();
