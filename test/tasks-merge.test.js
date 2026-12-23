"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tasksDoc = require("../tasks-doc.js");
const { mergeDocs } = require("../tasks-merge.js");

const createDoc = (source) => tasksDoc.createDoc(source);
const task = (id, fields = {}) => ({ id: `tarefa-${id}`, text: `Tarefa ${id}`, ...fields });
const names = (doc) => doc.tasks.map(({ text }) => text);

test("só um lado mudou: vale ele", () => {
    const base = createDoc({ tasks: [task(1), task(2)], notes: "a", recent: ["x"], theme: "escuro" });
    const changed = createDoc({ tasks: [task(1, { status: "completed" }), task(3)], notes: "b", recent: ["y", "x"], theme: "claro" });
    assert.deepEqual(mergeDocs(base, base, changed), changed);
    assert.deepEqual(mergeDocs(base, changed, base), changed);
    assert.deepEqual(mergeDocs(base, changed, changed), changed);
});

test("mudanças em tarefas e campos diferentes entram todas", () => {
    const base = createDoc({ tasks: [task(1), task(2), task(3)] });
    const local = createDoc({ tasks: [task(1, { priority: "high" }), task(2), task(4)] });
    const remote = createDoc({ tasks: [task(1, { description: "nova" }), task(2, { status: "waiting" }), task(3), task(5)] });
    const merged = mergeDocs(base, local, remote);
    assert.deepEqual(names(merged).sort(), ["Tarefa 1", "Tarefa 2", "Tarefa 4", "Tarefa 5"]);
    const [first, second] = merged.tasks;
    assert.deepEqual([first.priority, first.description, second.status], ["high", "nova", "waiting"]);
});

test("cada informação de uma tarefa mudada só de um lado entra", () => {
    const base = createDoc({ tasks: [task(1)] });
    const changes = { text: "Outro nome", description: "nova", status: "waiting", priority: "high", urgency: "low", durationMinutes: 40 };
    for (const [field, value] of Object.entries(changes)) {
        const changed_there = field === "description" ? { priority: "low" } : { description: "de lá" };
        const local = createDoc({ tasks: [task(1, { [field]: value })] });
        const remote = createDoc({ tasks: [task(1, changed_there)] });
        const { tasks } = mergeDocs(base, local, remote);
        assert.deepEqual(tasks, [{ ...local.tasks[0], ...changed_there }], field);
    }
});

test("o mesmo campo mudado nos dois lados: fica o do servidor, e o daqui vira cópia", () => {
    const base = createDoc({ tasks: [task(1)] });
    const local = createDoc({ tasks: [task(1, { description: "daqui", timerEndsAt: 5000 })] });
    const remote = createDoc({ tasks: [task(1, { description: "de lá" })] });
    const { tasks } = mergeDocs(base, local, remote);
    assert.deepEqual(tasks.map(({ text, description }) => [text, description]), [
        ["Tarefa 1", "de lá"],
        ["Tarefa 1 (conflito)", "daqui"]
    ]);
    assert.notEqual(tasks[0].id, tasks[1].id);
    assert.equal(tasks[1].timerEndsAt, null, "a cópia não leva o timer rodando");
});

test("conflito: a cópia não se repete se outro aparelho com a mesma versão já a criou", () => {
    const device = createDoc({ tasks: [task(1, { description: "daqui" })] });
    const server = createDoc({ tasks: [task(1, { description: "de lá" })] });
    const merged = mergeDocs(null, device, server);
    assert.equal(merged.tasks.length, 2);
    assert.deepEqual(mergeDocs(null, device, merged), merged);
});

test("o timer não gera conflito: fica o do servidor, a não ser que lá ele só tenha terminado", () => {
    const base = createDoc({ tasks: [task(1)] });
    const local = createDoc({ tasks: [task(1, { timerEndsAt: 5000 })] });
    const paused = createDoc({ tasks: [task(1, { remainingSeconds: 60 })] });
    const ended = createDoc({ tasks: [task(1, { remainingSeconds: 0 })] });
    assert.deepEqual(mergeDocs(base, local, paused), paused);
    assert.deepEqual(mergeDocs(base, local, base), local);
    assert.deepEqual(mergeDocs(base, local, ended), local);
    assert.deepEqual(mergeDocs(base, base, ended), ended);
});

test("excluir de um lado vale, a não ser que o outro tenha mudado a tarefa", () => {
    const base = createDoc({ tasks: [task(1), task(2), task(3)] });
    const empty = createDoc({});
    const edited = createDoc({ tasks: [task(1, { priority: "low" }), task(2, { timerEndsAt: 5000 }), task(3)] });
    assert.deepEqual(names(mergeDocs(base, empty, edited)), ["Tarefa 1"]);
    assert.deepEqual(names(mergeDocs(base, edited, empty)), ["Tarefa 1"]);
});

test("sem versão em comum, nada é excluído nem trocado em silêncio", () => {
    const local = createDoc({ tasks: [task(1), task(2, { priority: "high" })], notes: "daqui", recent: ["a"], theme: "claro" });
    const remote = createDoc({ tasks: [task(2), task(3)], notes: "de lá", recent: ["b"], theme: "cinza" });
    const merged = mergeDocs(null, local, remote);
    assert.deepEqual(names(merged), ["Tarefa 2", "Tarefa 2 (conflito)", "Tarefa 3", "Tarefa 1"]);
    assert.equal(merged.notes, "de lá\ndaqui");
    assert.deepEqual(merged.recent, ["a", "b"]);
    assert.equal(merged.theme, "cinza");
    assert.deepEqual(mergeDocs(null, createDoc({}), remote), remote);
    assert.deepEqual(mergeDocs(null, local, createDoc({})), local);
});

