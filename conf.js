const input_element = document.getElementById("input");
const input_tasklist = document.getElementById("tasklist");
const quick_notes = document.getElementById("quicknotes");
const quick_notes_storage_key = "checklist.quickNotes";
const tasks_storage_key = "checklist.tasks.v1";

function loadTasks() {
    try {
        const saved_tasks = window.localStorage.getItem(tasks_storage_key);
        if (!saved_tasks) {
            return [];
        }

        const parsed_tasks = JSON.parse(saved_tasks);
        if (!Array.isArray(parsed_tasks)) {
            throw new TypeError("Os dados salvos das tarefas não são uma lista.");
        }

        return parsed_tasks
            .filter((task) => {
                const is_valid = task && typeof task.text === "string" && task.text.trim() !== "";
                if (!is_valid) {
                    console.error("Uma tarefa salva tem formato inválido e foi ignorada.", task);
                }
                return is_valid;
            })
            .map((task) => {
                const duration_minutes =
                    Number.isInteger(task.durationMinutes) &&
                    task.durationMinutes >= 1 &&
                    task.durationMinutes <= 1440
                        ? task.durationMinutes
                        : 25;
                const ends_at = Number.isFinite(task.timerEndsAt)
                    ? task.timerEndsAt
                    : null;
                const remaining_seconds = Number.isFinite(task.remainingSeconds)
                    ? Math.max(0, Math.min(task.remainingSeconds, duration_minutes * 60))
                    : duration_minutes * 60;

                return {
                    text: task.text,
                    description: typeof task.description === "string" ? task.description : "",
                    completed: task.completed === true,
                    durationMinutes: duration_minutes,
                    remainingSeconds: ends_at === null
                        ? remaining_seconds
                        : Math.max(0, Math.ceil((ends_at - Date.now()) / 1000)),
                    timerEndsAt: ends_at
                };
            });
    } catch (error) {
        console.error("Não foi possível carregar as tarefas salvas.", error);
        return [];
    }
}

const tasks = loadTasks();

function saveTasks() {
    try {
        window.localStorage.setItem(tasks_storage_key, JSON.stringify(tasks));
    } catch (error) {
        console.error("Não foi possível salvar as tarefas.", error);
    }
}

try {
    quick_notes.value = window.localStorage.getItem(quick_notes_storage_key) || "";
} catch (error) {
    console.error("Não foi possível carregar os lembretes salvos.", error);
}

quick_notes.addEventListener("input", () => {
    try {
        window.localStorage.setItem(quick_notes_storage_key, quick_notes.value);
    } catch (error) {
        console.error("Não foi possível salvar os lembretes.", error);
    }
});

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

function formatTime(seconds) {
    const minutes = Math.floor(seconds / 60);
    const remaining_seconds = seconds % 60;
    return `${String(minutes).padStart(2, "0")}:${String(remaining_seconds).padStart(2, "0")}`;
}

function notifyTimerFinished(task_text) {
    if ("Notification" in window && Notification.permission === "granted") {
        try {
            new Notification(`Timer concluído: ${task_text}`, {
                body: "O tempo desta tarefa acabou."
            });
            return;
        } catch (error) {
            console.error("Não foi possível exibir a notificação do timer.", error);
        }
    }
    alert(`O tempo da tarefa "${task_text}" acabou.`);
}

function addTask() {
    const task_text = input_element.value.trim();
    if (task_text === "") {
        alert("Informe um nome para a tarefa.");
        input_element.focus();
        return;
    }

    const task_data = {
        text: task_text,
        description: "",
        completed: false,
        durationMinutes: 25,
        remainingSeconds: 25 * 60,
        timerEndsAt: null
    };
    tasks.push(task_data);
    renderTask(task_data);
    saveTasks();
    input_element.value = "";
    input_element.focus();
}

function renderTask(task_data) {
    const task_text = task_data.text;
    const listitem = document.createElement("li");
    const task_header = document.createElement("div");
    task_header.className = "task-header";

    const taskspan = document.createElement("span");
    taskspan.textContent = task_text;
    taskspan.tabIndex = 0;
    taskspan.setAttribute("role", "button");
    taskspan.setAttribute("aria-label", `Marcar tarefa como concluída: ${task_text}`);
    taskspan.classList.toggle("completed", task_data.completed);
    taskspan.setAttribute("aria-pressed", String(task_data.completed));

    const toggleCompleted = () => {
        task_data.completed = !task_data.completed;
        taskspan.classList.toggle("completed", task_data.completed);
        taskspan.setAttribute("aria-pressed", String(task_data.completed));
        saveTasks();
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
    task_description.rows = 2;
    task_description.maxLength = 240;
    task_description.placeholder = "Descrição breve (opcional)";
    task_description.value = task_data.description;
    task_description.setAttribute("aria-label", `Descrição da tarefa: ${task_text}`);
    task_description.addEventListener("input", () => {
        task_data.description = task_description.value;
        saveTasks();
    });
    task_description.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            task_description.blur();
        }
    });

    const delete_button = createButton("Excluir", "delete-button", () => {
        window.clearInterval(timer_interval);
        listitem.remove();
        const task_index = tasks.indexOf(task_data);
        if (task_index !== -1) {
            tasks.splice(task_index, 1);
        }
        saveTasks();
    });

    const timer_controls = document.createElement("div");
    timer_controls.className = "timer-controls";

    const duration_label = document.createElement("label");
    duration_label.className = "duration-label";
    duration_label.textContent = "Minutos (Enter):";

    const duration_input = document.createElement("input");
    duration_input.type = "number";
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

    const startTimer = () => {
        if (timer_interval !== null) {
            window.clearInterval(timer_interval);
            timer_interval = null;
            task_data.remainingSeconds = Math.max(
                0,
                Math.ceil((task_data.timerEndsAt - Date.now()) / 1000)
            );
            task_data.timerEndsAt = null;
            start_pause_button.textContent = "Continuar";
            updateDisplay();
            saveTasks();
            return;
        }

        if (!duration_input.reportValidity()) {
            return;
        }
        if (duration_is_dirty) {
            alert("Pressione Enter no campo de minutos para aplicar o novo tempo.");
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

    const reset_button = createButton("reset", "timer-button", () => {
        window.clearInterval(timer_interval);
        timer_interval = null;
        duration_input.value = String(task_data.durationMinutes);
        duration_is_dirty = false;
        task_data.remainingSeconds = task_data.durationMinutes * 60;
        task_data.timerEndsAt = null;
        updateDisplay();
        start_pause_button.textContent = "Iniciar";
        saveTasks();
    });

    duration_input.addEventListener("input", () => {
        duration_is_dirty = true;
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

    const placeholder_buttons = document.createElement("div");
    placeholder_buttons.className = "placeholder-actions";
    for (let index = 1; index <= 5; index += 1) {
        const button = createButton(String(index), "placeholder-button");
        button.setAttribute("aria-label", `Botão sem função ${index}`);
        button.title = `Botão sem função ${index}`;
        placeholder_buttons.appendChild(button);
    }

    task_header.append(taskspan, delete_button);
    listitem.append(task_header, task_description, timer_controls, placeholder_buttons);
    input_tasklist.appendChild(listitem);

    if (task_data.timerEndsAt !== null) {
        if (task_data.remainingSeconds <= 0) {
            task_data.timerEndsAt = null;
            updateDisplay();
            saveTasks();
            notifyTimerFinished(task_text);
        } else {
            runTimer();
        }
    }
}

tasks.forEach(renderTask);

input_element.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
        event.preventDefault();
        addTask();
    }
});
