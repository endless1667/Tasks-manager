const input_element = document.getElementById("input");
const input_tasklist = document.getElementById("tasklist");
const quick_notes = document.getElementById("quicknotes");
const storage_warning = document.getElementById("storage-warning");
const add_task_button = document.getElementById("add-task-button");
const delete_all_button = document.getElementById("delete-all-button");
const recent_panel = document.getElementById("recent-panel");
const recent_list = document.getElementById("recent-list");
const quick_notes_storage_key = tasksApi.storagePrefix + tasksDoc.storageKeys.notes;
const tasks_storage_key = tasksApi.storagePrefix + tasksDoc.storageKeys.tasks;
const recent_storage_key = tasksApi.storagePrefix + tasksDoc.storageKeys.recent;
let has_unsaved_task_changes = false;
let has_unsaved_notes = false;
let has_new_ids = false;
// A lista de tarefas e os lembretes como esta aba os leu ou gravou por último.
let known_tasks_text = null;
let known_notes = "";
// Ver waitForOtherTabs.
let catching_up = null;

function updateStorageWarning() {
    storage_warning.hidden = !has_unsaved_task_changes && !has_unsaved_notes;
}

// Grava no navegador e, com uma conta aberta, agenda o envio ao servidor. Agenda
// mesmo se não couber, para o aviso da conta não continuar dizendo "Salvo".
function writeStored(key, value) {
    if (window.tasksSync && window.tasksSync.hasLeft()) {
        return;
    }
    try {
        window.localStorage.setItem(key, value);
    } finally {
        if (window.tasksSync) {
            window.tasksSync.scheduleSync();
        }
    }
}

// Com um aviso ou uma pergunta do navegador na tela, a aba fica parada, e o que
// as outras gravaram só aparece para ela aos poucos, no instante depois de ele
// fechar. Até lá esta aba não relê nem grava nada, para a lista antiga não
// cobrir a nova.
function waitForOtherTabs() {
    const wait = (async () => {
        // Várias voltas, em vez de um prazo só: com a página ocupada, ele venceria
        // antes de as gravações chegarem. A primeira volta só acontece com a
        // pergunta já fechada (a de sair da página abre depois desta chamada).
        for (let turn = 0; turn < 6; turn += 1) {
            await new Promise((resolve) => window.setTimeout(resolve, 10));
        }
        // Outro aviso pode ter aberto nesse meio-tempo; vale a espera dele.
        if (catching_up === wait) {
            catching_up = null;
        }
    })();
    catching_up = wait;
}

function showDialog(name, message) {
    const answer = window[name](message);
    waitForOtherTabs();
    return answer;
}

async function catchUp() {
    while (catching_up) {
        await catching_up;
    }
}

function showAlert(message) {
    showDialog("alert", message);
}

// Quando responde, a lista já está em dia: pode ter mudado durante a pergunta.
async function askConfirm(message) {
    const answer = showDialog("confirm", message);
    await catchUp();
    return answer;
}

// Devolve null se o que está gravado não dá para ler.
function loadTasks() {
    try {
        const saved_tasks = window.localStorage.getItem(tasks_storage_key);
        known_tasks_text = saved_tasks;
        if (!saved_tasks) {
            return [];
        }

        const parsed_tasks = JSON.parse(saved_tasks);
        if (!Array.isArray(parsed_tasks)) {
            throw new TypeError("Os dados salvos das tarefas não são uma lista.");
        }

        has_new_ids = false;
        return parsed_tasks
            .map((saved_task) => {
                const task = tasksDoc.readTask(saved_task);
                if (!task) {
                    console.error("Uma tarefa salva tem formato inválido e foi ignorada.", saved_task);
                } else if (task.id !== saved_task.id) {
                    has_new_ids = true;
                }
                return task;
            })
            .filter(Boolean);
    } catch (error) {
        console.error("Não foi possível carregar as tarefas salvas.", error);
        return null;
    }
}

const tasks = loadTasks() || [];
const task_elements = new Map();
const task_cleanups = new Map();
const task_controls = new Map();
const tasks_with_pending_changes = new Set();
const tasks_with_unapplied_durations = new Set();
// Ver restoreDraft.
const draft_origins = new Map();
const timers_finished_while_away = [];
const level_order = { low: 0, medium: 1, high: 2 };

const summary_total = document.getElementById("summary-total");
const summary_progress_bar = document.getElementById("summary-progress-bar");

function updateSummary() {
    const counts = { todo: 0, in_progress: 0, waiting: 0, completed: 0 };
    const names = { todo: [], in_progress: [], waiting: [], completed: [] };
    tasks.forEach((task) => {
        counts[task.status] += 1;
        names[task.status].push(task.text);
    });
    Object.entries(counts).forEach(([status, count]) => {
        document.getElementById(`count-${status}`).textContent = String(count);

        const names_element = document.getElementById(`names-${status}`);
        names_element.replaceChildren(
            ...names[status].map((name) => {
                const name_element = document.createElement("span");
                name_element.className = "summary-name";
                name_element.textContent = name;
                name_element.title = name;
                return name_element;
            })
        );
        names_element.hidden = count === 0;
    });

    const total = tasks.length;
    delete_all_button.disabled = total === 0;
    summary_total.textContent = total === 0
        ? "Nenhuma tarefa"
        : `${counts.completed} de ${total} concluídas`;
    summary_progress_bar.style.width = total === 0
        ? "0%"
        : `${(counts.completed / total) * 100}%`;
}

