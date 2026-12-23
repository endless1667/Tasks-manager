// Formato dos dados: o que é uma tarefa válida e como tarefas, lembretes,
// histórico e tema viram um documento só, que é o que vai para o servidor.
// Este arquivo roda no navegador e também no servidor, para os dois usarem
// as mesmas regras.
(function () {
    "use strict";

    // Nomes dos dados no armazenamento do navegador.
    const storage_keys = {
        tasks: "checklist.tasks.v1",
        notes: "checklist.quickNotes",
        recent: "checklist.recentTasks"
    };
    const schema_version = 1;
    const statuses = ["todo", "in_progress", "waiting", "completed"];
    const levels = ["low", "medium", "high"];
    const themes = ["escuro", "claro", "cinza"];
    const recent_limit = 10;
    const id_pattern = /^[A-Za-z0-9_-]{8,64}$/;
    // Maior data que o JavaScript aceita.
    const max_timestamp = 8.64e15;

    function createId() {
        const bytes = new Uint8Array(16);
        globalThis.crypto.getRandomValues(bytes);
        return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    }

    function isValidId(id) {
        return typeof id === "string" && id_pattern.test(id);
    }

    // Lê uma tarefa guardada, corrigindo campos estranhos. Sem nome não é
    // tarefa: devolve null.
    function readTask(task, now = Date.now()) {
        if (!task || typeof task.text !== "string" || task.text.trim() === "") {
            return null;
        }
        const duration_minutes =
            Number.isInteger(task.durationMinutes) &&
            task.durationMinutes >= 1 &&
            task.durationMinutes <= 1440
                ? task.durationMinutes
                : 25;
        const ends_at =
            Number.isFinite(task.timerEndsAt) && Math.abs(task.timerEndsAt) <= max_timestamp
                ? Math.round(task.timerEndsAt)
                : null;
        const remaining_seconds = Number.isFinite(task.remainingSeconds)
            ? Math.max(0, Math.min(Math.ceil(task.remainingSeconds), duration_minutes * 60))
            : duration_minutes * 60;
        const status = statuses.includes(task.status)
            ? task.status
            : task.completed === true
                ? "completed"
                : "todo";

        return {
            // O id acompanha a tarefa em todos os aparelhos; tarefas de antes
            // das contas ganham o delas aqui.
            id: isValidId(task.id) ? task.id : createId(),
            text: task.text,
            description: typeof task.description === "string" ? task.description : "",
            completed: status === "completed",
            status: status,
            priority: levels.includes(task.priority) ? task.priority : "medium",
            urgency: levels.includes(task.urgency) ? task.urgency : "medium",
            durationMinutes: duration_minutes,
            remainingSeconds: ends_at === null
                ? remaining_seconds
                : Math.max(0, Math.ceil((ends_at - now) / 1000)),
            timerEndsAt: ends_at
        };
    }

    // A tarefa sem o que muda sozinho: com o timer correndo, o tempo restante
    // sai do horário do fim, então não conta como alteração.
    function canonicalTask(task) {
        return {
            id: task.id,
            text: task.text,
            description: task.description,
            status: task.status,
            priority: task.priority,
            urgency: task.urgency,
            durationMinutes: task.durationMinutes,
            remainingSeconds: task.timerEndsAt === null
                ? task.remainingSeconds
                : task.durationMinutes * 60,
            timerEndsAt: task.timerEndsAt
        };
    }

    function isSameTask(first_task, second_task) {
        return JSON.stringify(canonicalTask(first_task)) === JSON.stringify(canonicalTask(second_task));
    }

    // Monta o documento a partir de qualquer coisa, descartando o que não for
    // válido. Um documento já válido sai igual ao que entrou; é assim que o
    // servidor confere o que recebe (isValidDoc).
    function createDoc(source) {
        const { tasks, notes, recent, theme } = source && typeof source === "object" ? source : {};
        const used_ids = new Set();
        const doc_tasks = (Array.isArray(tasks) ? tasks : [])
            .map((task) => readTask(task))
            .filter(Boolean)
            .map((task) => {
                const id = used_ids.has(task.id) ? createId() : task.id;
                used_ids.add(id);
                return canonicalTask({ ...task, id: id });
            });
        return {
            schema: schema_version,
            theme: themes.includes(theme) ? theme : null,
            tasks: doc_tasks,
            notes: typeof notes === "string" ? notes : "",
            recent: (Array.isArray(recent) ? recent : [])
                .filter((name) => typeof name === "string" && name.trim() !== "")
                .slice(0, recent_limit)
        };
    }

    function isValidDoc(doc) {
        return JSON.stringify(createDoc(doc)) === JSON.stringify(doc);
    }

    function isSameDoc(first_doc, second_doc) {
        return JSON.stringify(first_doc) === JSON.stringify(second_doc);
    }

    const tasksDoc = {
        storageKeys: storage_keys,
        recentLimit: recent_limit,
        createId,
        isValidId,
        readTask,
        isSameTask,
        createDoc,
        isValidDoc,
        isSameDoc
    };
    if (typeof module === "object" && module.exports) {
        module.exports = tasksDoc;
    } else {
        window.tasksDoc = tasksDoc;
    }
})();
