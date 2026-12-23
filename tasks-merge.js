// Junta a cópia deste navegador com a do servidor quando as duas mudaram.
// `base` é o último documento que as duas tinham em comum. Sem ele (null), não
// dá para saber o que foi excluído, então nada é excluído.
(function () {
    "use strict";

    const is_node = typeof module === "object" && module.exports;
    const tasksDoc = is_node ? require("./tasks-doc.js") : window.tasksDoc;

    const content_fields = ["text", "description", "status", "priority", "urgency"];
    const timer_fields = ["durationMinutes", "remainingSeconds", "timerEndsAt"];
    // Limite do trabalho de comparar dois textos linha a linha (umas 2000 linhas
    // mudadas de cada lado). Acima dele, o trecho conta como todo trocado.
    const max_line_comparisons = 4000000;

    function hasSameFields(first_task, second_task, fields) {
        return fields.every((field) => first_task[field] === second_task[field]);
    }

    // Parado em zero: só fica assim o timer que terminou sozinho.
    function hasTimerEnded(task) {
        return task.timerEndsAt === null && task.remainingSeconds === 0;
    }

    // Guarda a versão da tarefa que perdeu a vez, para a pessoa escolher.
    function createConflictCopy(task) {
        return {
            ...task,
            id: tasksDoc.createId(),
            text: `${task.text} (conflito)`,
            remainingSeconds: task.durationMinutes * 60,
            timerEndsAt: null
        };
    }

    // Campo mudado de um lado só: vale a mudança. Mudado nos dois: fica o do
    // servidor, e a versão daqui vira uma cópia "(conflito)", para nada se
    // perder. O timer não gera cópia: no conflito fica o do servidor, a não ser
    // que lá ele só tenha terminado e aqui alguém tenha mexido nele.
    function mergeTask(base_task, local_task, remote_task, remote_tasks) {
        const merged_task = { ...remote_task };
        let has_conflict = false;
        content_fields.forEach((field) => {
            const changed_here = !base_task || local_task[field] !== base_task[field];
            const changed_there = !base_task || remote_task[field] !== base_task[field];
            if (local_task[field] === remote_task[field] || !changed_here) {
                return;
            }
            if (changed_there) {
                has_conflict = true;
            } else {
                merged_task[field] = local_task[field];
            }
        });
        const isTimerChanged = (task) => base_task && !hasSameFields(task, base_task, timer_fields);
        if (isTimerChanged(local_task) && (!isTimerChanged(remote_task) || hasTimerEnded(remote_task))) {
            timer_fields.forEach((field) => {
                merged_task[field] = local_task[field];
            });
        }
        if (!has_conflict) {
            return [merged_task];
        }
        const conflict_copy = createConflictCopy(local_task);
        // Outro aparelho com a mesma versão pode já ter feito a cópia.
        const has_copy = remote_tasks.some((task) => hasSameFields(task, conflict_copy, content_fields));
        return has_copy ? [merged_task] : [merged_task, conflict_copy];
    }

    function mergeTasks(base_tasks, local_tasks, remote_tasks) {
        const byId = (tasks) => new Map(tasks.map((task) => [task.id, task]));
        const base_by_id = byId(base_tasks);
        const local_by_id = byId(local_tasks);
        const remote_by_id = byId(remote_tasks);
        // Uma tarefa excluída de um lado sai, a não ser que o outro lado a tenha
        // criado ou mudado (só mexer no timer não conta).
        const shouldKeep = (task) => {
            const base_task = base_by_id.get(task.id);
            return !base_task || !hasSameFields(task, base_task, content_fields);
        };
        return [
            ...remote_tasks.flatMap((remote_task) => {
                const local_task = local_by_id.get(remote_task.id);
                if (local_task) {
                    return mergeTask(base_by_id.get(remote_task.id), local_task, remote_task, remote_tasks);
                }
                return shouldKeep(remote_task) ? [remote_task] : [];
            }),
            ...local_tasks.filter((task) => !remote_by_id.has(task.id) && shouldKeep(task))
        ];
    }

    // Para cada linha de `old_lines`, a posição em que ela continua em
    // `new_lines`, ou -1 se saiu (a maior sequência de linhas em comum).
    function matchLines(old_lines, new_lines) {
        const positions = new Array(old_lines.length).fill(-1);
        let start = 0;
        let old_end = old_lines.length;
        let new_end = new_lines.length;
        // O começo e o fim iguais não precisam ser comparados com o resto.
        while (start < old_end && start < new_end && old_lines[start] === new_lines[start]) {
            positions[start] = start;
            start += 1;
        }
        while (old_end > start && new_end > start && old_lines[old_end - 1] === new_lines[new_end - 1]) {
            old_end -= 1;
            new_end -= 1;
            positions[old_end] = new_end;
        }
        const row = new_end - start + 1;
        if ((old_end - start + 1) * row > max_line_comparisons) {
            return positions;
        }
        // lengths: quantas linhas ainda dá para casar a partir de cada par.
        const lengths = new Uint16Array((old_end - start + 1) * row);
        const cell = (old_index, new_index) => (old_index - start) * row + new_index - start;
        for (let old_index = old_end - 1; old_index >= start; old_index -= 1) {
            for (let new_index = new_end - 1; new_index >= start; new_index -= 1) {
                lengths[cell(old_index, new_index)] = old_lines[old_index] === new_lines[new_index]
                    ? lengths[cell(old_index + 1, new_index + 1)] + 1
                    : Math.max(lengths[cell(old_index + 1, new_index)], lengths[cell(old_index, new_index + 1)]);
            }
        }
        let old_index = start;
        let new_index = start;
        while (old_index < old_end && new_index < new_end) {
            if (old_lines[old_index] === new_lines[new_index]) {
                positions[old_index] = new_index;
                old_index += 1;
                new_index += 1;
            } else if (lengths[cell(old_index + 1, new_index)] >= lengths[cell(old_index, new_index + 1)]) {
                old_index += 1;
            } else {
                new_index += 1;
            }
        }
        return positions;
    }

    // O que mudou de `base` para `lines`: que linhas continuam e quais entraram
    // antes de cada uma (a última posição é o fim do texto). Linhas novas no
    // lugar de outras contam como entrando antes da primeira que saiu.
    function findChanges(base, lines) {
        const positions = matchLines(base, lines);
        const added = Array.from({ length: base.length + 1 }, () => []);
        let added_at = 0;
        let next = 0;
        [...positions, lines.length].forEach((position, index) => {
            if (position !== -1) {
                added[added_at] = lines.slice(next, position);
                added_at = index + 1;
                next = position + 1;
            }
        });
        return { added: added, isKept: (index) => positions[index] !== -1 };
    }

    // Linhas que entraram no mesmo lugar dos dois lados: ficam as duas partes, a
    // não ser que uma já contenha a outra.
    function joinAdded(first, second) {
        const contains = (lines, part) =>
            part.length === 0 || `\n${lines.join("\n")}\n`.includes(`\n${part.join("\n")}\n`);
        if (contains(first, second)) {
            return first;
        }
        return contains(second, first) ? second : [...first, ...second];
    }

    // Lembretes mudados nos dois lados: entra toda linha nova dos dois e sai toda
    // linha apagada em um deles. A mesma linha mudada nos dois fica nas duas
    // versões. Sem base (null), o que os dois têm em comum faz o papel dela.
    function mergeNotes(base_notes, local_notes, remote_notes) {
        const splitLines = (text) => (text === "" ? [] : text.split("\n"));
        const local = splitLines(local_notes);
        const remote = splitLines(remote_notes);
        let base;
        if (base_notes === null) {
            const positions = matchLines(local, remote);
            base = local.filter((line, index) => positions[index] !== -1);
        } else {
            base = splitLines(base_notes);
        }
        const here = findChanges(base, local);
        const there = findChanges(base, remote);
        const merged = [];
        for (let index = 0; index <= base.length; index += 1) {
            merged.push(...joinAdded(there.added[index], here.added[index]));
            if (index < base.length && here.isKept(index) && there.isKept(index)) {
                merged.push(base[index]);
            }
        }
        return merged.join("\n");
    }

    function mergeRecent(base_names, local_names, remote_names) {
        const wasRemoved = (name) =>
            base_names.includes(name) && !(local_names.includes(name) && remote_names.includes(name));
        return [...new Set([...local_names, ...remote_names])].filter((name) => !wasRemoved(name));
    }

    // Só um lado mudou: vale ele. Os dois mudaram: junta.
    function mergeValue(base, local, remote, mergeBoth) {
        if (tasksDoc.isSameDoc(local, remote) || tasksDoc.isSameDoc(local, base)) {
            return remote;
        }
        return tasksDoc.isSameDoc(remote, base) ? local : mergeBoth(base, local, remote);
    }

    function mergeDocs(base_doc, local_doc, remote_doc) {
        const base = base_doc || tasksDoc.createDoc({});
        return tasksDoc.createDoc({
            theme: mergeValue(base.theme, local_doc.theme, remote_doc.theme, () => remote_doc.theme),
            tasks: mergeTasks(base.tasks, local_doc.tasks, remote_doc.tasks),
            notes: mergeNotes(base_doc && base.notes, local_doc.notes, remote_doc.notes),
            recent: mergeValue(base.recent, local_doc.recent, remote_doc.recent, mergeRecent)
        });
    }

    const tasksMerge = { mergeDocs, mergeNotes, matchLines, createConflictCopy };
    if (is_node) {
        module.exports = tasksMerge;
    } else {
        window.tasksMerge = tasksMerge;
    }
})();