function sortTasks(focus_options) {
    // Concluídas sempre no fim; depois por prioridade e urgência.
    tasks.sort((first_task, second_task) =>
        Number(first_task.completed) - Number(second_task.completed) ||
        level_order[second_task.priority] - level_order[first_task.priority] ||
        level_order[second_task.urgency] - level_order[first_task.urgency]
    );

    // Mover um elemento no DOM tira o foco dele: só sai do lugar o cartão que
    // precisa, e o foco é guardado e devolvido.
    const focused_element = document.activeElement;
    const cards = tasks.map((task) => task_elements.get(task)).filter(Boolean);
    cards.forEach((card, index) => {
        if (input_tasklist.children[index] !== card) {
            input_tasklist.insertBefore(card, input_tasklist.children[index]);
        }
    });
    if (focused_element && focused_element !== document.activeElement && focused_element.isConnected) {
        focused_element.focus(focus_options);
    }
    updateSummary();
}

// Outra aba pode ter gravado sem esta saber (ex.: esta estava suspensa em
// segundo plano e um timer dela acabou de terminar). Nesse caso junta as duas
// listas, em vez de gravar a antiga por cima da nova.
function joinOtherTabs(tasks_to_save) {
    const stored_text = window.localStorage.getItem(tasks_storage_key);
    if (stored_text === null || stored_text === known_tasks_text) {
        return tasks_to_save;
    }
    const createDoc = (list) => tasksDoc.createDoc({ tasks: list });
    const readDoc = (text) => {
        try {
            return createDoc(JSON.parse(text));
        } catch (error) {
            return null;
        }
    };
    const stored_doc = readDoc(stored_text);
    if (!stored_doc) {
        return tasks_to_save;
    }
    return tasksMerge.mergeDocs(readDoc(known_tasks_text), createDoc(tasks_to_save), stored_doc).tasks;
}

function saveTasks(tasks_to_save = tasks) {
    try {
        const joined_tasks = joinOtherTabs(tasks_to_save);
        writeStored(tasks_storage_key, JSON.stringify(joined_tasks));
        known_tasks_text = JSON.stringify(tasks_to_save);
        has_unsaved_task_changes = false;
        updateStorageWarning();
        if (joined_tasks !== tasks_to_save) {
            // Falta mostrar o que veio da outra aba.
            window.setTimeout(() => catchUp().then(reloadTasks), 0);
        }
        return true;
    } catch (error) {
        console.error("Não foi possível salvar as tarefas.", error);
        has_unsaved_task_changes = true;
        updateStorageWarning();
        return false;
    }
}

function loadNotes() {
    return window.localStorage.getItem(quick_notes_storage_key) || "";
}

try {
    known_notes = loadNotes();
    quick_notes.value = known_notes;
} catch (error) {
    console.error("Não foi possível carregar os lembretes salvos.", error);
}

function saveNotes() {
    try {
        const stored_notes = loadNotes();
        // Outra aba gravou sem esta saber: junta os dois textos.
        const notes = stored_notes === known_notes
            ? quick_notes.value
            : tasksMerge.mergeNotes(known_notes, quick_notes.value, stored_notes);
        writeStored(quick_notes_storage_key, notes);
        known_notes = notes;
        showNotes(notes);
        has_unsaved_notes = false;
        updateStorageWarning();
    } catch (error) {
        console.error("Não foi possível salvar os lembretes.", error);
        has_unsaved_notes = true;
        updateStorageWarning();
    }
}

quick_notes.addEventListener("input", saveNotes);

function createButton(label, className, onClick) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.className = className;
    if (onClick) {
        button.addEventListener("click", onClick);
    }
    return button;
}

function createSelect(className, aria_label, options, value) {
    const select = document.createElement("select");
    select.className = className;
    select.autocomplete = "off";
    select.setAttribute("aria-label", aria_label);
    options.forEach(([option_value, text]) => {
        const option = document.createElement("option");
        option.value = option_value;
        option.textContent = text;
        select.appendChild(option);
    });
    select.value = value;
    return select;
}

function formatTime(seconds) {
    const minutes = Math.floor(seconds / 60);
    const remaining_seconds = seconds % 60;
    return `${String(minutes).padStart(2, "0")}:${String(remaining_seconds).padStart(2, "0")}`;
}

// Aceita um nome ou uma lista de nomes; vários timers geram um único aviso.
function notifyTimerFinished(task_names) {
    const names = [].concat(task_names);
    if (names.length === 0) {
        return;
    }
    const single = names.length === 1;
    if ("Notification" in window && Notification.permission === "granted") {
        try {
            new Notification(
                single ? `Timer concluído: ${names[0]}` : `${names.length} timers concluídos`,
                { body: single ? "O tempo desta tarefa acabou." : names.join(", ") }
            );
            return;
        } catch (error) {
            console.error("Não foi possível exibir a notificação do timer.", error);
        }
    }
    showAlert(single
        ? `O tempo da tarefa "${names[0]}" acabou.`
        : `O tempo destas tarefas acabou:\n- ${names.join("\n- ")}`);
}

