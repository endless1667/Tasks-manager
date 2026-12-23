"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tasksDoc = require("../tasks-doc.js");

test("corrige campos estranhos e recusa o que não é tarefa", () => {
    assert.equal(tasksDoc.readTask(null), null);
    assert.equal(tasksDoc.readTask({ text: "   " }), null);
    const task = tasksDoc.readTask({ text: "Comprar", completed: true, priority: "x", durationMinutes: 0, description: 5 });
    assert.match(task.id, /^[0-9a-f]{32}$/);
    assert.deepEqual({ ...task, id: "" }, {
        id: "",
        text: "Comprar",
        description: "",
        completed: true,
        status: "completed",
        priority: "medium",
        urgency: "medium",
        durationMinutes: 25,
        remainingSeconds: 1500,
        timerEndsAt: null
    });
});

test("com o timer rodando, o tempo restante vem do horário do fim e não conta como mudança", () => {
    const saved = { id: "tarefa-1", text: "Timer", durationMinutes: 10, remainingSeconds: 600, timerEndsAt: 100000 };
    const first = tasksDoc.readTask(saved, 40000);
    const second = tasksDoc.readTask(saved, 70000);
    assert.equal(first.remainingSeconds, 60);
    assert.equal(second.remainingSeconds, 30);
    assert.ok(tasksDoc.isSameTask(first, second));
    assert.ok(!tasksDoc.isSameTask(first, { ...first, timerEndsAt: null }));
});

test("documento: descarta o que não vale, não repete ids e não muda ao passar de novo", () => {
    const doc = tasksDoc.createDoc({
        tasks: [{ id: "tarefa-1", text: "A" }, { id: "tarefa-1", text: "B" }, { text: "" }, 7],
        notes: 3,
        recent: ["um", "", 2, ...Array.from({ length: 20 }, (_, index) => `n${index}`)],
        theme: "rosa",
        extra: true
    });
    assert.deepEqual(doc.tasks.map((task) => task.text), ["A", "B"]);
    assert.notEqual(doc.tasks[0].id, doc.tasks[1].id);
    assert.equal(doc.notes, "");
    assert.equal(doc.recent.length, tasksDoc.recentLimit);
    assert.equal(doc.theme, null);
    assert.ok(!("extra" in doc));
    assert.deepEqual(tasksDoc.createDoc(doc), doc);
    assert.ok(tasksDoc.isValidDoc(JSON.parse(JSON.stringify(doc))));
});

test("recusa documentos adulterados", () => {
    const doc = tasksDoc.createDoc({ tasks: [{ id: "tarefa-1", text: "A" }] });
    for (const bad of [
        undefined, null, [], {}, "texto",
        { ...doc, extra: 1 },
        { ...doc, theme: "rosa" },
        { ...doc, notes: null },
        { ...doc, tasks: [{ ...doc.tasks[0], priority: "máxima" }] },
        { ...doc, tasks: [{ ...doc.tasks[0], id: "<x>" }] },
        { ...doc, tasks: [doc.tasks[0], doc.tasks[0]] }
    ]) {
        assert.ok(!tasksDoc.isValidDoc(bad), JSON.stringify(bad));
    }
});