test("lembretes: trechos diferentes entram os dois; no mesmo trecho ficam as duas versões", () => {
    const mergeNotes = (base, local, remote) =>
        mergeDocs(createDoc({ notes: base }), createDoc({ notes: local }), createDoc({ notes: remote })).notes;
    assert.equal(mergeNotes("a\nb\nc", "A\nb\nc", "a\nb\nC"), "A\nb\nC");
    assert.equal(mergeNotes("a\nb\nc", "a\nb\nC", "A\nb\nc"), "A\nb\nC");
    assert.equal(mergeNotes("a", "a\nb", "a\nc"), "a\nc\nb");
    assert.equal(mergeNotes("a\nb\nc", "b\nc", "a\nb"), "b");
    assert.equal(mergeNotes("a\nb\nc", "a\nb1\nc", "a\nb2\nc"), "a\nb2\nb1\nc");
    assert.equal(mergeNotes("", "x", "y"), "y\nx");
    assert.equal(mergeNotes("", "x", "x\ny"), "x\ny", "a linha igual entra uma vez");
    assert.equal(
        mergeNotes("pão\nleite\ncafé\narroz", "pão integral\nleite\ncafé\narroz branco", "pão\nleite\narroz"),
        "pão integral\nleite\narroz branco",
        "duas pontas mudadas aqui, uma linha do meio apagada lá"
    );
    assert.equal(
        mergeNotes("Semana\n", "Semana\nTerça\n- reunião\n- banco", "Semana\nSegunda\n- reunião\n- mercado"),
        "Semana\nSegunda\n- reunião\n- mercado\nTerça\n- reunião\n- banco",
        "um bloco novo de cada lado, com uma linha igual"
    );
    const big = (word) => Array.from({ length: 60000 }, (_, index) => `${word} ${index}`).join("\n");
    assert.equal(mergeNotes(big("antes"), big("daqui"), big("de lá")), `${big("de lá")}\n${big("daqui")}`);
});

test("histórico: soma os nomes novos e respeita os removidos", () => {
    const merged = mergeDocs(
        createDoc({ recent: ["a", "b", "c"] }),
        createDoc({ recent: ["novo", "a", "b"] }),
        createDoc({ recent: ["outro", "b", "c"] })
    );
    assert.deepEqual(merged.recent, ["novo", "b", "outro"]);
});

// Sorteia edições dos dois lados e confere o que nunca pode falhar.
test("sorteio: nenhuma edição se perde e o resultado é sempre válido", () => {
    let seed = 42;
    const random = (max) => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return Math.floor((seed / 2147483648) * max);
    };
    const pick = (list) => list[random(list.length)];
    let counter = 0;
    const edit = (doc) => {
        const tasks = doc.tasks.map((item) => ({ ...item }));
        for (let step = random(5); step > 0; step -= 1) {
            const action = random(4);
            if (action === 0) {
                counter += 1;
                tasks.push(createDoc({ tasks: [task(`n${counter}`)] }).tasks[0]);
            } else if (tasks.length > 0 && action === 1) {
                tasks.splice(random(tasks.length), 1);
            } else if (tasks.length > 0) {
                counter += 1;
                Object.assign(pick(tasks), pick([
                    { description: `texto ${counter}` },
                    { priority: pick(["low", "medium", "high"]) },
                    { status: pick(["todo", "waiting", "completed"]) }
                ]));
            }
        }
        const lines = doc.notes.split("\n");
        for (let step = random(3); step > 0; step -= 1) {
            counter += 1;
            lines.splice(random(lines.length + 1), random(2), `linha ${counter}`);
        }
        return createDoc({ ...doc, tasks: tasks, notes: lines.join("\n") });
    };

    for (let round = 0; round < 3000; round += 1) {
        const base = createDoc({
            tasks: Array.from({ length: random(6) }, (_, index) => task(index)),
            notes: Array.from({ length: random(6) }, (_, index) => `base ${index}`).join("\n")
        });
        const local = edit(base);
        const remote = edit(base);
        for (const known_base of [base, null]) {
            const merged = mergeDocs(known_base, local, remote);
            assert.ok(tasksDoc.isValidDoc(merged));
            const all_text = JSON.stringify(merged.tasks);
            for (const side of [local, remote]) {
                const base_tasks = new Map(base.tasks.map((item) => [item.id, item]));
                for (const item of side.tasks) {
                    const base_task = base_tasks.get(item.id);
                    if (item.description && (!base_task || base_task.description !== item.description)) {
                        assert.ok(all_text.includes(item.description), `descrição perdida na rodada ${round}`);
                    }
                    if (!base_task || !known_base) {
                        assert.ok(merged.tasks.some(({ id }) => id === item.id), `tarefa perdida na rodada ${round}`);
                    }
                }
                const base_lines = base.notes.split("\n");
                const side_lines = side.notes.split("\n").filter(Boolean);
                const merged_lines = merged.notes.split("\n").filter(Boolean);
                for (const line of side_lines) {
                    if (!known_base || !base_lines.includes(line)) {
                        assert.ok(merged_lines.includes(line), `linha perdida na rodada ${round}`);
                    }
                }
                for (const line of known_base ? merged_lines : []) {
                    assert.ok(side_lines.includes(line) || !base_lines.includes(line), `linha apagada voltou na rodada ${round}`);
                }
                assert.equal(new Set(merged_lines).size, merged_lines.length, `linha repetida na rodada ${round}`);
                assert.deepEqual(
                    merged_lines.filter((line) => side_lines.includes(line)),
                    side_lines.filter((line) => merged_lines.includes(line)),
                    `linhas fora de ordem na rodada ${round}`
                );
            }
        }
    }
});