// Histórico de nomes criados recentemente (mais recente primeiro). É só uma
// lista de sugestões: remover um nome daqui não apaga nenhuma tarefa.
function loadRecentNames() {
    try {
        const saved = JSON.parse(window.localStorage.getItem(recent_storage_key) || "[]");
        return Array.isArray(saved)
            ? saved.filter((name) => typeof name === "string" && name.trim() !== "").slice(0, tasksDoc.recentLimit)
            : [];
    } catch (error) {
        console.error("Não foi possível carregar o histórico de tarefas recentes.", error);
        return [];
    }
}

let recent_names = loadRecentNames();

function saveRecentNames() {
    try {
        writeStored(recent_storage_key, JSON.stringify(recent_names));
    } catch (error) {
        console.error("Não foi possível salvar o histórico de tarefas recentes.", error);
    }
}

function rememberRecentName(task_text) {
    const key = task_text.toLocaleLowerCase();
    recent_names = [
        task_text,
        ...recent_names.filter((name) => name.toLocaleLowerCase() !== key)
    ].slice(0, tasksDoc.recentLimit);
    saveRecentNames();
}

function removeRecentName(task_text) {
    recent_names = recent_names.filter((name) => name !== task_text);
    saveRecentNames();
    renderRecentPanel();
    input_element.focus();
}

function hideRecentPanel() {
    recent_panel.hidden = true;
    input_element.setAttribute("aria-expanded", "false");
}

// Mostra os recentes que combinam com o que já foi digitado no campo.
function renderRecentPanel() {
    // Se o foco está num botão da lista (teclado), ele volta ao campo antes de
    // a lista ser refeita; senão sumiria junto com o botão.
    if (recent_panel.contains(document.activeElement)) {
        input_element.focus();
    }
    if (document.activeElement !== input_element) {
        hideRecentPanel();
        return;
    }
    const filter = input_element.value.trim().toLocaleLowerCase();
    const visible_names = recent_names.filter((name) =>
        name.toLocaleLowerCase().includes(filter)
    );

    recent_list.replaceChildren(
        ...visible_names.map((name) => {
            const item = document.createElement("div");
            item.className = "recent-item";

            const use_button = createButton(name, "recent-name", () => {
                // O foco vem antes: vindo do teclado, focar o campo depois
                // reabriria a lista.
                input_element.focus();
                input_element.value = name;
                hideRecentPanel();
            });
            use_button.title = `Usar "${name}" como nome da nova tarefa`;

            const remove_button = createButton("×", "recent-remove", () => {
                removeRecentName(name);
            });
            remove_button.setAttribute("aria-label", `Remover "${name}" do histórico`);
            remove_button.title = "Remover do histórico";

            item.append(use_button, remove_button);
            return item;
        })
    );

    const has_items = visible_names.length > 0;
    recent_panel.hidden = !has_items;
    input_element.setAttribute("aria-expanded", String(has_items));
}

async function deleteAllTasks() {
    if (tasks.length === 0) {
        return;
    }
    const asked_ids = new Set(tasks.map((task) => task.id));
    const message = tasks.length === 1
        ? "Excluir a única tarefa da lista? Não é possível desfazer."
        : `Excluir todas as ${tasks.length} tarefas? Não é possível desfazer.`;
    if (!(await askConfirm(message))) {
        return;
    }
    // Uma tarefa que chegou durante a pergunta não estava na conta dela: fica.
    const other_tasks = tasks.filter((task) => !asked_ids.has(task.id));
    if (!saveTasks(other_tasks)) {
        return;
    }
    tasks.splice(0, tasks.length, ...other_tasks);
    renderAllTasks();
}

function addTask() {
    const task_text = input_element.value.trim();
    if (task_text === "") {
        showAlert("Informe um nome para a tarefa.");
        input_element.focus();
        return;
    }
    rememberRecentName(task_text);
    hideRecentPanel();

    const task_data = {
        id: tasksDoc.createId(),
        text: task_text,
        description: "",
        completed: false,
        status: "todo",
        priority: "medium",
        urgency: "medium",
        durationMinutes: 25,
        remainingSeconds: 25 * 60,
        timerEndsAt: null
    };
    tasks.push(task_data);
    renderTask(task_data);
    sortTasks();
    saveTasks();
    input_element.value = "";
    input_element.focus();
    // Ao voltar o foco para o campo, o histórico abriria de novo; mantém fechado.
    hideRecentPanel();
}

