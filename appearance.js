// Aparência: tema e tamanho da interface. Este arquivo roda no <head>, antes
// de a página ser desenhada, para ela já abrir com as cores e o tamanho
// escolhidos (sem piscar no tema errado).
(function () {
    "use strict";

    const themes = ["escuro", "claro", "cinza"];
    const theme_storage_key = "checklist.theme";
    const scale_storage_key = "checklist.scale";
    const default_scale = 100;
    const min_scale = 70;
    const max_scale = 250;
    const scale_step = 10;
    // Largura da tela (em 100%) abaixo da qual o app passa para uma coluna e
    // abaixo da qual usa o formato de celular.
    const one_column_width = 1023;
    const compact_width = 420;
    // Menos espaço útil que isto e os cartões deixam de caber.
    const min_usable_width = 320;
    // Largura máxima do conteúdo e espaçamento da página dos dois lados
    // (style.css), com uma coluna e com três.
    const one_column_layout = { content: 680, padding: 2 * 24 };
    const full_layout = { content: 1600, padding: 2 * 32 };

    const root = document.documentElement;
    const can_scale = Boolean(window.CSS && CSS.supports("zoom", "1.5"));
    let theme = themes[0];
    let applied_scale = default_scale;

    function readStored(key) {
        try {
            return window.localStorage.getItem(key);
        } catch (error) {
            return null;
        }
    }

    // Se o navegador não deixar guardar, a escolha vale só até fechar a página.
    function store(key, value) {
        try {
            window.localStorage.setItem(key, value);
        } catch (error) {
            // Aparência não é dado do usuário: não vale interromper com um aviso.
        }
    }

    function notifyChange() {
        window.dispatchEvent(new CustomEvent("tasks:appearance-change"));
    }

    // Leva um valor qualquer a um dos tamanhos possíveis.
    function toScale(value, round = Math.round) {
        const rounded = round(value / scale_step) * scale_step;
        return Math.min(max_scale, Math.max(min_scale, rounded));
    }

    // O tamanho é guardado por tela: o notebook e o monitor grande ligado nele
    // podem ter cada um o seu. Deitar o celular não troca de tela.
    function screenKey() {
        // No Firefox as medidas da tela mudam com o zoom do navegador; em pixels
        // físicos elas só variam no arredondamento.
        const ratio = "mozInnerScreenX" in window ? window.devicePixelRatio : 1;
        const { width, height } = window.screen;
        const size = [Math.max(width, height) * ratio, Math.min(width, height) * ratio];
        const isSameScreen = (key) => key.split("x").every((length, index) => Math.abs(length - size[index]) < 10);
        return Object.keys(scales).find(isSameScreen) || size.map(Math.round).join("x");
    }

    function loadScales() {
        const scales = {};
        try {
            const saved = JSON.parse(readStored(scale_storage_key) || "{}");
            for (const [screen_key, value] of Object.entries(saved || {})) {
                if (Number.isFinite(value)) {
                    scales[screen_key] = toScale(value);
                }
            }
        } catch (error) {
            // Valor estragado: volta ao tamanho normal.
        }
        return scales;
    }

    let scales = loadScales();

    function chosenScale() {
        return scales[screenKey()] || default_scale;
    }

    // Numa janela estreita o tamanho pode ser menor que o escolhido.
    function maxScaleForWindow() {
        return toScale((window.innerWidth / min_usable_width) * 100, Math.floor);
    }

    // As quebras de tela acompanham o tamanho: com 150%, três colunas precisam
    // de uma tela 1,5 vez mais larga.
    function isAtMost(width, scale) {
        return window.matchMedia(`(max-width: ${(width * scale) / 100}px)`).matches;
    }

    // Tamanho mais perto de 100% em que não sobra espaço dos lados. Pode ser
    // menor que 100%: numa janela um pouco estreita, é o que faz caber as três
    // colunas.
    function getFitScale() {
        const width = window.innerWidth - 16; // menos a barra de rolagem
        const fillsWindow = (scale) => {
            const { content, padding } = isAtMost(one_column_width, scale) ? one_column_layout : full_layout;
            const zoom = scale / 100;
            return width <= content * Math.max(1, zoom) + padding * zoom;
        };
        for (let distance = 0; distance <= max_scale - default_scale; distance += scale_step) {
            if (fillsWindow(default_scale + distance)) {
                return default_scale + distance;
            }
            if (default_scale - distance >= min_scale && fillsWindow(default_scale - distance)) {
                return default_scale - distance;
            }
        }
        return max_scale;
    }

    // Aplica o tamanho e decide quantas colunas cabem. Devolve true se algo mudou.
    function applyScale() {
        const next_scale = can_scale ? Math.min(chosenScale(), maxScaleForWindow()) : default_scale;
        const cols = isAtMost(one_column_width, next_scale) ? "1" : "3";
        const compact = isAtMost(compact_width, next_scale);
        if (
            next_scale === applied_scale &&
            cols === root.dataset.cols &&
            compact === root.hasAttribute("data-compact")
        ) {
            return false;
        }
        applied_scale = next_scale;
        root.style.setProperty("--ui-scale", String(applied_scale / 100));
        root.dataset.cols = cols;
        root.toggleAttribute("data-compact", compact);
        return true;
    }

    function loadTheme() {
        const saved = readStored(theme_storage_key);
        return themes.includes(saved) ? saved : themes[0];
    }

    function applyTheme(next_theme) {
        if (next_theme === theme) {
            return false;
        }
        theme = next_theme;
        root.classList.add("theme-switching");
        root.dataset.theme = theme;
        window.requestAnimationFrame(() => {
            window.requestAnimationFrame(() => root.classList.remove("theme-switching"));
        });
        return true;
    }

    theme = loadTheme();
    root.dataset.theme = theme;
    applyScale();

    window.addEventListener("resize", () => {
        if (applyScale()) {
            notifyChange();
        }
    });

    // No papel, uma coluna no tamanho normal; depois, volta ao que estava.
    window.addEventListener("beforeprint", () => {
        root.style.setProperty("--ui-scale", "1");
        root.dataset.cols = "1";
        root.removeAttribute("data-compact");
    });
    window.addEventListener("afterprint", () => {
        applied_scale = 0;
        applyScale();
    });

    // Outra aba mudou o tema ou o tamanho: aplica aqui também.
    window.addEventListener("storage", (event) => {
        if (event.storageArea !== window.localStorage) {
            return;
        }
        let changed = false;
        if (event.key === theme_storage_key || event.key === null) {
            changed = applyTheme(loadTheme());
        }
        if (event.key === scale_storage_key || event.key === null) {
            scales = loadScales();
            changed = applyScale() || changed;
        }
        if (changed) {
            notifyChange();
        }
    });

    window.tasksAppearance = {
        canScale: can_scale,
        minScale: min_scale,
        scaleStep: scale_step,
        getTheme: () => theme,
        setTheme(next_theme) {
            if (!themes.includes(next_theme)) {
                return;
            }
            store(theme_storage_key, next_theme);
            if (applyTheme(next_theme)) {
                notifyChange();
            }
        },
        // Tamanho que está valendo agora e o maior que cabe nesta janela.
        getScale: () => applied_scale,
        getMaxScale: maxScaleForWindow,
        setScale(percent) {
            // Relê antes de gravar para não apagar o tamanho de outra tela
            // escolhido em outra aba.
            scales = loadScales();
            scales[screenKey()] = Math.min(toScale(percent), maxScaleForWindow());
            store(scale_storage_key, JSON.stringify(scales));
            applyScale();
            notifyChange();
        },
        getFitScale
    };
})();