function renderTask(task_data) {
    const task_text = task_data.text;
    const listitem = document.createElement("li");
    listitem.classList.toggle("is-completed", task_data.completed);
    const task_header = document.createElement("div");
    task_header.className = "task-header";

    const taskspan = document.createElement("span");
    taskspan.className = "task-title";
    taskspan.textContent = task_text;
    taskspan.tabIndex = 0;
    taskspan.setAttribute("role", "button");
    taskspan.setAttribute("aria-label", `Alterar conclusão da tarefa: ${task_text}`);

    const applyCompletedStyle = () => {
        listitem.classList.toggle("is-completed", task_data.completed);
    };
    // Clicar no nome só muda o status no rascunho; vale depois de salvar.
    // Desmarcar volta ao status salvo (ex.: "Em andamento"), não a "A fazer".
    const toggleCompleted = () => {
        if (status_select.value !== "completed") {
            status_select.value = "completed";
        } else {
            status_select.value = task_data.status === "completed" ? "todo" : task_data.status;
        }
        refreshPendingState();
    };
    taskspan.addEventListener("click", toggleCompleted);
    taskspan.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            toggleCompleted();
        }
    });

    const task_description = document.createElement("textarea");
    task_description.className = "task-description";
    // Em todos os campos: ao voltar a esta página pelo histórico, ou reabrir a
    // guia, o navegador poria neles o que havia antes, e não o que está gravado.
    task_description.autocomplete = "off";
    task_description.rows = 2;
    task_description.maxLength = 240;
    task_description.placeholder = "Descrição breve (opcional)";
    task_description.value = task_data.description;
    task_description.setAttribute("aria-label", `Descrição da tarefa: ${task_text}`);

    const description_counter = document.createElement("span");
    description_counter.className = "description-counter";
    description_counter.setAttribute("aria-live", "polite");
    const updateDescriptionCounter = () => {
        description_counter.textContent = `${task_description.value.length}/240`;
    };
    updateDescriptionCounter();

    task_description.addEventListener("input", () => {
        updateDescriptionCounter();
        refreshPendingState();
    });
    task_description.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            task_description.blur();
        }
    });

    const delete_button = createButton("Excluir", "delete-button", async () => {
        if (!(await askConfirm(`Excluir a tarefa "${task_text}"?`))) {
            return;
        }
        // Procura pelo id: se a tarefa mudou durante a pergunta, o cartão é outro.
        const task_index = tasks.findIndex((task) => task.id === task_data.id);
        if (task_index === -1) {
            return;
        }
        removeTaskCard(tasks[task_index]);
        tasks.splice(task_index, 1);
        updateSummary();
        saveTasks();
    });

    const timer_controls = document.createElement("div");
    timer_controls.className = "timer-controls";

    const duration_label = document.createElement("label");
    duration_label.className = "duration-label";
    duration_label.textContent = "Minutos (Enter):";

    const duration_input = document.createElement("input");
    duration_input.type = "number";
    duration_input.autocomplete = "off";
    duration_input.min = "1";
    duration_input.max = "1440";
    duration_input.step = "1";
    duration_input.value = String(task_data.durationMinutes);
    duration_input.required = true;
    duration_input.className = "duration-input";
    duration_input.setAttribute(
        "aria-label",
        `Duração do timer para ${task_text}, em minutos; pressione Enter para aplicar`
    );
    duration_label.appendChild(duration_input);

    const timer_display = document.createElement("span");
    timer_display.className = "timer-display";
    timer_display.textContent = formatTime(task_data.remainingSeconds);
    timer_display.setAttribute("aria-live", "off");

    let timer_interval = null;
    let duration_is_dirty = false;

    const updateDisplay = () => {
        timer_display.textContent = formatTime(task_data.remainingSeconds);
    };

    const runTimer = () => {
        start_pause_button.textContent = "Pausar";
        timer_interval = window.setInterval(() => {
            if (catching_up) {
                return;
            }
            task_data.remainingSeconds = Math.max(
                0,
                Math.ceil((task_data.timerEndsAt - Date.now()) / 1000)
            );
            updateDisplay();
            if (task_data.remainingSeconds <= 0) {
                window.clearInterval(timer_interval);
                timer_interval = null;
                task_data.timerEndsAt = null;
                start_pause_button.textContent = "Iniciar";
                saveTasks();
                notifyTimerFinished(task_text);
            }
        }, 1000);
    };

    const pauseTimer = () => {
        window.clearInterval(timer_interval);
        timer_interval = null;
        task_data.remainingSeconds = Math.max(
            0,
            Math.ceil((task_data.timerEndsAt - Date.now()) / 1000)
        );
        task_data.timerEndsAt = null;
        start_pause_button.textContent = "Continuar";
        updateDisplay();
    };

    const startTimer = () => {
        if (timer_interval !== null) {
            pauseTimer();
            saveTasks();
            return;
        }

        if (!duration_input.reportValidity()) {
            return;
        }
        if (duration_is_dirty) {
            showAlert("Pressione Enter no campo de minutos para aplicar o novo tempo.");
            duration_input.focus();
            return;
        }
        if (task_data.remainingSeconds <= 0) {
            task_data.remainingSeconds = task_data.durationMinutes * 60;
            updateDisplay();
        }
        if (!Number.isFinite(task_data.remainingSeconds) || task_data.remainingSeconds <= 0) {
            return;
        }

        if ("Notification" in window && Notification.permission === "default") {
            Notification.requestPermission().catch((error) => {
                console.error("Não foi possível solicitar permissão para notificações.", error);
            });
        }

        task_data.timerEndsAt = Date.now() + task_data.remainingSeconds * 1000;
        saveTasks();
        runTimer();
    };

    const start_pause_button = createButton("Iniciar", "timer-button", startTimer);

    const reset_button = createButton("Reiniciar", "timer-button", () => {
        window.clearInterval(timer_interval);
        timer_interval = null;
        duration_input.value = String(task_data.durationMinutes);
        duration_is_dirty = false;
        tasks_with_unapplied_durations.delete(task_data);
        task_data.remainingSeconds = task_data.durationMinutes * 60;
        task_data.timerEndsAt = null;
        updateDisplay();
        start_pause_button.textContent = "Iniciar";
        saveTasks();
    });

    duration_input.addEventListener("input", () => {
        duration_is_dirty = duration_input.value !== String(task_data.durationMinutes);
        if (duration_is_dirty) {
            tasks_with_unapplied_durations.add(task_data);
        } else {
            tasks_with_unapplied_durations.delete(task_data);
        }
    });

    duration_input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
            event.preventDefault();
            if (!duration_input.reportValidity()) {
                return;
            }

            window.clearInterval(timer_interval);
            timer_interval = null;
            task_data.durationMinutes = Number(duration_input.value);
            task_data.remainingSeconds = task_data.durationMinutes * 60;
            task_data.timerEndsAt = null;
            duration_is_dirty = false;
            tasks_with_unapplied_durations.delete(task_data);
            updateDisplay();
            start_pause_button.textContent = "Iniciar";
            saveTasks();
            startTimer();
            duration_input.blur();
        }
    });

    timer_controls.append(
        duration_label,
        timer_display,
        start_pause_button,
        reset_button
    );

    const priority_controls = document.createElement("div");
    priority_controls.className = "priority-controls";

    const createLevelControl = (label_text, field_name) => {
        const label = document.createElement("label");
        label.className = "priority-label";
        label.append(document.createTextNode(`${label_text}: `));

        const select = createSelect(
            "priority-select",
            `${label_text} da tarefa: ${task_text}`,
            [
                ["high", "Alta"],
                ["medium", "Média"],
                ["low", "Baixa"]
            ],
            task_data[field_name]
        );
        select.addEventListener("change", refreshPendingState);

        label.appendChild(select);
        return { label, select };
    };

    const priority_control = createLevelControl("Prioridade", "priority");
    const urgency_control = createLevelControl("Urgência", "urgency");
    priority_controls.append(priority_control.label, urgency_control.label);

    const status_label = document.createElement("label");
    status_label.className = "status-label";
    status_label.append(document.createTextNode("Status: "));

    const status_select = createSelect(
        "status-select",
        `Status da tarefa: ${task_text}`,
        [
            ["todo", "A fazer"],
            ["in_progress", "Em andamento"],
            ["waiting", "Em espera"],
            ["completed", "Concluída"]
        ],
        task_data.status
    );
    status_select.addEventListener("change", refreshPendingState);
    status_label.appendChild(status_select);
    priority_controls.appendChild(status_label);

    // Alterações ficam em rascunho até clicar em Salvar; um clique aplica todas.
    const countPendingChanges = () => [
        task_description.value !== task_data.description,
        priority_control.select.value !== task_data.priority,
        urgency_control.select.value !== task_data.urgency,
        status_select.value !== task_data.status
    ].filter(Boolean).length;

    const pending_note = document.createElement("span");
    pending_note.className = "pending-note";
    pending_note.setAttribute("aria-live", "polite");

    function refreshPendingState() {
        const pending_count = countPendingChanges();
        const has_pending = pending_count > 0;
        // O risco e o leitor de tela seguem o status escolhido na hora,
        // mesmo antes de salvar; Cancelar desfaz.
        const draft_completed = status_select.value === "completed";
        taskspan.classList.toggle("completed", draft_completed);
        taskspan.setAttribute("aria-pressed", String(draft_completed));
        listitem.classList.toggle("has-pending", has_pending);
        save_button.disabled = !has_pending;
        cancel_button.disabled = !has_pending;
        save_button.textContent = pending_count > 1
            ? `Salvar tudo (${pending_count})`
            : "Salvar";
        pending_note.textContent = !has_pending
            ? ""
            : pending_count === 1
                ? "1 alteração não salva"
                : `${pending_count} alterações não salvas`;
        if (has_pending) {
            tasks_with_pending_changes.add(task_data);
        } else {
            tasks_with_pending_changes.delete(task_data);
            draft_origins.delete(task_data);
        }
    }

    const saveChanges = () => {
        const updates = {
            description: task_description.value,
            priority: priority_control.select.value,
            urgency: urgency_control.select.value,
            status: status_select.value,
            completed: status_select.value === "completed"
        };
        // Um campo mudado aqui mudou também em outro lugar desde que a pessoa
        // começou a editar: a versão de lá vira uma cópia "(conflito)".
        const origin = draft_origins.get(task_data) || task_data;
        const has_conflict = Object.keys(updates).some((field) =>
            updates[field] !== task_data[field] && origin[field] !== task_data[field]
        );
        const conflict_copies = has_conflict ? [tasksMerge.createConflictCopy(task_data)] : [];

        const should_pause_timer = updates.completed && timer_interval !== null;
        if (should_pause_timer) {
            updates.remainingSeconds = Math.max(
                0,
                Math.ceil((task_data.timerEndsAt - Date.now()) / 1000)
            );
            updates.timerEndsAt = null;
        }

        const tasks_to_save = tasks.map((task) =>
            task === task_data ? { ...task, ...updates } : task
        );
        if (!saveTasks([...tasks_to_save, ...conflict_copies])) {
            refreshPendingState();
            return;
        }

        Object.assign(task_data, updates);
        tasks.push(...conflict_copies);
        conflict_copies.forEach(renderTask);
        if (should_pause_timer) {
            window.clearInterval(timer_interval);
            timer_interval = null;
            start_pause_button.textContent = "Continuar";
            updateDisplay();
        }
        applyCompletedStyle();
        refreshPendingState();
        sortTasks();
    };

    const cancelChanges = () => {
        task_description.value = task_data.description;
        updateDescriptionCounter();
        priority_control.select.value = task_data.priority;
        urgency_control.select.value = task_data.urgency;
        status_select.value = task_data.status;
        refreshPendingState();
    };

    const cancel_button = createButton("Cancelar", "cancel-button", cancelChanges);
    const save_button = createButton("Salvar", "save-button", saveChanges);
    const task_actions = document.createElement("div");
    task_actions.className = "task-actions";
    task_actions.append(pending_note, cancel_button, save_button);

    task_header.append(taskspan, delete_button);
    const description_container = document.createElement("div");
    description_container.className = "description-container";
    description_container.append(task_description, description_counter);
    listitem.append(
        task_header,
        timer_controls,
        priority_controls,
        description_container,
        task_actions
    );
    refreshPendingState();
    task_elements.set(task_data, listitem);
    task_cleanups.set(task_data, () => window.clearInterval(timer_interval));
    task_controls.set(task_data, {
        description: task_description,
        priority: priority_control.select,
        urgency: urgency_control.select,
        status: status_select,
        durationMinutes: duration_input
    });
    input_tasklist.appendChild(listitem);

    if (task_data.timerEndsAt !== null) {
        if (task_data.remainingSeconds <= 0) {
            // Terminou com a página fechada: avisa depois de montar a lista toda.
            task_data.timerEndsAt = null;
            updateDisplay();
            saveTasks();
            timers_finished_while_away.push(task_text);
        } else {
            runTimer();
        }
    } else if (
        task_data.remainingSeconds > 0 &&
        task_data.remainingSeconds < task_data.durationMinutes * 60
    ) {
        start_pause_button.textContent = "Continuar";
    }
}

function removeTaskCard(task) {
    task_cleanups.get(task)();
    task_elements.get(task).remove();
    task_cleanups.delete(task);
    task_elements.delete(task);
    task_controls.delete(task);
    tasks_with_pending_changes.delete(task);
    tasks_with_unapplied_durations.delete(task);
    draft_origins.delete(task);
}

// Desmonta a lista atual (parando os timers) e monta de novo a partir de `tasks`.
function renderAllTasks() {
    [...task_elements.keys()].forEach(removeTaskCard);
    sortTasks();
    tasks.forEach(renderTask);
}

// O que está digitado ou escolhido no cartão e ainda não foi salvo, com o valor
// que estava salvo quando a pessoa começou a mudar cada campo.
function readDraft(task) {
    const origin = draft_origins.get(task) || task;
    return Object.entries(task_controls.get(task))
        .filter(([field, control]) => control.value !== String(task[field]))
        .map(([field, control]) => ({ field: field, value: control.value, origin: origin[field] }));
}

function restoreDraft(task, draft) {
    const controls = task_controls.get(task);
    // O que mudou em outro lugar para o mesmo valor não está mais pendente.
    const pending = draft.filter(({ field, value }) => value !== String(task[field]));
    pending.forEach(({ field, value }) => {
        const control = controls[field];
        control.value = value;
        control.dispatchEvent(new Event(control.tagName === "SELECT" ? "change" : "input"));
    });
    // Ao salvar, é por aqui que se vê se o campo mudou em outro lugar.
    draft_origins.set(task, {
        ...task,
        ...Object.fromEntries(pending.map(({ field, origin }) => [field, origin]))
    });
}

// As tarefas mudaram em outra aba ou em outro aparelho: troca só os cartões que
// mudaram e mantém o que estava sendo editado nesta aba.
function reloadTasks() {
    // O que não coube no navegador continua só nesta aba até conseguir gravar.
    if (has_unsaved_task_changes && !saveTasks()) {
        return;
    }
    const loaded_tasks = loadTasks();
    if (!loaded_tasks) {
        // Gravação estragada: vale a lista desta aba.
        saveTasks();
        return;
    }
    const old_tasks = new Map(tasks.map((task) => [task.id, task]));
    const new_tasks = loaded_tasks.map((task) => {
        const old_task = old_tasks.get(task.id);
        if (old_task && tasksDoc.isSameTask(old_task, task)) {
            return old_task;
        }
        if (old_task && old_task.timerEndsAt !== null && task.timerEndsAt === null && task.remainingSeconds === 0) {
            // Corria aqui também, e o outro aparelho viu o fim primeiro.
            timers_finished_while_away.push(task.text);
        }
        return task;
    });
    const unchanged_tasks = new Set(new_tasks);

    const focusable = "button, input, select, textarea, [tabindex]";
    const focused_element = document.activeElement;
    let focus = null;
    const drafts = new Map();
    tasks.filter((task) => !unchanged_tasks.has(task)).forEach((task) => {
        const card = task_elements.get(task);
        if (card.contains(focused_element)) {
            focus = {
                id: task.id,
                index: [...card.querySelectorAll(focusable)].indexOf(focused_element),
                start: focused_element.selectionStart,
                end: focused_element.selectionEnd
            };
        }
        const draft = readDraft(task);
        if (draft.length > 0) {
            drafts.set(task.id, { text: task.text, draft: draft });
        }
        removeTaskCard(task);
    });

    tasks.splice(0, tasks.length, ...new_tasks);
    tasks.filter((task) => !task_elements.has(task)).forEach((task) => {
        renderTask(task);
        if (drafts.has(task.id)) {
            restoreDraft(task, drafts.get(task.id).draft);
            drafts.delete(task.id);
        }
        if (focus && focus.id === task.id) {
            const control = task_elements.get(task).querySelectorAll(focusable)[focus.index];
            control.focus({ preventScroll: true });
            if (Number.isInteger(focus.start)) {
                control.setSelectionRange(focus.start, focus.end);
            }
        }
    });
    sortTasks({ preventScroll: true });

    // Sobraram só os rascunhos de tarefas que não existem mais.
    if (drafts.size > 0) {
        const names = [...drafts.values()].map(({ text }) => `"${text}"`).join(", ");
        window.setTimeout(() => {
            showAlert(`Tarefas excluídas em outra aba ou em outro aparelho: ${names}. As alterações não salvas delas foram descartadas.`);
        }, 0);
    }
}

// Troca o texto dos lembretes sem tirar o cursor da linha em que se digitava.
function showNotes(new_text) {
    const old_text = quick_notes.value;
    if (new_text === old_text) {
        return;
    }
    const old_lines = old_text.split("\n");
    const new_lines = new_text.split("\n");
    const positions = tasksMerge.matchLines(old_lines, new_lines);
    const movePosition = (position) => {
        const before = old_text.slice(0, position).split("\n");
        const old_index = before.length - 1;
        const old_column = before[old_index].length;
        // A linha do cursor; se ela mudou, a que ficou no lugar dela, contando
        // a partir da linha anterior que continua no texto.
        let kept_index = old_index;
        while (kept_index >= 0 && positions[kept_index] === -1) {
            kept_index -= 1;
        }
        const kept_position = kept_index === -1 ? -1 : positions[kept_index];
        const new_index = Math.min(kept_position + old_index - kept_index, new_lines.length - 1);
        const old_line = old_lines[old_index];
        const new_line = new_lines[new_index];
        let column = 0;
        while (column < old_column && column < new_line.length && old_line[column] === new_line[column]) {
            column += 1;
        }
        if (column < old_column) {
            // Mudou antes do cursor: conta a partir do fim da linha.
            column = Math.min(new_line.length, Math.max(column, old_column + new_line.length - old_line.length));
        }
        return new_lines.slice(0, new_index).reduce((total, line) => total + line.length + 1, column);
    };
    const { selectionStart, selectionEnd, scrollTop } = quick_notes;
    quick_notes.value = new_text;
    if (document.activeElement === quick_notes) {
        quick_notes.setSelectionRange(movePosition(selectionStart), movePosition(selectionEnd));
        quick_notes.scrollTop = scrollTop;
    }
}

function reloadNotes() {
    // Como nas tarefas: o que não coube é gravado junto com o que chegou.
    if (has_unsaved_notes) {
        saveNotes();
        return;
    }
    known_notes = loadNotes();
    showNotes(known_notes);
}

function reloadRecentNames() {
    // Fechada pela pessoa, a lista continua fechada; com o foco nela, só muda na
    // próxima vez que abrir.
    const can_show = !recent_panel.hidden || recent_names.length === 0;
    recent_names = loadRecentNames();
    if (can_show && !recent_panel.contains(document.activeElement)) {
        renderRecentPanel();
    }
}

renderAllTasks();
if (has_new_ids && window.localStorage.getItem(tasks_storage_key) === known_tasks_text) {
    // Tarefas de antes das contas acabaram de ganhar um id: grava já, para as
    // outras abas usarem o mesmo.
    saveTasks();
}
// Avisa só depois da lista aparecer na tela, num único aviso.
window.setTimeout(() => {
    notifyTimerFinished(timers_finished_while_away.splice(0));
}, 300);

input_element.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
        event.preventDefault();
        addTask();
    } else if (event.key === "Escape") {
        hideRecentPanel();
    } else if (event.key === "Tab") {
        // Fecha antes de o navegador mover o foco: assim ele vai para "Criar"
        // em vez de cair num botão da lista que some no mesmo instante.
        hideRecentPanel();
    } else if (event.key === "ArrowDown" && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
        // Seta para baixo entra na lista de recentes (com Shift ou Ctrl a seta
        // segue o uso normal no texto, como selecionar até o fim).
        renderRecentPanel();
        const first_name = recent_list.querySelector(".recent-name");
        if (!recent_panel.hidden && first_name) {
            event.preventDefault();
            first_name.focus();
        }
    }
});
add_task_button.addEventListener("click", addTask);
delete_all_button.addEventListener("click", deleteAllTasks);

// Histórico de recentes: abre ao clicar/focar no campo e filtra ao digitar.
input_element.addEventListener("focus", renderRecentPanel);
input_element.addEventListener("click", renderRecentPanel);
input_element.addEventListener("input", renderRecentPanel);
// A lista fecha quando o foco sai do campo e da própria lista; ir de um para
// o outro (pelas setas) não fecha.
input_element.addEventListener("blur", (event) => {
    if (!recent_panel.contains(event.relatedTarget)) {
        hideRecentPanel();
    }
});
recent_panel.addEventListener("focusout", (event) => {
    if (event.relatedTarget !== input_element && !recent_panel.contains(event.relatedTarget)) {
        hideRecentPanel();
    }
});
// Dentro da lista, as setas passam de um nome a outro (subir do primeiro
// volta ao campo) e Esc fecha a lista e volta ao campo.
recent_panel.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
        event.preventDefault();
        input_element.focus();
        hideRecentPanel();
        return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
        return;
    }
    event.preventDefault();
    const name_buttons = [...recent_list.querySelectorAll(".recent-name")];
    const item = event.target.closest(".recent-item");
    const index = item ? name_buttons.indexOf(item.querySelector(".recent-name")) : -1;
    const next = index + (event.key === "ArrowDown" ? 1 : -1);
    if (next < 0) {
        input_element.focus();
    } else if (next < name_buttons.length) {
        name_buttons[next].focus();
    }
});
// Clicar na lista não tira o foco do campo, para ela não fechar antes do clique.
recent_panel.addEventListener("mousedown", (event) => {
    event.preventDefault();
});

function hasUnsavedEdits() {
    return (
        tasks_with_pending_changes.size > 0 ||
        tasks_with_unapplied_durations.size > 0 ||
        has_unsaved_task_changes ||
        has_unsaved_notes
    );
}

// Avisa antes de sair da página se alguma tarefa tem alterações não salvas.
window.addEventListener("beforeunload", (event) => {
    if (hasUnsavedEdits()) {
        event.preventDefault();
        event.returnValue = "";
        waitForOtherTabs();
    }
});

// Mantém várias abas em sincronia: quando outra aba grava, esta recarrega
// os dados em vez de sobrescrevê-los no próximo salvamento.
window.addEventListener("storage", async (event) => {
    if (event.storageArea !== window.localStorage) {
        return;
    }
    if (catching_up) {
        await catchUp();
    }
    // Uma aba que ficou parada recebe os avisos em fila: basta o da última
    // gravação, que já traz tudo.
    if (event.key !== null && event.newValue !== window.localStorage.getItem(event.key)) {
        return;
    }
    if (event.key === quick_notes_storage_key || event.key === null) {
        reloadNotes();
    }
    if (event.key === recent_storage_key || event.key === null) {
        reloadRecentNames();
    }
    if (event.key === tasks_storage_key || event.key === null) {
        reloadTasks();
        // O aviso de timer já é dado pela aba que gravou.
        timers_finished_while_away.length = 0;
    }
});

// Usado pela sincronização (sync.js) e pelas configurações (settings.js).
window.tasksApp = {
    hasUnsavedEdits,
    askConfirm,
    catchUp,
    // Saindo da conta: o usuário já confirmou que quer descartar.
    discardEdits() {
        tasks_with_pending_changes.clear();
        tasks_with_unapplied_durations.clear();
        has_unsaved_task_changes = false;
        has_unsaved_notes = false;
    },
    // Tenta de novo o que não pôde ser gravado no navegador.
    saveAgain() {
        if (has_unsaved_task_changes) {
            saveTasks();
        }
        if (has_unsaved_notes) {
            saveNotes();
        }
        return !has_unsaved_task_changes && !has_unsaved_notes;
    },
    // Mostra na tela o que a sincronização acabou de gravar no navegador.
    reload() {
        reloadNotes();
        reloadRecentNames();
        reloadTasks();
        window.setTimeout(() => notifyTimerFinished(timers_finished_while_away.splice(0)), 0);
    },
    // Documento para exportar; um timer rodando vai pausado no tempo atual.
    exportDoc() {
        return tasksDoc.createDoc({
            tasks: tasks.map((task) => ({ ...task, timerEndsAt: null })),
            notes: quick_notes.value,
            recent: recent_names
        });
    },
    // Acrescenta um documento importado ao que já existe, sem substituir nada.
    // Devolve quantas tarefas entraram.
    importDoc(doc) {
        const known_ids = new Set(tasks.map((task) => task.id));
        const new_tasks = doc.tasks
            .filter((task) => !known_ids.has(task.id))
            .map((task) => tasksDoc.readTask(task));
        // Grava tudo antes de mostrar: desenhar milhares de cartões leva segundos,
        // e outra aba pode gravar nesse meio-tempo.
        tasks.push(...new_tasks);
        saveTasks();
        if (doc.notes.trim() !== "" && !quick_notes.value.includes(doc.notes)) {
            quick_notes.value = quick_notes.value.trim() === ""
                ? doc.notes
                : `${quick_notes.value}\n\n${doc.notes}`;
            saveNotes();
        }
        recent_names = [...new Set([...recent_names, ...doc.recent])].slice(0, tasksDoc.recentLimit);
        saveRecentNames();
        new_tasks.forEach(renderTask);
        sortTasks();
        return new_tasks.length;
    }
};
